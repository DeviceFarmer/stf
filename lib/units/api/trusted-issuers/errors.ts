// Fixed codes for every outcome of an ID token request that isn't a success. Logs and
// counters use only these codes, never free text, so the number of counters is bounded.

// 401: the token failed a check or could not be mapped to a user.
export type RejectCode =
  // Before the issuer is known
  | 'malformed'
  | 'no_iss'
  | 'unknown_issuer'
  // Token checks
  | 'alg_not_allowed'
  | 'bad_signature'
  | 'no_matching_key'
  | 'expired'
  | 'not_yet_valid'
  | 'audience'
  | 'missing_exp_iat'
  | 'invalid_token'
  // After verification
  | 'condition_failed'
  | 'claim_invalid'
  | 'not_in_table'
  | 'unknown_user'
  | 'admin_user'

// 403: the request isn't allowed with an ID token. Both are decided by the security handler:
// access_token_route for any operation under /user/accessTokens, and admin_operation for an
// operation tagged "admin" (the handler's existing admin check, which already gives 403).
export type ForbiddenCode = 'access_token_route' | 'admin_operation'

// 503: STF can't check the token now, because it needs keys from the issuer that it doesn't have
// or may not use.
export type UnavailableCode =
  | 'issuer_unreachable'
  | 'issuer_unusable'
  | 'grace_expired'
  | 'keys_too_old'
  // The issuer answers, but STF has no key for the token and may not fetch the keys again yet
  | 'last_fetch_too_recent'

// A token failed a check or could not be mapped to a user. Always answered with 401.
// `reason` is for the log only: it never goes back to the client. Any value from the token in
// it has already been escaped and shortened.
export class TokenRejectedError extends Error {
  readonly code: RejectCode
  readonly reason: string
  readonly issuer: string | undefined
  // Identifying claims of a token whose signature was verified, already formatted for the log.
  claims: string | undefined

  constructor(code: RejectCode, reason: string, issuer?: string) {
    super(`${code}: ${reason}`)
    this.name = 'TokenRejectedError'
    this.code = code
    this.reason = reason
    this.issuer = issuer
  }
}

// The issuer's keys are needed but STF could not get them, may not use the ones it has, or may
// not fetch them again yet.
// Answered with 503 and a Retry-After header.
export class IssuerUnavailableError extends Error {
  readonly code: UnavailableCode
  readonly issuer: string
  // Whole seconds until STF will contact the issuer again (at least 1).
  readonly retryAfter: number
  // For the log only: it never goes back to the client. Any value from the issuer in it has
  // already been escaped and shortened. It holds no claims: the token's signature could not
  // be checked.
  readonly reason: string

  constructor(code: UnavailableCode, issuer: string, retryAfter: number, reason: string) {
    super(`Issuer ${issuer} is unavailable (${code}): ${reason}`)
    this.name = 'IssuerUnavailableError'
    this.code = code
    this.issuer = issuer
    this.retryAfter = retryAfter
    this.reason = reason
  }
}
