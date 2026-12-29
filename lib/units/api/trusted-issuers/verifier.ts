// Verifies OIDC ID tokens from trusted issuers and maps them to STF users' emails.

import {decodeJwt, errors, jwtVerify} from 'jose'
import type {JWTPayload} from 'jose'

import {checkConditions, mapUserEmail} from './claims.js'
import type {IssuerConfig, TrustedIssuersConfig} from './config.js'
import {IssuerUnavailableError, TokenRejectedError} from './errors.js'
import type {ForbiddenCode, RejectCode} from './errors.js'
import {formatClaims, safe} from './format.js'
import {IssuerKeys} from './keys.js'
import type {IssuerKeysOptions, KeyUse} from './keys.js'
import {auditKey, TrustedIssuerLog, UNKNOWN_ISSUER_BUCKET} from './log.js'
import type {AcceptedToken} from './log.js'

// Signature algorithms accepted for trusted-issuer ID tokens.
// RSA (PKCS#1 v1.5 and PSS) at all hash sizes, and ECDSA on P-384 and P-521 only.
// ES256 (P-256), ES256K (secp256k1) and EdDSA are deliberately excluded: the NSA's
// 2 December 2026 advisory on accelerating post-quantum migration lists elliptic
// curves other than P-384/P-521, and EdDSA, among the algorithms to inventory, and
// several cryptographers read it as covering 256-bit curves. Revisit as guidance evolves.
// 'none' and HMAC (HS*) must never be accepted: they don't prove the issuer signed the token.
// GitLab CI and GitHub Actions both sign with RS256, so they're unaffected.
export const ALLOWED_ALGORITHMS = [
  'RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES384', 'ES512'
]

// Allowed clock difference between STF and the issuer when checking exp, iat and nbf.
export const CLOCK_TOLERANCE_SECONDS = 30

// Three base64url segments separated by dots. The signature segment may be empty, so that
// unsigned ('none') tokens are rejected, and logged, as ID tokens.
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/

// Claims worth logging, when present, to identify the job a token came from.
const AUDIT_CLAIMS = [
  'sub', 'jti'
  // GitLab CI. user_id is who ran the job: GitLab assigns it and never changes it, unlike
  // user_login (chosen by the user) or user_email.
, 'project_path', 'pipeline_source', 'pipeline_id', 'job_id', 'ref', 'user_id'
  // GitHub Actions. actor_id is who started the run, and never changes. actor is the login
  // at the time, which the account can change and someone else can later take.
, 'repository', 'event_name', 'workflow', 'run_id', 'actor', 'actor_id'
]

// A verified token, mapped to the email of an STF user (who may not exist).
export type VerifiedToken = AcceptedToken

export function isJwtShaped(value: string) {
  return JWT_SHAPE.test(value)
}

// jose checks that iat isn't in the future only when its maxTokenAge option is set, and that
// option also sets a maximum token age. STF doesn't set one: exp already limits a token's
// life, and a maximum shorter than a long job's timeout would refuse valid tokens partway
// through the job. So STF checks iat itself, with the same clock tolerance that jose uses for
// exp and nbf, and the same code as nbf. jose has already checked that iat is a number.
// Call only after jwtVerify.
function checkIssuedAt(payload: JWTPayload, nowMs: number) {
  const ahead = (payload.iat as number) - Math.floor(nowMs / 1000)
  if (ahead > CLOCK_TOLERANCE_SECONDS) {
    throw new TokenRejectedError('not_yet_valid', `"iat" claim is ${ahead} s in the future; ` +
      `at most ${CLOCK_TOLERANCE_SECONDS} s is allowed`)
  }
}

// jose's audience option accepts an aud list that contains the audience among other values.
// OpenID Connect Core 3.1.3.7, item 3, says to reject an ID token that "contains additional
// audiences not trusted by the Client": the other service could send a token made for both
// to STF. So a list is accepted only if it has exactly one value, which jose has already
// checked is the configured audience. A longer list is refused even if every value is the
// audience. Call only after jwtVerify.
function checkAudienceList(payload: JWTPayload) {
  if (Array.isArray(payload.aud) && payload.aud.length !== 1) {
    throw new TokenRejectedError('audience', `aud is a list of ${payload.aud.length} values; ` +
      'a list must hold only the configured audience')
  }
}

function auditClaims(entry: IssuerConfig, payload: JWTPayload) {
  const names = new Set([
    ...AUDIT_CLAIMS
  , ...entry.conditions.map(condition => condition.claim)
  , entry.user.claim
  ])
  const claims: Record<string, string | number> = {}
  for (const name of names) {
    const value = Object.hasOwn(payload, name) ? payload[name] : null
    if (typeof value === 'string' || typeof value === 'number') {
      claims[name] = value
    }
  }
  return claims
}

// The reject code for an error from jwtVerify.
function joseCode(err: unknown): RejectCode {
  if (err instanceof errors.JOSEAlgNotAllowed) {
    return 'alg_not_allowed'
  }
  if (err instanceof errors.JWSSignatureVerificationFailed) {
    return 'bad_signature'
  }
  if (err instanceof errors.JWKSNoMatchingKey) {
    return 'no_matching_key'
  }
  if (err instanceof errors.JWTExpired) {
    return 'expired'
  }
  if (err instanceof errors.JWTClaimValidationFailed) {
    if (err.claim === 'aud') {
      return 'audience'
    }
    if ((err.claim === 'exp' || err.claim === 'iat') && err.reason === 'missing') {
      return 'missing_exp_iat'
    }
    if (err.claim === 'nbf') {
      return 'not_yet_valid'
    }
  }
  if (err instanceof errors.JWTInvalid || err instanceof errors.JWSInvalid) {
    return 'malformed'
  }
  return 'invalid_token'
}

function decodeUnverified(token: string): JWTPayload {
  try {
    return decodeJwt(token)
  }
  catch {
    throw new TokenRejectedError('malformed', 'token cannot be decoded')
  }
}

export class TrustedIssuerVerifier {
  // Also used by the security handler, for the outcomes it decides.
  readonly log: TrustedIssuerLog
  private readonly config: TrustedIssuersConfig
  private readonly keys: IssuerKeys
  private readonly now: () => number

  // options are for tests; production uses the defaults.
  constructor(config: TrustedIssuersConfig, options: IssuerKeysOptions = {}) {
    this.config = config
    this.now = options.now || Date.now
    this.log = new TrustedIssuerLog(this.now)
    this.keys = new IssuerKeys(this.log, options)
  }

  // Resolves to the verified token's issuer and the email of the user it maps to. Rejects
  // with TokenRejectedError (401) or IssuerUnavailableError (503). Logs a failure if it is the
  // first with its code for the issuer in this minute, and otherwise counts it (see log.ts).
  // A success is logged by accepted().
  async verify(token: string): Promise<VerifiedToken> {
    try {
      const result = await this.check(token)
      if (result.keys.stale) {
        this.log.staleKeys(result.issuer)
      }
      return result
    }
    catch (err) {
      if (err instanceof TokenRejectedError) {
        this.log.rejected(err.issuer ?? UNKNOWN_ISSUER_BUCKET, 401, err.code,
          err.claims ? `${err.reason}; ${err.claims}` : err.reason)
      }
      else if (err instanceof IssuerUnavailableError) {
        this.log.unavailable(err.issuer, err.code, err.retryAfter, err.reason)
      }
      throw err
    }
  }

  // Logs a request that was let through, once per token.
  accepted(token: VerifiedToken) {
    return this.log.accepted(token)
  }

  // Logs or counts an outcome decided after verification (unknown or admin user, an
  // access-token route, an admin operation).
  refused(
    token: VerifiedToken
  , status: 401 | 403
  , code: Extract<RejectCode, 'unknown_user' | 'admin_user'> | ForbiddenCode
  ) {
    this.log.rejected(token.issuer, status, code,
      `user ${safe(token.email)}; ${formatClaims(token.claims)}`)
  }

  private async check(token: string): Promise<VerifiedToken> {
    // Only used to choose the issuer entry; jwtVerify checks it again.
    const iss = decodeUnverified(token).iss
    if (typeof iss !== 'string') {
      throw new TokenRejectedError('no_iss', 'token has no iss claim')
    }
    const entry = this.config.issuers.get(iss)
    if (!entry) {
      throw new TokenRejectedError('unknown_issuer', `iss ${safe(iss)} is not configured`)
    }

    const use: KeyUse = {stale: false, ageMs: 0}
    let payload: JWTPayload
    try {
      ({payload} = await jwtVerify(token, this.keys.resolver(entry.issuer, use), {
        issuer: entry.issuer
      , audience: entry.audience
      , algorithms: ALLOWED_ALGORITHMS
      , requiredClaims: ['exp', 'iat']
      , clockTolerance: CLOCK_TOLERANCE_SECONDS
      , currentDate: new Date(this.now())
      }))
    }
    catch (err) {
      if (err instanceof IssuerUnavailableError) {
        throw err
      }
      // Before verification, only jose's own message. It can contain text from the token (an
      // unknown name in the crit header), so it is quoted like any other value from a token.
      const message = err instanceof errors.JOSEError ? safe(err.message) : 'verification failed'
      throw new TokenRejectedError(joseCode(err), message, entry.issuer)
    }

    const claims = auditClaims(entry, payload)
    try {
      checkIssuedAt(payload, this.now())
      checkAudienceList(payload)
      checkConditions(entry.conditions, payload)
      return {
        issuer: entry.issuer
      , email: mapUserEmail(entry.user, payload)
      , claims
      , auditKey: auditKey(entry.issuer, payload.jti, token)
      , exp: payload.exp as number
      , keys: {stale: use.stale, ageMs: use.ageMs}
      }
    }
    catch (err) {
      if (err instanceof TokenRejectedError) {
        const rejected = new TokenRejectedError(err.code, err.reason, entry.issuer)
        rejected.claims = formatClaims(claims)
        throw rejected
      }
      throw err
    }
  }
}
