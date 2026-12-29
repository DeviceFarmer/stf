import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import os from 'node:os'
import path from 'node:path'

import {exportJWK, generateKeyPair, SignJWT} from 'jose'
import type {CryptoKey, JWK, JWTPayload} from 'jose'

import logger from '../../../lib/util/logger.js'
import {asciiLower} from '../../../lib/units/api/trusted-issuers/claims.js'
import {loadTrustedIssuersConfig} from '../../../lib/units/api/trusted-issuers/config.js'
import type {
  IssuerConfig
, TrustedIssuersConfig
} from '../../../lib/units/api/trusted-issuers/config.js'
import {
  IssuerUnavailableError
, TokenRejectedError
} from '../../../lib/units/api/trusted-issuers/errors.js'
import type {
  RejectCode
, UnavailableCode
} from '../../../lib/units/api/trusted-issuers/errors.js'
import {FETCH_TIMEOUT_MS} from '../../../lib/units/api/trusted-issuers/issuer-client.js'
import type {FetchFunction} from '../../../lib/units/api/trusted-issuers/issuer-client.js'
import {
  FAILURE_WAIT_MS
, STATE_CHANGE_INTERVAL_MS
} from '../../../lib/units/api/trusted-issuers/issuer-health.js'
import {
  JWKS_CACHE_MAX_AGE_MS
, STALE_KEYS_GRACE_MS
, STALE_KEYS_MAX_AGE_MS
} from '../../../lib/units/api/trusted-issuers/key-limits.js'
import {JWKS_COOLDOWN_MS} from '../../../lib/units/api/trusted-issuers/keys.js'
import type {IssuerKeysOptions} from '../../../lib/units/api/trusted-issuers/keys.js'
import {SUMMARY_INTERVAL_MS} from '../../../lib/units/api/trusted-issuers/log.js'
import {
  ALLOWED_ALGORITHMS
, CLOCK_TOLERANCE_SECONDS
, isJwtShaped
, TrustedIssuerVerifier
} from '../../../lib/units/api/trusted-issuers/verifier.js'

// ---------------------------------------------------------------------------------------------
// Stub issuer server. Requests for https://<host><path> are sent to
// http://127.0.0.1:<port>/<host><path> by stubFetch, and answered by the handler registered
// for "<host><path>". Every request is counted.

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void

const handlers = new Map<string, Handler>()
const hits = new Map<string, number>()
// Any URL STF tried to fetch that wasn't HTTPS. Checked after every test.
const insecureFetches: string[] = []
// rsa is the main signing key. clock is the fake clock given to the verifier: it is used for
// STF's waits and for checking token times, and tokens are signed with it.
let server: http.Server, port: number, rsa: SigningKey, clock: number

function stubFetch(url: string, init: RequestInit) {
  const target = new URL(url)
  if (target.protocol !== 'https:') {
    insecureFetches.push(url)
    return Promise.reject(new Error(`STF fetched a non-HTTPS URL: ${url}`))
  }
  return fetch(`http://127.0.0.1:${port}/${target.host}${target.pathname}`, init)
}

function json(body: unknown, status = 200): Handler {
  return (req, res) => {
    res.writeHead(status, {'content-type': 'application/json'})
    res.end(JSON.stringify(body))
  }
}

const down: Handler = req => req.socket.destroy()
const hang: Handler = () => {
  // Never answers.
}

function count(key: string) {
  return hits.get(key) || 0
}

// ---------------------------------------------------------------------------------------------
// Keys and tokens

interface SigningKey {
  alg: string
  kid: string
  privateKey: CryptoKey | Uint8Array
  jwk?: JWK
}

async function makeKey(alg: string, kid: string): Promise<SigningKey> {
  const pair = await generateKeyPair(alg, {extractable: true})
  const jwk = {...await exportJWK(pair.publicKey), kid, alg}
  return {alg, kid, privateKey: pair.privateKey, jwk}
}

function jwksOf(...keys: SigningKey[]) {
  return {keys: keys.map(key => key.jwk)}
}

const nowSeconds = () => Math.floor(clock / 1000)

function advance(ms: number) {
  clock += ms
}

interface SignOptions {
  key?: SigningKey
  kid?: string
  iat?: number | null
  exp?: number | null
}

async function sign(claims: JWTPayload, options: SignOptions = {}) {
  const key = options.key || rsa
  const payload: JWTPayload = {...claims}
  if (options.iat !== null) {
    payload.iat = options.iat ?? nowSeconds()
  }
  if (options.exp !== null) {
    payload.exp = options.exp ?? nowSeconds() + 300
  }
  return new SignJWT(payload)
    .setProtectedHeader({alg: key.alg, kid: options.kid ?? key.kid})
    .sign(key.privateKey)
}

// Marks a claim to remove in changed().
const MISSING = Symbol('missing')

function changed(claims: JWTPayload, change: Record<string, unknown>): JWTPayload {
  const result: JWTPayload = {...claims}
  for (const [name, value] of Object.entries(change)) {
    if (value === MISSING) {
      delete result[name]
    }
    else {
      result[name] = value
    }
  }
  return result
}

function b64url(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

// ---------------------------------------------------------------------------------------------
// Issuers under test

const GITLAB = 'https://gitlab.test'
const GITHUB = 'https://github.test/_services/token'
const AUDIENCE = 'https://stf.example.com'

function discoveryKey(issuer: string) {
  return issuer.replace(/^https:\/\//, '') + '/.well-known/openid-configuration'
}

function jwksKey(issuer: string) {
  return issuer.replace(/^https:\/\//, '') + '/keys'
}

function serveIssuer(issuer: string, jwks: unknown) {
  handlers.set(discoveryKey(issuer), json({issuer, jwks_uri: `https://${jwksKey(issuer)}`}))
  handlers.set(jwksKey(issuer), json(jwks))
}

const gitlabEntry: IssuerConfig = {
  issuer: GITLAB
, audience: AUDIENCE
, conditions: [
    {claim: 'project_path', pathPrefix: ['mycompany', 'Partner-Lab/device-tests', 'kube']}
  , {claim: 'pipeline_source', equals: ['web', 'push']}
  ]
, user: {kind: 'emailClaim', claim: 'user_email'}
}

const githubEntry: IssuerConfig = {
  issuer: GITHUB
, audience: AUDIENCE
, conditions: [{claim: 'repository_owner_id', equals: ['987654']}]
, user: {kind: 'table', claim: 'actor_id', emails: new Map([['1234567', 'mr.pink@example.com']])}
}

function configOf(...entries: IssuerConfig[]): TrustedIssuersConfig {
  return {issuers: new Map(entries.map(entry => [entry.issuer, entry])), warnings: []}
}

const gitlabClaims = {
  iss: GITLAB
, aud: AUDIENCE
, sub: 'project_path:mycompany/app:ref_type:branch:ref:main'
, project_path: 'mycompany/app'
, pipeline_source: 'push'
, user_email: 'Alice@Example.com'
}

const githubClaims = {
  iss: GITHUB
, aud: AUDIENCE
, repository: 'mycompany/app'
, repository_owner_id: '987654'
, actor_id: '1234567'
}

function verifier(options: IssuerKeysOptions = {}, config = configOf(gitlabEntry, githubEntry)) {
  return new TrustedIssuerVerifier(config, {fetch: stubFetch, now: () => clock, ...options})
}

// Expects a TokenRejectedError with the given code and/or a reason matching a pattern.
async function rejects(promise: Promise<unknown>, expected: RejectCode | RegExp, reason?: RegExp) {
  await assert.rejects(promise, (err: Error) => {
    assert.ok(err instanceof TokenRejectedError, `expected a rejection, got ${err.stack}`)
    if (typeof expected === 'string') {
      assert.equal(err.code, expected)
    }
    else {
      assert.match(err.reason, expected)
    }
    if (reason) {
      assert.match(err.reason, reason)
    }
    return true
  })
}

async function unavailable(
  promise: Promise<unknown>
, retryAfter: number
, reason?: RegExp | null
, code?: UnavailableCode
) {
  await assert.rejects(promise, (err: Error) => {
    assert.ok(err instanceof IssuerUnavailableError, `expected unavailable, got ${err.stack}`)
    assert.equal(err.retryAfter, retryAfter)
    if (reason) {
      assert.match(err.message, reason)
    }
    if (code) {
      assert.equal(err.code, code)
    }
    return true
  })
}

const iso = (ms: number) => new Date(ms).toISOString()

// Log entries from the trusted issuers modules, collected for each test.
interface LogEntry {
  priority: number
  tag: string
  message: string
}
let logs: LogEntry[] = []
const collectLog = (entry: LogEntry) => {
  if (entry.tag === 'api:trusted-issuers') {
    logs.push(entry)
  }
}

// A RegExp matching the given text exactly (anywhere in a string).
function literal(text: string) {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
}

function logged(priority: number, pattern: RegExp) {
  return logs.some(entry => entry.priority === priority && pattern.test(entry.message))
}

function assertLogged(priority: number, pattern: RegExp) {
  assert.ok(logged(priority, pattern), `no log entry at priority ${priority} matching ${
    pattern}; got:\n${logs.map(entry => `${entry.priority} ${entry.message}`).join('\n')}`)
}

const {WARNING, ERROR} = logger.Level

describe('api/trusted-issuers/verifier', function() {
  let ec256: SigningKey, ec384: SigningKey

  before(async() => {
    server = http.createServer((req, res) => {
      const key = (req.url || '').slice(1)
      hits.set(key, count(key) + 1)
      const handler = handlers.get(key)
      if (handler) {
        handler(req, res)
      }
      else {
        res.writeHead(404).end()
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    rsa = await makeKey('RS256', 'rsa-1')
    ec256 = await makeKey('ES256', 'ec256-1')
    ec384 = await makeKey('ES384', 'ec384-1')
    logger.on('entry', collectLog)
  })

  after(async() => {
    logger.off('entry', collectLog)
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })

  beforeEach(() => {
    handlers.clear()
    hits.clear()
    logs = []
    insecureFetches.length = 0
    clock = Date.now()
    serveIssuer(GITLAB, jwksOf(rsa, ec256, ec384))
    serveIssuer(GITHUB, jwksOf(rsa))
  })

  afterEach(() => {
    assert.deepEqual(insecureFetches, [])
  })

  describe('defaults', () => {
    it('uses the agreed production values', () => {
      assert.equal(FETCH_TIMEOUT_MS, 5_000)
      assert.equal(FAILURE_WAIT_MS, 30_000)
      assert.equal(JWKS_CACHE_MAX_AGE_MS, 10 * 60_000)
      assert.equal(JWKS_COOLDOWN_MS, 30_000)
      assert.equal(STALE_KEYS_GRACE_MS, 60 * 60_000)
      assert.equal(STALE_KEYS_MAX_AGE_MS, 24 * 60 * 60_000)
      assert.equal(CLOCK_TOLERANCE_SECONDS, 30)
      assert.deepEqual(ALLOWED_ALGORITHMS,
        ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES384', 'ES512'])
    })
  })

  describe('isJwtShaped', () => {
    it('recognises JWTs, including unsigned ones', () => {
      assert.ok(isJwtShaped('eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJ4In0.c2ln'))
      assert.ok(isJwtShaped('eyJhbGciOiJub25lIn0.eyJpc3MiOiJ4In0.'))
    })

    it('does not treat STF access tokens or other values as JWTs', () => {
      assert.ok(!isJwtShaped('a'.repeat(64)))
      assert.ok(!isJwtShaped('0123456789abcdef'.repeat(4)))
      assert.ok(!isJwtShaped('a.b'))
      assert.ok(!isJwtShaped('a.b.c.d'))
      assert.ok(!isJwtShaped('a..c'))
      assert.ok(!isJwtShaped('a+b.c.d'))
      assert.ok(!isJwtShaped(''))
    })
  })

  describe('valid tokens', () => {
    it('accepts a GitLab-style token and maps the email claim exactly', async() => {
      const result = await verifier().verify(await sign(gitlabClaims))
      assert.equal(result.issuer, GITLAB)
      assert.equal(result.email, 'Alice@Example.com')
      assert.equal(result.claims.project_path, 'mycompany/app')
      assert.equal(result.claims.pipeline_source, 'push')
      assert.equal(result.claims.sub, gitlabClaims.sub)
    })

    it('accepts a GitHub-style token mapped through an inline table', async() => {
      const result = await verifier().verify(await sign(githubClaims))
      assert.equal(result.email, 'mr.pink@example.com')
      assert.equal(result.claims.repository, 'mycompany/app')
      assert.equal(result.claims.actor_id, '1234567')
    })

    it('accepts tokens mapped through inline and file tables loaded from config', async() => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-trusted-issuers-'))
      try {
        fs.writeFileSync(path.join(dir, 'users.json'), JSON.stringify({
          version: 1
        , users: [{id: '101', email: 'mr.orange@example.com'}]
        }))
        const file = path.join(dir, 'trusted-issuers.json')
        const issuer = (name: string, user: unknown) => ({
          issuer: name
        , audience: AUDIENCE
        , requiredClaims: {allOf: [{claim: 'repository_owner_id', equals: ['987654']}]}
        , user
        })
        fs.writeFileSync(file, JSON.stringify({
          version: 1
        , trustedIssuers: [
            issuer(GITHUB, {
              claim: 'actor_id'
            , users: [{id: '1234567', email: 'mr.pink@example.com'}]
            })
          , issuer(GITLAB, {claim: 'actor_id', usersFile: 'users.json'})
          ]
        }))
        const configured = verifier({}, loadTrustedIssuersConfig(file))
        const fromInline = await configured.verify(await sign(githubClaims))
        assert.equal(fromInline.email, 'mr.pink@example.com')
        const fromFile = await configured.verify(
          await sign({...githubClaims, iss: GITLAB, actor_id: '101'}))
        assert.equal(fromFile.email, 'mr.orange@example.com')
      }
      finally {
        fs.rmSync(dir, {recursive: true, force: true})
      }
    })

    it('accepts ES384', async() => {
      const result = await verifier().verify(await sign(gitlabClaims, {key: ec384}))
      assert.equal(result.email, 'Alice@Example.com')
    })

    it('accepts an audience array whose only value is the configured audience', async() => {
      const token = await sign({...gitlabClaims, aud: [AUDIENCE]})
      assert.equal((await verifier().verify(token)).email, 'Alice@Example.com')
    })

    it('checks token times against the injected clock', async() => {
      const v = verifier()
      const token = await sign(gitlabClaims)
      assert.equal((await v.verify(token)).email, 'Alice@Example.com')
      // Still valid by the real clock, but not by the verifier's clock.
      clock += 10 * 60_000
      await rejects(v.verify(token), 'expired')
    })

    it('accepts a token that expired within the clock tolerance', async() => {
      const token = await sign(gitlabClaims, {iat: nowSeconds() - 300, exp: nowSeconds() - 10})
      assert.equal((await verifier().verify(token)).email, 'Alice@Example.com')
    })

    it('discovers each issuer once and reuses its keys', async() => {
      const v = verifier()
      await v.verify(await sign(gitlabClaims))
      await v.verify(await sign(gitlabClaims))
      await v.verify(await sign(githubClaims))
      assert.equal(count(discoveryKey(GITLAB)), 1)
      assert.equal(count(jwksKey(GITLAB)), 1)
      assert.equal(count(discoveryKey(GITHUB)), 1)
    })

    it('shares one discovery and one key list fetch between concurrent first requests', async() => {
      const v = verifier()
      const token = await sign(gitlabClaims)
      const results = await Promise.all(Array.from({length: 10}, () => v.verify(token)))
      assert.equal(results.length, 10)
      assert.equal(count(discoveryKey(GITLAB)), 1)
      assert.equal(count(jwksKey(GITLAB)), 1)
    })

    it('handles an issuer configured with a trailing slash', async() => {
      const issuer = GITLAB + '/'
      handlers.set('gitlab.test/.well-known/openid-configuration',
        json({issuer, jwks_uri: `https://${jwksKey(GITLAB)}`}))
      const v = verifier({}, configOf({...gitlabEntry, issuer}))
      assert.equal((await v.verify(await sign({...gitlabClaims, iss: issuer}))).issuer, issuer)
    })
  })

  describe('token checks', () => {
    it('rejects a token that cannot be decoded', async() => {
      await rejects(verifier().verify('abc.def.ghi'), 'malformed')
    })

    it('rejects a token without iss', async() => {
      const {iss: _iss, ...claims} = gitlabClaims
      await rejects(verifier().verify(await sign(claims)), 'no_iss')
    })

    it('rejects an unknown issuer without contacting it', async() => {
      await rejects(verifier().verify(await sign({...gitlabClaims, iss: 'https://evil.test'})),
        'unknown_issuer', /iss "https:\/\/evil\.test" is not configured/)
      assert.equal(count('evil.test/.well-known/openid-configuration'), 0)
    })

    it('matches the issuer exactly (a trailing slash is a different issuer)', async() => {
      await rejects(verifier().verify(await sign({...gitlabClaims, iss: GITLAB + '/'})),
        'unknown_issuer')
    })

    it('rejects a token for another issuer signed with a trusted key', async() => {
      // iss selects GitHub's entry; GitHub's keys don't include ec384, so this fails.
      await rejects(verifier().verify(await sign({...githubClaims}, {key: ec384})),
        'no_matching_key')
    })

    it('rejects the wrong audience', async() => {
      await rejects(verifier().verify(await sign({...gitlabClaims, aud: 'https://other.example'})),
        'audience')
    })

    it('rejects an audience array without the configured audience', async() => {
      await rejects(verifier().verify(await sign({...gitlabClaims, aud: ['a', 'b']})), 'audience')
    })

    it('rejects an audience array with the configured audience and other values', async() => {
      const v = verifier()
      for (const aud of [[AUDIENCE, 'other'], ['other', AUDIENCE], ['a', AUDIENCE, 'b']]) {
        await rejects(v.verify(await sign({...gitlabClaims, aud})), 'audience',
          new RegExp(`^aud is a list of ${aud.length} values; a list must hold only the ` +
            'configured audience$'))
      }
    })

    it('rejects an audience array that repeats the configured audience', async() => {
      await rejects(verifier().verify(await sign({...gitlabClaims, aud: [AUDIENCE, AUDIENCE]})),
        'audience', /^aud is a list of 2 values;/)
    })

    it('rejects an empty audience array', async() => {
      await rejects(verifier().verify(await sign({...gitlabClaims, aud: []})), 'audience')
    })

    it('rejects an expired token', async() => {
      const token = await sign(gitlabClaims, {iat: nowSeconds() - 600, exp: nowSeconds() - 60})
      await rejects(verifier().verify(token), 'expired')
    })

    it('accepts iat up to the clock tolerance in the future', async() => {
      const v = verifier()
      for (const ahead of [0, 1, 28, CLOCK_TOLERANCE_SECONDS]) {
        const token = await sign(gitlabClaims, {iat: nowSeconds() + ahead})
        assert.equal((await v.verify(token)).email, 'Alice@Example.com', `iat +${ahead} s`)
      }
    })

    it('rejects iat more than the clock tolerance in the future', async() => {
      const v = verifier()
      for (const ahead of [CLOCK_TOLERANCE_SECONDS + 1, 33, 3600]) {
        await rejects(v.verify(await sign(gitlabClaims, {iat: nowSeconds() + ahead})),
          'not_yet_valid',
          new RegExp(`^"iat" claim is ${ahead} s in the future; at most 30 s is allowed$`))
      }
    })

    it('checks iat against the injected clock, ignoring milliseconds', async() => {
      const v = verifier()
      const token = await sign(gitlabClaims, {iat: nowSeconds() + 31})
      await rejects(v.verify(token), 'not_yet_valid')
      // 999 ms later, STF's clock is still in the same second.
      advance(1_000 - clock % 1_000 - 1)
      await rejects(v.verify(token), 'not_yet_valid')
      advance(1)
      assert.equal((await v.verify(token)).email, 'Alice@Example.com')
    })

    it('logs identifying claims for iat in the future', async() => {
      const v = verifier()
      await rejects(v.verify(await sign(gitlabClaims, {iat: nowSeconds() + 60})),
        'not_yet_valid')
      assertLogged(logger.Level.INFO, new RegExp(
        '\\(not_yet_valid\\) for https://gitlab\\.test: "iat" claim is 60 s in the future; ' +
        'at most 30 s is allowed; .*project_path="mycompany/app"'))
    })

    it('accepts nbf up to the clock tolerance in the future', async() => {
      const v = verifier()
      for (const ahead of [20, CLOCK_TOLERANCE_SECONDS]) {
        const token = await sign({...gitlabClaims, nbf: nowSeconds() + ahead})
        assert.equal((await v.verify(token)).email, 'Alice@Example.com', `nbf +${ahead} s`)
      }
    })

    it('rejects nbf more than the clock tolerance in the future', async() => {
      const v = verifier()
      for (const ahead of [CLOCK_TOLERANCE_SECONDS + 1, 60]) {
        await rejects(v.verify(await sign({...gitlabClaims, nbf: nowSeconds() + ahead})),
          'not_yet_valid', /^"\\"nbf\\" claim timestamp check failed"$/)
      }
    })

    it('logs which claim, nbf or iat, made a token not yet valid', async() => {
      const v = verifier()
      await rejects(v.verify(await sign({...gitlabClaims, nbf: nowSeconds() + 60})),
        'not_yet_valid')
      assertLogged(logger.Level.INFO,
        literal(`(not_yet_valid) for ${GITLAB}: "\\"nbf\\" claim timestamp check failed".`))
      assert.ok(!logged(logger.Level.INFO, /"iat" claim/))
    })

    it('rejects a token without iat', async() => {
      await rejects(verifier().verify(await sign(gitlabClaims, {iat: null})),
        'missing_exp_iat', /missing required \\"iat\\" claim/)
    })

    it('rejects a token without exp', async() => {
      await rejects(verifier().verify(await sign(gitlabClaims, {exp: null})),
        'missing_exp_iat', /missing required \\"exp\\" claim/)
    })

    it('rejects a bad signature', async() => {
      const impostor = await makeKey('RS256', 'rsa-1')
      await rejects(verifier().verify(await sign(gitlabClaims, {key: impostor})),
        'bad_signature')
    })

    it('rejects a token whose payload was changed after signing', async() => {
      const [header, , signature] = (await sign(gitlabClaims)).split('.')
      const payload = b64url({...gitlabClaims, user_email: 'admin@example.com'})
      const forged = `${header}.${payload}.${signature}`
      await rejects(verifier().verify(forged), 'bad_signature')
    })

    const disallowed: [string, () => Promise<string>][] = [
      ['ES256', () => sign(gitlabClaims, {key: ec256})]
    , ['HS256', () => sign(gitlabClaims, {key: {
        alg: 'HS256'
      , kid: 'hmac'
      , privateKey: new TextEncoder().encode('a shared secret that is long enough')
      }})]
    , ['none', async() => {
        const claims = {...gitlabClaims, iat: nowSeconds(), exp: nowSeconds() + 300}
        return `${b64url({alg: 'none'})}.${b64url(claims)}.`
      }]
    ]

    for (const [alg, makeToken] of disallowed) {
      it(`rejects ${alg} without contacting the issuer`, async() => {
        const token = await makeToken()
        assert.ok(isJwtShaped(token))
        await rejects(verifier().verify(token), 'alg_not_allowed')
        assert.equal(count(discoveryKey(GITLAB)), 0)
      })
    }
  })

  describe('asciiLower', () => {
    it('lower-cases A-Z only', () => {
      assert.equal(asciiLower('MyCompany/App-1.X_Y'), 'mycompany/app-1.x_y')
      // Kelvin sign, Latin capital A with grave, Turkish dotted capital I, Greek capital sigma
      assert.equal(asciiLower('\u212A\u00C0\u0130\u03A3'), '\u212A\u00C0\u0130\u03A3')
    })
  })

  describe('conditions', () => {
    const cases: [string, Record<string, unknown>, RegExp | null][] = [
      ['equals: listed value', {pipeline_source: 'web'}, null]
    , ['equals: unlisted value', {pipeline_source: 'cron'}, /"pipeline_source" .* not an allowed/]
    , ['equals: case differs', {pipeline_source: 'Push'}, /not an allowed value/]
    , ['pathPrefix: equal to the prefix', {project_path: 'mycompany'}, null]
    , ['pathPrefix: below the prefix', {project_path: 'mycompany/group/app'}, null]
    , ['pathPrefix: multi-segment prefix', {project_path: 'partner-lab/device-tests/x'}, null]
    , ['pathPrefix: not at a segment boundary', {project_path: 'mycompanyx/app'}, /not under/]
    , ['pathPrefix: sibling of a deeper prefix', {project_path: 'partner-lab/x'}, /not under/]
    , ['pathPrefix: prefix elsewhere in the path', {project_path: 'x/mycompany/app'}, /not under/]
    , ['pathPrefix: ASCII case ignored', {project_path: 'MyCompany/App'}, null]
    , ['pathPrefix: Kelvin sign is not K', {project_path: '\u212Aube/app'}, /not under/]
    , ['pathPrefix: non-ASCII below the prefix', {project_path: 'mycompany/\u00E9'}, /not under/]
    , ['missing claim', {project_path: MISSING}, /claim "project_path" is missing/]
    , ['non-string claim', {pipeline_source: 7}, /claim "pipeline_source" is not a string/]
    , ['array claim', {pipeline_source: ['push']}, /is not a string/]
    , ['null claim', {project_path: null}, /is not a string/]
    ]

    for (const [name, change, reason] of cases) {
      it(`${reason ? 'rejects' : 'accepts'} ${name}`, async() => {
        const token = await sign(changed(gitlabClaims, change))
        if (reason) {
          await rejects(verifier().verify(token), reason)
        }
        else {
          assert.equal((await verifier().verify(token)).email, 'Alice@Example.com')
        }
      })
    }

    it('reports the issuer and identifying claims of a rejected, verified token', async() => {
      await assert.rejects(verifier().verify(await sign({...gitlabClaims, pipeline_source: 'x'})),
        (err: TokenRejectedError) => {
          assert.equal(err.issuer, GITLAB)
          assert.equal(err.code, 'condition_failed')
          assert.match(err.claims!, /project_path="mycompany\/app"/)
          assert.match(err.claims!, /pipeline_source="x"/)
          return true
        })
    })
  })

  describe('user mapping', () => {
    it('rejects a missing email claim', async() => {
      await rejects(verifier().verify(await sign(changed(gitlabClaims, {user_email: MISSING}))),
        'claim_invalid', /claim "user_email" is missing/)
    })

    it('rejects a non-string email claim', async() => {
      await rejects(verifier().verify(await sign({...gitlabClaims, user_email: 1})),
        'claim_invalid', /claim "user_email" is not a string/)
    })

    it('rejects an id that is not in the table', async() => {
      await rejects(verifier().verify(await sign({...githubClaims, actor_id: '999'})),
        'not_in_table', /"actor_id" value "999" is not in the user table/)
    })

    it('compares table ids as strings only', async() => {
      await rejects(verifier().verify(await sign({...githubClaims, actor_id: 1234567})),
        'claim_invalid', /"actor_id" is not a string/)
    })
  })

  describe('discovery', () => {
    it('refuses a discovery document naming another issuer, showing both', async() => {
      handlers.set(discoveryKey(GITLAB),
        json({issuer: 'https://other.test', jwks_uri: `https://${jwksKey(GITLAB)}`}))
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30,
        literal('names issuer "https://other.test", but the configured issuer is "https://gitlab.test"'))
      assertLogged(ERROR,
        literal('gitlab.test became unusable: https://gitlab.test/.well-known/openid-configuration names issuer "https://other.test"'))
      assert.equal(count(jwksKey(GITLAB)), 0)
    })

    it('points out an issuer that differs only by a trailing slash', async() => {
      handlers.set(discoveryKey(GITLAB),
        json({issuer: GITLAB + '/', jwks_uri: `https://${jwksKey(GITLAB)}`}))
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30,
        /\(they differ only by a trailing slash\)/)
      assertLogged(ERROR, /they differ only by a trailing slash/)
    })

    it('refuses a jwks_uri that is not HTTPS, without fetching it', async() => {
      handlers.set(discoveryKey(GITLAB), json({issuer: GITLAB, jwks_uri: 'http://gitlab.test/keys'}))
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30,
        /jwks_uri that is not HTTPS: "http:\/\/gitlab\.test\/keys"/)
      assertLogged(ERROR, /jwks_uri that is not HTTPS/)
      // afterEach checks that no non-HTTPS URL was fetched.
    })

    it('refuses a discovery document without jwks_uri', async() => {
      handlers.set(discoveryKey(GITLAB), json({issuer: GITLAB}))
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30, /has no valid jwks_uri/)
      assertLogged(ERROR, /has no valid jwks_uri/)
    })

    it('does not follow redirects, and says so', async() => {
      handlers.set(discoveryKey(GITLAB), (req, res) => {
        res.writeHead(302, {location: `https://${jwksKey(GITHUB)}`}).end()
      })
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30,
        /redirects aren't followed: .* answered HTTP 302 redirecting to "https:\/\/github\.test/)
      assertLogged(ERROR, /redirects aren't followed/)
      assert.equal(count(jwksKey(GITHUB)), 0)
    })

    it('refuses a redirect that names no location', async() => {
      handlers.set(discoveryKey(GITLAB), (req, res) => res.writeHead(302).end())
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30,
        /redirects aren't followed: .*openid-configuration answered HTTP 302$/, 'issuer_unusable')
    })

    const failures: [string, Handler, RegExp][] = [
      ['HTTP 500', json({}, 500), /became unreachable: .* answered HTTP 500/]
    , ['HTTP 503', json({}, 503), /became unreachable: .* answered HTTP 503/]
    , ['HTTP 429', json({}, 429), /became unreachable: .* answered HTTP 429/]
    , ['a dropped connection', down, /unreachable: .*openid-configuration: "fetch failed/]
    , ['HTTP 404', json({}, 404), /became unusable: .* answered HTTP 404/]
    , ['invalid JSON', (req, res) => res.end('not json'), /did not return valid JSON/]
    , ['a JSON array', json([]), /did not return a JSON object/]
    ]

    // No keys are cached yet, so an outage is an error too.
    for (const [name, handler, message] of failures) {
      it(`answers 503 for ${name} and logs it as an error`,
        async() => {
          handlers.set(discoveryKey(GITLAB), handler)
          await unavailable(verifier().verify(await sign(gitlabClaims)), 30)
          assertLogged(ERROR, message)
        })
    }

    it('uses the global fetch when none is given', async() => {
      // The stub server doesn't speak TLS, so a real HTTPS request to it fails.
      const issuer = `https://127.0.0.1:${port}`
      const v = new TrustedIssuerVerifier(configOf({...gitlabEntry, issuer}))
      await unavailable(v.verify(await sign({...gitlabClaims, iss: issuer})), 30,
        /openid-configuration: "fetch failed/, 'issuer_unreachable')
    })

    it('treats anything else that fetch throws as an outage, and quotes it', async() => {
      const odd: FetchFunction = () => Promise.reject('not an\nError')
      await unavailable(verifier({fetch: odd}).verify(await sign(gitlabClaims)), 30,
        literal('openid-configuration: "not an\\nError"'), 'issuer_unreachable')
    })

    it('times out a discovery request that never answers', async() => {
      handlers.set(discoveryKey(GITLAB), hang)
      await unavailable(verifier({timeoutMs: 200}).verify(await sign(gitlabClaims)), 30,
        /openid-configuration: no answer within 1 s/)
      assertLogged(ERROR, /became unreachable: .*no answer within 1 s/)
    })
  })

  describe('key list fetch', () => {
    it('does not follow redirects, and says so', async() => {
      handlers.set(jwksKey(GITLAB), (req, res) => {
        res.writeHead(301, {location: `https://${jwksKey(GITHUB)}`}).end()
      })
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30,
        /redirects aren't followed: "https:\/\/gitlab\.test\/keys" answered HTTP 301/)
      assertLogged(ERROR, /redirects aren't followed/)
      assert.equal(count(jwksKey(GITHUB)), 0)
    })

    const failures: [string, Handler, RegExp][] = [
      ['HTTP 500', json({}, 500), /became unreachable: .*keys" answered HTTP 500/]
    , ['HTTP 429', json({}, 429), /became unreachable: .*keys" answered HTTP 429/]
    , ['a dropped connection', down, /became unreachable: .*keys": "fetch failed/]
    , ['HTTP 404', json({}, 404), /became unusable: .*keys" answered HTTP 404/]
    , ['invalid JSON', (req, res) => res.end('{'), /did not return valid JSON/]
    , ['no keys array', json({nokeys: true}), /did not return a JSON Web Key Set/]
    , ['a key that is not an object', json({keys: ['x']}), /not return a JSON Web Key Set/]
    ]

    // No keys are cached yet, so an outage is an error too.
    for (const [name, handler, message] of failures) {
      it(`answers 503 for ${name} and logs it as an error`,
        async() => {
          handlers.set(jwksKey(GITLAB), handler)
          await unavailable(verifier().verify(await sign(gitlabClaims)), 30)
          assertLogged(ERROR, message)
        })
    }

    it('times out a key list request that never answers', async() => {
      handlers.set(jwksKey(GITLAB), hang)
      await unavailable(verifier({timeoutMs: 200}).verify(await sign(gitlabClaims)), 30)
      assertLogged(ERROR, /became unreachable: .*keys": no answer within 1 s/)
    })
  })

  describe('unreachable issuer', () => {
    it('answers 503 with the remaining wait, then recovers after it', async() => {
      handlers.set(discoveryKey(GITLAB), down)
      const v = verifier()
      const token = await sign(gitlabClaims)

      await unavailable(v.verify(token), 30)
      assert.equal(count(discoveryKey(GITLAB)), 1)

      // During the wait STF doesn't contact the issuer, and Retry-After counts down,
      // rounded up, never below 1.
      clock += 10_200
      await unavailable(v.verify(token), 20)
      clock += 19_700
      await unavailable(v.verify(token), 1)
      assert.equal(count(discoveryKey(GITLAB)), 1)

      // The failure was not cached: after the wait STF tries again.
      serveIssuer(GITLAB, jwksOf(rsa))
      clock += 100
      assert.equal((await v.verify(token)).email, 'Alice@Example.com')
      assert.equal(count(discoveryKey(GITLAB)), 2)
    })

    it('keeps the wait per issuer', async() => {
      handlers.set(discoveryKey(GITLAB), down)
      const v = verifier()
      await unavailable(v.verify(await sign(gitlabClaims)), 30)
      assert.equal((await v.verify(await sign(githubClaims))).email, 'mr.pink@example.com')
    })

    it('shares one failed discovery between concurrent first requests', async() => {
      handlers.set(discoveryKey(GITLAB), down)
      const v = verifier()
      const token = await sign(gitlabClaims)
      const results = await Promise.allSettled(Array.from({length: 5}, () => v.verify(token)))
      assert.ok(results.every(result =>
        result.status === 'rejected' && result.reason instanceof IssuerUnavailableError))
      assert.equal(count(discoveryKey(GITLAB)), 1)
    })

    it('answers 503 when the key list cannot be fetched on first use', async() => {
      handlers.set(jwksKey(GITLAB), down)
      const v = verifier()
      const token = await sign(gitlabClaims)
      await unavailable(v.verify(token), 30)
      assert.equal(count(jwksKey(GITLAB)), 1)

      clock += 5_000
      await unavailable(v.verify(token), 25)
      assert.equal(count(jwksKey(GITLAB)), 1)

      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa)))
      clock += 25_000
      assert.equal((await v.verify(token)).email, 'Alice@Example.com')
      // Discovery succeeded the first time and is not repeated.
      assert.equal(count(discoveryKey(GITLAB)), 1)
    })
  })

  describe('unknown key with keys already cached', () => {
    it('answers 503 without fetching soon after a fetch, as the key may be new', async() => {
      const v = verifier()
      const unknown = await sign(gitlabClaims, {kid: 'unknown'})
      await v.verify(await sign(gitlabClaims))

      await unavailable(v.verify(unknown), 30,
        /: no key for this token in the key list fetched 0s ago; .* at most once in 30 s$/,
        'last_fetch_too_recent')
      clock += 12_500
      await unavailable(v.verify(unknown), 18, /fetched 12s ago/, 'last_fetch_too_recent')
      assert.equal(count(jwksKey(GITLAB)), 1)

      // Cached keys still work, and the issuer isn't reported as failing.
      assert.equal((await v.verify(await sign(gitlabClaims))).keys.stale, false)
      assertLogged(WARNING, /refused with 503 \(last_fetch_too_recent\) for .* Retry-After: 30 s/)
      assert.ok(!logs.some(entry => /unreachable|unusable|recovered/.test(entry.message)))
    })

    it('answers 503 soon after a fetch for a new key, then accepts it', async() => {
      const v = verifier()
      await v.verify(await sign(gitlabClaims))
      const rotated = await makeKey('RS256', 'rsa-2')
      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa, rotated)))
      const token = await sign(gitlabClaims, {key: rotated})
      await unavailable(v.verify(token), 30, null, 'last_fetch_too_recent')

      // jose measures its cool-down with Date.now, not with the injected clock.
      const realNow = Date.now
      Date.now = () => realNow() + JWKS_COOLDOWN_MS
      try {
        clock += JWKS_COOLDOWN_MS
        assert.equal((await v.verify(token)).email, 'Alice@Example.com')
      }
      finally {
        Date.now = realNow
      }
      assert.equal(count(jwksKey(GITLAB)), 2)
    })

    it('answers 401 when the fetch made for the token itself has no matching key', async() => {
      const v = verifier()
      const unknown = await sign(gitlabClaims, {kid: 'unknown'})
      await rejects(v.verify(unknown), 'no_matching_key')
      // A repeat can't fetch again yet, so STF can't tell.
      await unavailable(v.verify(unknown), 30, null, 'last_fetch_too_recent')
      assert.equal(count(jwksKey(GITLAB)), 1)
    })

    it('answers 401 to all requests that shared the fetch', async() => {
      const v = verifier()
      const unknown = await sign(gitlabClaims, {kid: 'unknown'})
      await Promise.all([1, 2, 3].map(() => rejects(v.verify(unknown), 'no_matching_key')))
      assert.equal(count(jwksKey(GITLAB)), 1)
    })

    it('answers 401 when a fresh fetch succeeds but has no matching key', async() => {
      const v = verifier({jwksCooldownMs: 0})
      await v.verify(await sign(gitlabClaims))
      await rejects(v.verify(await sign(gitlabClaims, {kid: 'unknown'})), 'no_matching_key')
      assert.equal(count(jwksKey(GITLAB)), 2)
    })

    it('picks up a rotated key', async() => {
      const v = verifier({jwksCooldownMs: 0})
      await v.verify(await sign(gitlabClaims))
      const rotated = await makeKey('RS256', 'rsa-2')
      handlers.set(jwksKey(GITLAB), json(jwksOf(rotated)))
      assert.equal((await v.verify(await sign(gitlabClaims, {key: rotated}))).email,
        'Alice@Example.com')
    })

    it('answers 503 when the issuer is unreachable, and waits before trying again', async() => {
      const v = verifier({jwksCooldownMs: 0})
      const known = await sign(gitlabClaims)
      const unknown = await sign(gitlabClaims, {kid: 'unknown'})
      await v.verify(known)
      assert.equal(count(jwksKey(GITLAB)), 1)

      handlers.set(jwksKey(GITLAB), down)
      await unavailable(v.verify(unknown), 30, null, 'issuer_unreachable')
      assert.equal(count(jwksKey(GITLAB)), 2)

      // During the wait: unknown keys get 503 without contacting the issuer...
      clock += 12_000
      await unavailable(v.verify(unknown), 18)
      assert.equal(count(jwksKey(GITLAB)), 2)
      // ...and tokens signed with fresh cached keys are still verified, as normal.
      const result = await v.verify(known)
      assert.deepEqual(result.keys, {stale: false, ageMs: 12_000})
      assert.equal((await v.verify(await sign(gitlabClaims, {key: ec384}))).email,
        'Alice@Example.com')
      assert.equal(count(jwksKey(GITLAB)), 2)

      // A bad signature is still a 401 during the wait.
      const impostor = await makeKey('RS256', 'rsa-1')
      await rejects(v.verify(await sign(gitlabClaims, {key: impostor})), 'bad_signature')

      // After the wait STF tries again.
      const rotated = await makeKey('RS256', 'unknown')
      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa, rotated)))
      clock += 18_000
      assert.equal((await v.verify(await sign(gitlabClaims, {key: rotated}))).email,
        'Alice@Example.com')
      assert.equal(count(jwksKey(GITLAB)), 3)
    })

    it('keeps fresh keys working during the wait after an unusable answer', async() => {
      const v = verifier({jwksCooldownMs: 0})
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), json({}, 404))
      await unavailable(v.verify(await sign(gitlabClaims, {kid: 'unknown'})), 30, null,
        'issuer_unusable')

      clock += 5_000
      const result = await v.verify(await sign(gitlabClaims))
      assert.deepEqual(result.keys, {stale: false, ageMs: 5_000})
    })
  })

  // jwksCacheMaxAgeMs: 0 makes jose fetch the key list for every token, as it does in
  // production once the list is 10 minutes old, so every cached key is stale here.
  describe('stale keys during an outage', () => {
    const stale = () => verifier({jwksCacheMaxAgeMs: 0})

    it('uses stale keys while the issuer is unreachable, and reports their age', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)

      clock += 60_000
      const result = await v.verify(await sign(gitlabClaims))
      assert.equal(result.email, 'Alice@Example.com')
      assert.deepEqual(result.keys, {stale: true, ageMs: 60_000})

      // An unknown key is still a 503.
      await unavailable(v.verify(await sign(gitlabClaims, {kid: 'unknown'})), 30, null,
        'issuer_unreachable')
    })

    for (const [name, status] of [['HTTP 503', 503], ['HTTP 429', 429]] as const) {
      it(`treats ${name} as an outage and uses stale keys`, async() => {
        const v = stale()
        await v.verify(await sign(gitlabClaims))
        handlers.set(jwksKey(GITLAB), json({}, status))
        advance(1_000)
        assert.equal((await v.verify(await sign(gitlabClaims))).keys.stale, true)
      })
    }

    it('answers 401 when more than one cached key fits the token', async() => {
      const second = await makeKey('RS256', 'rsa-2')
      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa, second)))
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)
      advance(1_000)
      const noKid = await new SignJWT({...gitlabClaims, iat: nowSeconds(), exp: nowSeconds() + 300})
        .setProtectedHeader({alg: 'RS256'})
        .sign(rsa.privateKey)
      await rejects(v.verify(noKid), 'invalid_token', /multiple matching keys/)
      assertLogged(WARNING, /became unreachable/)
    })

    const unusable: [string, Handler][] = [
      ['HTTP 404', json({}, 404)]
    , ['a redirect', (req, res) => res.writeHead(302, {location: 'https://x.test/'}).end()]
    , ['invalid JSON', (req, res) => res.end('{')]
    , ['a body that is not a key set', json({nokeys: true})]
    ]

    for (const [name, handler] of unusable) {
      it(`does not use stale keys after ${name}`, async() => {
        const v = stale()
        await v.verify(await sign(gitlabClaims))
        handlers.set(jwksKey(GITLAB), handler)
        advance(1_000)
        await unavailable(v.verify(await sign(gitlabClaims)), 30,
          /cached keys are not used after an unusable response/, 'issuer_unusable')
      })
    }

    it('stops using stale keys once the grace period after the first failure ends', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)

      // The outage starts with the first failed fetch, a minute after the last success.
      clock += 60_000
      const firstFailure = clock
      assert.equal((await v.verify(await sign(gitlabClaims))).keys.stale, true)

      // Later failures don't restart the grace period. Just inside it: still accepted.
      clock = firstFailure + STALE_KEYS_GRACE_MS - 1
      assert.equal((await v.verify(await sign(gitlabClaims))).keys.stale, true)

      // At the limit (during the wait that the last failure started): 503.
      clock = firstFailure + STALE_KEYS_GRACE_MS
      await unavailable(v.verify(await sign(gitlabClaims)), 30, literal(
        `the 1-hour grace period after the first failure at ${iso(firstFailure)} ended at ${
          iso(firstFailure + STALE_KEYS_GRACE_MS)}`), 'grace_expired')

      // Once the issuer answers again, everything is back to normal.
      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa)))
      clock += FAILURE_WAIT_MS
      assert.equal((await v.verify(await sign(gitlabClaims))).keys.stale, false)
    })

    it('starts a new grace period after a successful fetch', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)
      clock += 1_000
      await v.verify(await sign(gitlabClaims))

      // Back for one fetch, after most of the grace period...
      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa)))
      clock += STALE_KEYS_GRACE_MS - 10_000
      await v.verify(await sign(gitlabClaims))

      // ...then a new outage gets a full grace period of its own.
      handlers.set(jwksKey(GITLAB), down)
      clock += 1_000
      const firstFailure = clock
      await v.verify(await sign(gitlabClaims))
      clock = firstFailure + STALE_KEYS_GRACE_MS - 1
      assert.equal((await v.verify(await sign(gitlabClaims))).keys.stale, true)
    })

    it('does not use stale keys last fetched 24 hours ago or more', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      const fetchedAt = clock
      handlers.set(jwksKey(GITLAB), down)

      // A quiet day, then the first token arrives during an outage: keys just under 24 h old
      // are accepted.
      clock = fetchedAt + STALE_KEYS_MAX_AGE_MS - 1
      const result = await v.verify(await sign(gitlabClaims))
      assert.deepEqual(result.keys, {stale: true, ageMs: STALE_KEYS_MAX_AGE_MS - 1})

      // At 24 h: 503, even though the outage is only a moment old.
      clock = fetchedAt + STALE_KEYS_MAX_AGE_MS
      await unavailable(v.verify(await sign(gitlabClaims)), 30, literal(
        `keys fetched at ${iso(fetchedAt)} reached the 24-hour age limit at ${
          iso(fetchedAt + STALE_KEYS_MAX_AGE_MS)}`), 'keys_too_old')
    })
  })

  describe('logging', () => {
    const stale = () => verifier({jwksCacheMaxAgeMs: 0})
    const entries = (pattern: RegExp) => logs.filter(entry => pattern.test(entry.message))

    it('logs nothing per request while stale keys are in use', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)
      advance(1_000)
      const token = await sign(gitlabClaims)
      await v.verify(token)
      const before = logs.length
      for (let i = 0; i < 50; i++) {
        await v.verify(token)
      }
      assert.equal(logs.length, before)
    })

    it('logs becoming unreachable once, with the key status, and recovery once', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      const fetchedAt = clock
      handlers.set(jwksKey(GITLAB), down)

      clock += 2 * 60_000
      const firstFailure = clock
      await v.verify(await sign(gitlabClaims))
      assertLogged(WARNING, literal(`Trusted issuer ${GITLAB} became unreachable: ` +
        `"${GITLAB}/keys": "fetch failed`))
      assertLogged(WARNING, literal(`Cached keys fetched 2m ago will be used until ${
        iso(firstFailure + STALE_KEYS_GRACE_MS)}. Retrying in 30 s`))

      // Later failures of the same kind get the ordinary line, not another state change.
      clock += FAILURE_WAIT_MS
      await v.verify(await sign(gitlabClaims))
      assert.equal(entries(/became unreachable/).length, 1)
      assert.equal(entries(/ is unreachable: /).length, 1)

      // Recovery, with the outage duration and the counts not yet reported.
      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa)))
      clock += FAILURE_WAIT_MS
      await v.verify(await sign(gitlabClaims))
      assertLogged(logger.Level.INFO, literal(`Trusted issuer ${GITLAB} recovered: it had been ` +
        `failing since ${iso(firstFailure)} (1m, until this successful fetch). Not yet ` +
        `reported: since ${iso(firstFailure)}: served with stale keys x2`))
      assert.ok(fetchedAt < firstFailure)
    })

    it('says when there are no cached keys, and logs unusable answers as errors', async() => {
      handlers.set(discoveryKey(GITLAB), json({}, 404))
      await unavailable(verifier().verify(await sign(gitlabClaims)), 30, null, 'issuer_unusable')
      assertLogged(ERROR, literal(`Trusted issuer ${GITLAB} became unusable: ${GITLAB}` +
        '/.well-known/openid-configuration answered HTTP 404. No cached keys. Retrying in 30 s'))
    })

    it('logs a switch between unreachable and unusable as a state change', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)
      advance(1_000)
      await v.verify(await sign(gitlabClaims))

      handlers.set(jwksKey(GITLAB), json({}, 404))
      clock += STATE_CHANGE_INTERVAL_MS
      await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'issuer_unusable')
      assertLogged(ERROR, new RegExp('is now unusable \\(was unreachable\\): .*keys" answered ' +
        'HTTP 404\\. Cached keys fetched 5m ago are not used after an unusable response'))
    })

    // An unusable answer counts as the first failure, so the grace period starts there.
    it('logs a switch from unusable to unreachable, when stale keys can be used again', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), json({}, 404))
      advance(1_000)
      const firstFailure = clock
      await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'issuer_unusable')

      handlers.set(jwksKey(GITLAB), down)
      clock += STATE_CHANGE_INTERVAL_MS
      assert.equal((await v.verify(await sign(gitlabClaims))).keys.stale, true)
      assertLogged(WARNING, new RegExp('is now unreachable \\(was unusable\\): .*keys": "fetch ' +
        `failed.*Cached keys fetched 5m ago will be used until ${
          iso(firstFailure + STALE_KEYS_GRACE_MS)}\\. Retrying in 30 s`))
    })

    it('says in that switch if the grace period is already over', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), json({}, 404))
      advance(1_000)
      const firstFailure = clock
      await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'issuer_unusable')

      handlers.set(jwksKey(GITLAB), down)
      clock = firstFailure + STALE_KEYS_GRACE_MS
      await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'grace_expired')
      assertLogged(ERROR, /is now unreachable \(was unusable\)/)
      assertLogged(ERROR, literal('Cached keys fetched 1h0m ago are not used: the 1-hour grace ' +
        `period after the first failure at ${iso(firstFailure)} ended at ${
          iso(firstFailure + STALE_KEYS_GRACE_MS)}. Retrying in 30 s`))
      assert.equal(entries(/stopped using cached keys/).length, 0)
    })

    it('limits failure messages for a flapping issuer and counts the rest', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))

      // Fail, recover, fail, recover, all within 5 minutes.
      for (const handler of [down, json(jwksOf(rsa)), down, json(jwksOf(rsa))]) {
        handlers.set(jwksKey(GITLAB), handler)
        clock += FAILURE_WAIT_MS
        await v.verify(await sign(gitlabClaims))
      }
      // The first failure and its recovery are logged; the second failure gets the ordinary
      // line, and its recovery (after an unlogged failure) is only counted.
      assert.equal(entries(/became unreachable/).length, 1)
      assert.equal(entries(/recovered/).length, 1)
      assert.equal(entries(/ is unreachable: /).length, 1)

      // The next failure after 5 minutes is logged again, with the count.
      handlers.set(jwksKey(GITLAB), down)
      clock += STATE_CHANGE_INTERVAL_MS
      await v.verify(await sign(gitlabClaims))
      assert.equal(entries(/became unreachable/).length, 2)
      assertLogged(WARNING,
        /became unreachable: .*\. 2 more failure or recovery changes were not logged/)
    })

    it('always logs a recovery after a logged failure', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)
      advance(1_000)
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), json(jwksOf(rsa)))
      clock += FAILURE_WAIT_MS
      await v.verify(await sign(gitlabClaims))
      assert.equal(entries(/recovered: it had been failing since/).length, 1)
    })

    it('logs the end of the grace period once, never suppressed', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)
      advance(1_000)
      const firstFailure = clock
      await v.verify(await sign(gitlabClaims))

      clock = firstFailure + STALE_KEYS_GRACE_MS
      for (let i = 0; i < 3; i++) {
        await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'grace_expired')
      }
      const ended = entries(/stopped using cached keys/)
      assert.equal(ended.length, 1)
      assert.equal(ended[0]!.priority, ERROR)
      assert.match(ended[0]!.message, literal('the 1-hour grace period after the first ' +
        `failure at ${iso(firstFailure)} ended at ${iso(firstFailure + STALE_KEYS_GRACE_MS)}`))
    })

    it('says at the start of an outage if the keys are already too old', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      const fetchedAt = clock
      handlers.set(jwksKey(GITLAB), down)
      clock = fetchedAt + STALE_KEYS_MAX_AGE_MS + 1
      await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'keys_too_old')
      assertLogged(ERROR, literal(`are not used: keys fetched at ${iso(fetchedAt)} reached ` +
        `the 24-hour age limit at ${iso(fetchedAt + STALE_KEYS_MAX_AGE_MS)}`))
      assert.equal(entries(/stopped using cached keys/).length, 0)
    })

    // The ordinary line for a failed fetch that isn't logged as a state change.
    const ordinary = () => entries(/ is unreachable: /).map(entry => entry.priority)

    it('logs later failures as warnings only while cached keys can be used', async() => {
      const v = stale()
      await v.verify(await sign(gitlabClaims))
      handlers.set(jwksKey(GITLAB), down)
      advance(1_000)
      const firstFailure = clock
      await v.verify(await sign(gitlabClaims))

      clock = firstFailure + STALE_KEYS_GRACE_MS - 1
      await v.verify(await sign(gitlabClaims))
      assert.deepEqual(ordinary(), [WARNING])

      for (let i = 0; i < 2; i++) {
        clock += FAILURE_WAIT_MS
        await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'grace_expired')
      }
      assert.deepEqual(ordinary(), [WARNING, ERROR, ERROR])
    })

    it('logs later failures as errors when there are no cached keys', async() => {
      handlers.set(discoveryKey(GITLAB), down)
      const v = verifier()
      await unavailable(v.verify(await sign(gitlabClaims)), 30)
      clock += FAILURE_WAIT_MS
      await unavailable(v.verify(await sign(gitlabClaims)), 30)
      assert.deepEqual(ordinary(), [ERROR])
    })

    it('logs an unlogged switch to unreachable as an error without cached keys', async() => {
      handlers.set(discoveryKey(GITLAB), json({}, 404))
      const v = verifier()
      await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'issuer_unusable')
      handlers.set(discoveryKey(GITLAB), down)
      clock += FAILURE_WAIT_MS
      await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'issuer_unreachable')
      assert.equal(entries(/is now unreachable/).length, 0)
      assert.deepEqual(ordinary(), [ERROR])
    })

    it('writes counts as a summary at most once a minute', async() => {
      handlers.set(discoveryKey(GITLAB), down)
      const v = verifier()
      const token = await sign(gitlabClaims)
      await unavailable(v.verify(token), 30)
      const start = clock
      clock += 10_000
      await unavailable(v.verify(token), 20)
      await unavailable(v.verify(token), 20)
      assert.equal(entries(/summary/).length, 0)

      // The next event after the minute writes the summary first. The first 503 of the
      // minute had its own line, so only the other two are counted.
      clock = start + SUMMARY_INTERVAL_MS
      await unavailable(v.verify(token), 30)
      const summaries = entries(/Trusted issuer summary for https:\/\/gitlab\.test/)
      assert.equal(summaries.length, 1)
      assert.equal(summaries[0]!.priority, WARNING)
      assert.match(summaries[0]!.message, /: 503 issuer_unreachable x2$/)
    })

    describe('503 refusals', () => {
      it('logs the first 503 per code each minute as a warning, and counts the rest',
        async() => {
          handlers.set(discoveryKey(GITLAB), down)
          const v = verifier()
          const token = await sign(gitlabClaims)
          const start = clock
          await unavailable(v.verify(token), 30)
          clock += 10_000
          await unavailable(v.verify(token), 20)
          await unavailable(v.verify(token), 20)

          const lines = entries(/refused with 503/)
          assert.equal(lines.length, 1)
          assert.equal(lines[0]!.priority, WARNING)
          assert.equal(lines[0]!.message, `ID token refused with 503 (issuer_unreachable) for ${
            GITLAB}: ${GITLAB}/.well-known/openid-configuration: "fetch failed (other side ` +
            `closed)". Retry-After: 30 s. Until ${iso(start + SUMMARY_INTERVAL_MS)}, further ` +
            'issuer_unreachable refusals for it are only counted')

          // A new minute: the summary, then a line of its own again.
          clock = start + SUMMARY_INTERVAL_MS
          await unavailable(v.verify(token), 30)
          assertLogged(WARNING,
            /summary for https:\/\/gitlab\.test: .*: 503 issuer_unreachable x2$/)
          assert.equal(entries(/refused with 503 \(issuer_unreachable\)/).length, 2)
        })

      it('logs each code separately', async() => {
        const v = verifier({jwksCacheMaxAgeMs: 0})
        await v.verify(await sign(gitlabClaims))
        handlers.set(jwksKey(GITLAB), down)
        advance(1_000)
        const firstFailure = clock
        // Stale keys work during the grace period; an unknown key gets 503 at once.
        await v.verify(await sign(gitlabClaims))
        await unavailable(v.verify(await sign(gitlabClaims, {kid: 'unknown'})), 30, null,
          'issuer_unreachable')
        clock = firstFailure + STALE_KEYS_GRACE_MS
        for (let i = 0; i < 3; i++) {
          await unavailable(v.verify(await sign(gitlabClaims)), 30, null, 'grace_expired')
        }
        assert.equal(entries(/refused with 503 \(issuer_unreachable\)/).length, 1)
        const grace = entries(/refused with 503 \(grace_expired\)/)
        assert.equal(grace.length, 1)
        assert.match(grace[0]!.message, literal('the 1-hour grace period after the first ' +
          `failure at ${iso(firstFailure)} ended at`))
      })

      it('logs no claims: the token\'s signature could not be checked', async() => {
        handlers.set(discoveryKey(GITLAB), down)
        const v = verifier()
        await unavailable(v.verify(await sign({...gitlabClaims, secret: 'hunter2'})), 30)
        assert.equal(entries(/refused with 503/).length, 1)
        assert.ok(!logs.some(entry => /hunter2|Alice|mycompany/.test(entry.message)),
          logs.map(entry => entry.message).join('\n'))
      })
    })

    it('quotes the key list URL and fetch errors, which can contain text from the issuer',
      async() => {
        // fetch's messages can include names from the issuer's TLS certificate.
        const evil: FetchFunction = (url, init) => url.endsWith('/keys') ?
          Promise.reject(new Error('certificate names "evil\u202E\u001B[31m"')) :
          stubFetch(url, init)
        await unavailable(verifier({fetch: evil}).verify(await sign(gitlabClaims)), 30)
        assertLogged(logger.Level.INFO, literal(`discovered: keys will be fetched from "${
          GITLAB}/keys"`))
        assertLogged(ERROR, literal(`became unreachable: "${GITLAB}/keys": "certificate ` +
          'names \\"evil\\u202e\\u001b[31m\\""'))
        assertLogged(WARNING, literal('refused with 503 (issuer_unreachable)'))
        assert.ok(logs.every(entry => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(entry.message)))
      })

    describe('rejections', () => {
      it('logs the first rejection per code each minute, and counts the rest', async() => {
        const v = verifier()
        const bad = await sign(gitlabClaims, {key: await makeKey('RS256', 'rsa-1')})
        for (let i = 0; i < 5; i++) {
          await rejects(v.verify(bad), 'bad_signature')
        }
        await rejects(v.verify(await sign({...gitlabClaims, aud: 'x'})), 'audience')
        assert.equal(entries(literal(`rejected with 401 (bad_signature) for ${GITLAB}`)).length, 1)
        assert.equal(entries(/rejected with 401 \(audience\)/).length, 1)

        advance(SUMMARY_INTERVAL_MS)
        await rejects(v.verify(bad), 'bad_signature')
        assertLogged(logger.Level.INFO,
          /summary for https:\/\/gitlab\.test: since .*: 401 bad_signature x4/)
        // A new minute: logged individually again.
        assert.equal(entries(/rejected with 401 \(bad_signature\)/).length, 2)
      })

      it('puts unconfigured issuers and undecodable tokens in one bucket', async() => {
        const v = verifier()
        for (const iss of ['https://a.test', 'https://b.test', 'https://c.test']) {
          await rejects(v.verify(await sign({...gitlabClaims, iss})), 'unknown_issuer')
        }
        await rejects(v.verify('abc.def.ghi'), 'malformed')
        assert.equal(entries(
          literal('rejected with 401 (unknown_issuer) for unknown issuer: iss "https://a.test"')
        ).length, 1)
        assert.equal(entries(/\(malformed\) for unknown issuer: token cannot be decoded/).length, 1)
        assert.equal(entries(/b\.test|c\.test/).length, 0)
      })

      it('logs only jose\'s message for a token that fails verification', async() => {
        const v = verifier()
        await rejects(v.verify(await sign({...gitlabClaims, aud: 'x', secret: 'hunter2'})),
          'audience')
        assertLogged(logger.Level.INFO,
          literal(`(audience) for ${GITLAB}: "unexpected \\"aud\\" claim value".`))
        assert.ok(!logged(logger.Level.INFO, /hunter2|Alice/))
      })

      it('logs the reason and identifying claims of a verified token', async() => {
        const v = verifier()
        await rejects(v.verify(await sign({...gitlabClaims, pipeline_source: 'cron'})),
          'condition_failed')
        assertLogged(logger.Level.INFO, new RegExp(
          '\\(condition_failed\\) for https://gitlab\\.test: claim "pipeline_source" value ' +
          '"cron" is not an allowed value; .*project_path="mycompany/app"'))
      })

      it('logs identifying claims for an audience array with other values', async() => {
        const v = verifier()
        await rejects(v.verify(await sign({...gitlabClaims, aud: [AUDIENCE, 'other']})),
          'audience')
        assertLogged(logger.Level.INFO, new RegExp(
          '\\(audience\\) for https://gitlab\\.test: aud is a list of 2 values; a list must ' +
          'hold only the configured audience; .*project_path="mycompany/app"'))
      })

      it('escapes control, format and separator characters, and shortens values', async() => {
        const v = verifier()
        const iss = 'https://evil.test/\u001B[31m\u0085\u202E\u2028\u2029\u{E0001}' + 'x'.repeat(500)
        await rejects(v.verify(await sign({...gitlabClaims, iss})), 'unknown_issuer')
        const [entry] = entries(/unknown_issuer/)
        assert.ok(entry)
        assert.match(entry.message,
          literal('"https://evil.test/\\u001b[31m\\u0085\\u202e\\u2028\\u2029\\u{e0001}xxx'))
        assert.ok(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(entry.message))
        assert.ok(!entry.message.includes('x'.repeat(200)))
      })

      // jose's message for an unknown name in the crit header contains the name, and jose checks
      // crit before the signature. So anyone could otherwise write lines of their own to the log.
      it('escapes and shortens jose\'s message, which can contain text from the token', async() => {
        const line = '\n2026-12-29T00:00:00.000Z INF/api:trusted-issuers 1 [*] ID token accepted'
        const name = `x${line}\r\u001B[2K\u2028${'y'.repeat(500)}`
        const token = `${b64url({alg: 'RS256', crit: [name]})}.${b64url(gitlabClaims)}.AAAA`
        await rejects(verifier().verify(token), 'invalid_token')
        const [entry] = entries(/invalid_token/)
        assert.ok(entry)
        assert.match(entry.message, literal(`(invalid_token) for ${GITLAB}: "Extension Header ` +
          'Parameter \\"x\\n2026-12-29T00:00:00.000Z INF/api:trusted-issuers 1 [*] ID token ' +
          'accepted\\r\\u001b[2K\\u2028yyy'))
        assert.ok(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(entry.message))
        assert.ok(!entry.message.includes('y'.repeat(200)))
      })

      it('logs outcomes decided by the handler through the same buckets', async() => {
        const v = verifier()
        const result = await v.verify(await sign(gitlabClaims))
        v.refused(result, 401, 'unknown_user')
        v.refused(result, 401, 'unknown_user')
        v.refused(result, 403, 'access_token_route')
        v.refused(result, 403, 'admin_operation')
        v.refused(result, 403, 'admin_operation')
        assert.equal(entries(new RegExp(
          'rejected with 401 \\(unknown_user\\) for https://gitlab\\.test: ' +
          'user "Alice@Example\\.com"; .*project_path="mycompany/app"')).length, 1)
        assert.equal(entries(/rejected with 403 \(access_token_route\)/).length, 1)
        assert.equal(entries(new RegExp(
          'rejected with 403 \\(admin_operation\\) for https://gitlab\\.test: ' +
          'user "Alice@Example\\.com"; ')).length, 1)
        // The repeats are counted per code in the next summary.
        advance(SUMMARY_INTERVAL_MS)
        v.refused(result, 403, 'admin_operation')
        assertLogged(logger.Level.INFO,
          new RegExp('summary for https://gitlab\\.test: since .*: ' +
            '401 unknown_user x1, 403 admin_operation x1$'))
        assert.equal(entries(/rejected with 403 \(admin_operation\)/).length, 2)
      })
    })

    describe('audit line', () => {
      it('logs an accepted token once, with keys=fresh', async() => {
        const v = verifier()
        const token = await sign({...gitlabClaims, jti: 'job-1'})
        assert.equal(v.accepted(await v.verify(token)), true)
        assert.equal(v.accepted(await v.verify(token)), false)
        const lines = entries(/ID token accepted/)
        assert.equal(lines.length, 1)
        assert.equal(lines[0]!.priority, logger.Level.INFO)
        assert.match(lines[0]!.message, literal(`ID token accepted from ${GITLAB} for ` +
          '"Alice@Example.com" keys=fresh ' +
          'sub="project_path:mycompany/app:ref_type:branch:ref:main" jti="job-1"'))
      })

      // The email or login in a token can belong to someone else; these IDs can't.
      it('names the GitLab user who ran the job by user_id, with an email mapping', async() => {
        const v = verifier()
        v.accepted(await v.verify(await sign({
          ...gitlabClaims, user_id: '8', user_login: 'someone-else'
        })))
        const lines = entries(/ID token accepted/)
        assert.equal(lines.length, 1)
        assert.match(lines[0]!.message, literal(' user_id="8"'))
        assert.doesNotMatch(lines[0]!.message, /user_login/)
      })

      it('names the GitHub account that started the run by actor_id and actor', async() => {
        const byLogin: IssuerConfig = {
          ...githubEntry
        , user: {
            kind: 'table', claim: 'actor', emails: new Map([['mr-pink', 'mr.pink@example.com']])
          }
        }
        const v = verifier({}, configOf(byLogin))
        v.accepted(await v.verify(await sign({...githubClaims, actor: 'mr-pink'})))
        const lines = entries(/ID token accepted/)
        assert.equal(lines.length, 1)
        assert.match(lines[0]!.message, literal(' actor="mr-pink" actor_id="1234567"'))
      })

      it('treats tokens with different jti, or without jti, separately', async() => {
        const v = verifier()
        assert.equal(v.accepted(await v.verify(await sign({...gitlabClaims, jti: 'a'}))), true)
        assert.equal(v.accepted(await v.verify(await sign({...gitlabClaims, jti: 'b'}))), true)
        const noJti = await sign(gitlabClaims)
        assert.equal(v.accepted(await v.verify(noJti)), true)
        assert.equal(v.accepted(await v.verify(noJti)), false)
        advance(1_000)
        assert.equal(v.accepted(await v.verify(await sign(gitlabClaims))), true)
      })

      it('writes pending counts with the next accepted request after the minute', async() => {
        const v = verifier()
        const token = await sign({...gitlabClaims, jti: 'job-1'})
        const result = await v.verify(token)
        v.refused(result, 401, 'unknown_user')
        v.refused(result, 401, 'unknown_user')
        v.refused(result, 401, 'unknown_user')
        // Within the minute, an accepted request doesn't write the summary.
        assert.equal(v.accepted(result), true)
        assert.equal(entries(/summary/).length, 0)
        // After the minute, it does, even for a token that isn't logged again.
        advance(SUMMARY_INTERVAL_MS)
        assert.equal(v.accepted(await v.verify(token)), false)
        const summaries = entries(/summary/)
        assert.equal(summaries.length, 1)
        assert.equal(summaries[0]!.priority, logger.Level.INFO)
        assert.match(summaries[0]!.message,
          /^Trusted issuer summary for https:\/\/gitlab\.test: since .*: 401 unknown_user x2$/)
        // The counts were written once, and are not written again.
        advance(SUMMARY_INTERVAL_MS)
        v.accepted(await v.verify(token))
        assert.equal(entries(/summary/).length, 1)
      })

      it('logs a token again after it expires', async() => {
        const v = verifier()
        const token = await sign({...gitlabClaims, jti: 'job-1'}, {exp: nowSeconds() + 60})
        assert.equal(v.accepted(await v.verify(token)), true)
        advance(61_000)
        // Expired by its exp, but still within the 30 s clock tolerance.
        assert.equal(v.accepted(await v.verify(token)), true)
      })

      it('shows stale keys and their age', async() => {
        const v = stale()
        await v.verify(await sign(gitlabClaims))
        handlers.set(jwksKey(GITLAB), down)
        clock += 23 * 60_000
        v.accepted(await v.verify(await sign({...gitlabClaims, jti: 'job-2'})))
        assertLogged(logger.Level.INFO, /ID token accepted .* keys=stale\(age 23m\)/)
      })

      it('never stores the token itself', async() => {
        const token = await sign(gitlabClaims)
        const result = await verifier().verify(token)
        assert.ok(!JSON.stringify(result).includes(token.split('.')[2]!))
        assert.match(result.auditKey, /^[A-Za-z0-9_-]{43}$/)
      })
    })
  })
})
