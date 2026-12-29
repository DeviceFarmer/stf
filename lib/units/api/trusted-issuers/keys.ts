// Finds and caches each trusted issuer's signing keys.
//
// Nothing is fetched at startup. On first use of an issuer, STF fetches its OpenID discovery
// document, checks it, and hands the key list URL (jwks_uri) to jose's createRemoteJWKSet.
// jose caches the key list, fetches it again once it is JWKS_CACHE_MAX_AGE_MS old, and also
// when a token names a key it doesn't have (at most once per JWKS_COOLDOWN_MS). Until it may
// fetch again, STF can't tell a made-up key from one the issuer has just started to use, so
// such a token gets IssuerUnavailableError (503). It is rejected (401) only when a fetch made
// for it, or for a concurrent request, has no key for it.
//
// A failed fetch is one of two kinds:
// - an outage: no answer (network error or timeout), or HTTP 429 or 5xx.
// - an unusable answer: anything else that isn't a usable document, such as a redirect,
//   another HTTP error, invalid JSON, or a discovery document naming a different issuer.
//   Usually a configuration problem.
//
// After either kind, STF waits FAILURE_WAIT_MS before contacting that issuer again. Until a
// fetch succeeds, a token is verified only with a cached key that is either fresh (fetched
// less than JWKS_CACHE_MAX_AGE_MS ago) or, during an outage, stale but within both limits:
// - less than STALE_KEYS_GRACE_MS since the first failed fetch of the outage, and
// - less than STALE_KEYS_MAX_AGE_MS since the keys were last fetched.
// Any other token gets IssuerUnavailableError (503).
//
// Logging (see log.ts): an issuer becoming unreachable or unusable (at most once per
// STATE_CHANGE_INTERVAL_MS), a limit ending, and recovery are logged once each, as state
// changes. Other failed fetches get one line each, which the wait limits. A failed fetch is a
// warning while cached keys may still be used during an outage. It is an error when there are
// none, as every token from the issuer then gets 503, and after any unusable answer.

import {createLocalJWKSet, createRemoteJWKSet, customFetch, errors} from 'jose'
import type {
  CryptoKey
, FetchImplementation
, FlattenedJWSInput
, JWSHeaderParameters
, RemoteJWKSet
} from 'jose'

import {IssuerUnavailableError} from './errors.js'
import type {UnavailableCode} from './errors.js'
import {formatAge, safe} from './format.js'
import {STATE_CHANGE_INTERVAL_MS, TrustedIssuerLog} from './log.js'

// Time allowed for each request to an issuer.
export const FETCH_TIMEOUT_MS = 5_000
// After a failed fetch, how long STF waits before contacting the issuer again.
export const FAILURE_WAIT_MS = 30_000
// How long a key list is used before jose fetches it again (jose's default).
export const JWKS_CACHE_MAX_AGE_MS = 10 * 60_000
// After a successful key list fetch, how long a token naming an unknown key gets 503 without
// fetching the list again (jose's default).
export const JWKS_COOLDOWN_MS = 30_000
// During an outage, how long after the first failed fetch stale keys may still be used.
export const STALE_KEYS_GRACE_MS = 60 * 60_000
// During an outage, the oldest keys (time since last successful fetch) that may be used.
export const STALE_KEYS_MAX_AGE_MS = 24 * 60 * 60_000

export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>

// For tests. Production uses the defaults above.
export interface IssuerKeysOptions {
  // Used for every request to an issuer. Tests pass one that reaches a local stub server.
  fetch?: FetchFunction
  now?: () => number
  timeoutMs?: number
  jwksCacheMaxAgeMs?: number
  jwksCooldownMs?: number
}

// How the key that verified a token was found. Filled in by the resolver.
export interface KeyUse {
  stale: boolean
  // Time since the key list was last fetched.
  ageMs: number
}

export type KeyResolver = (header: JWSHeaderParameters, token: FlattenedJWSInput) =>
  Promise<CryptoKey>

type FailureKind = 'outage' | 'unusable'

interface IssuerState {
  issuer: string
  jwks?: RemoteJWKSet
  discovery?: Promise<RemoteJWKSet>
  // Until when (ms) STF won't contact the issuer, after a failure. 0 when not waiting.
  waitUntil: number
  // The last failure since the last successful fetch.
  failure?: {kind: FailureKind, reason: string}
  // When the first failure since the last successful fetch happened. 0 if none.
  failingSince: number
  // When the key list was last fetched successfully. 0 if never.
  fetchedAt: number
  // How many times it was fetched successfully.
  fetches: number
  // Whether the last state change logged was a failure.
  loggedFailing: boolean
  // When a failure was last logged as a state change.
  failureLoggedAt: number
  // State changes not logged because of the rate limit, since the last one logged.
  unloggedChanges: number
  // Whether the end of a limit on stale keys has been logged in this outage.
  limitLogged: boolean
}

// The issuer answered, but with something STF can't use.
class UnusableResponse extends Error {}

// The issuer answered with HTTP 429 or 5xx.
class IssuerOutage extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Whole seconds, rounded up. Its main use is the Retry-After header, which HTTP allows only in
// whole seconds; rounding down would tell clients to retry before the wait is over, and get
// another 503. The log messages that use it give constants (FETCH_TIMEOUT_MS,
// FAILURE_WAIT_MS) that are whole seconds anyway; only tests, with shorter timeouts, see
// rounding there.
function seconds(ms: number) {
  return Math.ceil(ms / 1000)
}

// Exact hours, not rounded. Only used to name the stale-key limits in log messages; rounding
// would misstate a limit that isn't a whole number of hours (1.5 hours as "2-hour"). The
// limits are whole hours, so no fraction is shown in practice.
function hours(ms: number) {
  return ms / (60 * 60_000)
}

function iso(ms: number) {
  return new Date(ms).toISOString()
}

// Throws unless the response is HTTP 200. `url` is the URL as messages show it.
function checkStatus(url: string, response: Response) {
  const status = response.status
  if (status === 200) {
    return
  }
  if (status >= 300 && status < 400) {
    const location = response.headers.get('location')
    throw new UnusableResponse(`redirects aren't followed: ${url} answered HTTP ${status}` +
      (location ? ` redirecting to ${safe(location)}` : ''))
  }
  if (status === 429 || status >= 500) {
    throw new IssuerOutage(`${url} answered HTTP ${status}`)
  }
  throw new UnusableResponse(`${url} answered HTTP ${status}`)
}

function checkIssuer(url: string, configured: string, discovered: unknown) {
  if (discovered === configured) {
    return
  }
  const hint = typeof discovered === 'string' &&
    discovered.replace(/\/$/, '') === configured.replace(/\/$/, '') ?
    ' (they differ only by a trailing slash)' :
    ''
  throw new UnusableResponse(`${url} names issuer ${safe(discovered)}, but the ` +
    `configured issuer is ${JSON.stringify(configured)}${hint}`)
}

function checkJwksUri(url: string, value: unknown): URL {
  let jwksUri
  try {
    jwksUri = new URL(value as string)
  }
  catch {
    throw new UnusableResponse(`${url} has no valid jwks_uri`)
  }
  if (jwksUri.protocol !== 'https:') {
    throw new UnusableResponse(`${url} has a jwks_uri that is not HTTPS: ${safe(jwksUri.href)}`)
  }
  return jwksUri
}

// OpenID Connect Discovery 1.0, section 4: remove a trailing '/' before appending.
function discoveryUrl(issuer: string) {
  return issuer.replace(/\/$/, '') + '/.well-known/openid-configuration'
}

export class IssuerKeys {
  private readonly states = new Map<string, IssuerState>()
  private readonly log: TrustedIssuerLog
  private readonly fetch: FetchFunction
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly jwksCacheMaxAgeMs: number
  private readonly jwksCooldownMs: number

  constructor(log: TrustedIssuerLog, options: IssuerKeysOptions = {}) {
    this.log = log
    this.fetch = options.fetch || ((url, init) => fetch(url, init))
    this.now = options.now || Date.now
    this.timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS
    this.jwksCacheMaxAgeMs = options.jwksCacheMaxAgeMs ?? JWKS_CACHE_MAX_AGE_MS
    this.jwksCooldownMs = options.jwksCooldownMs ?? JWKS_COOLDOWN_MS
  }

  // A key resolver for jose's jwtVerify, which records in `use` how the key was found.
  // It may throw IssuerUnavailableError.
  resolver(issuer: string, use: KeyUse): KeyResolver {
    return async(header, token) => {
      const state = this.state(issuer)
      const jwks = await this.discover(state)

      if (!this.waiting(state)) {
        const fetches = state.fetches
        try {
          const key = await jwks(header, token)
          use.stale = false
          use.ageMs = this.now() - state.fetchedAt
          return key
        }
        catch (err) {
          // Unless a key list fetch made for this token (or a concurrent one) just failed, the
          // key list has no key for this token, or the key doesn't fit it. If the list wasn't
          // fetched for this token, it was fetched too recently for jose to fetch it again.
          if (!this.waiting(state)) {
            if (err instanceof errors.JWKSNoMatchingKey && state.fetches === fetches) {
              throw this.tooRecent(state)
            }
            throw err
          }
        }
      }
      return this.fromCache(state, jwks, header, token, use)
    }
  }

  private state(issuer: string): IssuerState {
    let state = this.states.get(issuer)
    if (!state) {
      state = {
        issuer
      , waitUntil: 0
      , failingSince: 0
      , fetchedAt: 0
      , fetches: 0
      , loggedFailing: false
      , failureLoggedAt: -Infinity
      , unloggedChanges: 0
      , limitLogged: false
      }
      this.states.set(issuer, state)
    }
    return state
  }

  private waiting(state: IssuerState) {
    return state.waitUntil > this.now()
  }

  // Called once for each failed fetch (concurrent requests share a fetch). `url` is the URL as
  // messages show it.
  private fail(state: IssuerState, url: string, err: unknown) {
    const now = this.now()
    const kind: FailureKind = err instanceof UnusableResponse ? 'unusable' : 'outage'
    let reason
    if (err instanceof UnusableResponse || err instanceof IssuerOutage) {
      reason = err.message
    }
    else if (err instanceof Error && err.name === 'TimeoutError') {
      reason = `${url}: no answer within ${seconds(this.timeoutMs)} s`
    }
    // fetch's messages can include text from the issuer, such as the names in its TLS
    // certificate, so they are quoted like any other value from the issuer.
    else if (err instanceof Error) {
      reason = `${url}: ${safe(err.message +
        (err.cause instanceof Error ? ` (${err.cause.message})` : ''))}`
    }
    else {
      reason = `${url}: ${safe(err)}`
    }

    const previous = state.failure?.kind
    state.waitUntil = now + FAILURE_WAIT_MS
    state.failure = {kind, reason}
    state.failingSince = state.failingSince || now

    const level = kind === 'outage' && this.hasKeysToUse(state, now) ? 'warn' : 'error'
    const description = kind === 'unusable' ? 'unusable' : 'unreachable'
    const retry = `Retrying in ${seconds(FAILURE_WAIT_MS)} s`
    const changed = previous !== kind
    if (changed && now - state.failureLoggedAt >= STATE_CHANGE_INTERVAL_MS) {
      state.failureLoggedAt = now
      state.loggedFailing = true
      const became = previous ?
        `is now ${description} (was ${previous === 'unusable' ? 'unusable' : 'unreachable'})` :
        `became ${description}`
      this.log.stateChange(state.issuer, level,
        `${became}: ${reason}. ${this.keyStatus(state, now)}. ${retry}${this.unlogged(state)}`)
      return
    }
    if (changed) {
      state.unloggedChanges++
    }
    this.log.issuerEvent(state.issuer, level, `is ${description}: ${reason}. ${retry}`)
  }

  // Called once for each successful key list fetch.
  private succeed(state: IssuerState) {
    const now = this.now()
    if (state.failingSince) {
      if (state.loggedFailing) {
        state.loggedFailing = false
        this.log.stateChange(state.issuer, 'info', `recovered: it had been failing since ${
          iso(state.failingSince)} (${formatAge(now - state.failingSince)}, until this ` +
          `successful fetch)${this.unlogged(state)}`)
      }
      else {
        state.unloggedChanges++
      }
    }
    state.waitUntil = 0
    delete state.failure
    state.failingSince = 0
    state.limitLogged = false
    state.fetchedAt = now
    state.fetches++
  }

  private unlogged(state: IssuerState) {
    const n = state.unloggedChanges
    state.unloggedChanges = 0
    return n ? `. ${n} more failure or recovery changes were not logged` : ''
  }

  // Until when cached keys may be used, while the issuer is failing.
  private keysUsableUntil(state: IssuerState) {
    const fresh = state.fetchedAt + this.jwksCacheMaxAgeMs
    if (state.failure?.kind !== 'outage') {
      return fresh
    }
    const stale = Math.min(
      state.failingSince + STALE_KEYS_GRACE_MS, state.fetchedAt + STALE_KEYS_MAX_AGE_MS)
    return Math.max(fresh, stale)
  }

  // Whether there are cached keys that may still be used, while the issuer is failing.
  private hasKeysToUse(state: IssuerState, now: number) {
    return Boolean(state.jwks && state.fetchedAt) && this.keysUsableUntil(state) > now
  }

  private limitText(state: IssuerState, limit: 'grace' | 'age', end: number) {
    return limit === 'grace' ?
      `the ${hours(STALE_KEYS_GRACE_MS)}-hour grace period after the first failure at ${
        iso(state.failingSince)} ended at ${iso(end)}` :
      `keys fetched at ${iso(state.fetchedAt)} reached the ${
        hours(STALE_KEYS_MAX_AGE_MS)}-hour age limit at ${iso(end)}`
  }

  // Describes the cached keys for a state-change message.
  private keyStatus(state: IssuerState, now: number) {
    if (!state.jwks || !state.fetchedAt) {
      return 'No cached keys'
    }
    const fetched = `Cached keys fetched ${formatAge(now - state.fetchedAt)} ago`
    const until = this.keysUsableUntil(state)
    if (until > now) {
      return `${fetched} will be used until ${iso(until)}`
    }
    if (state.failure?.kind !== 'outage') {
      return `${fetched} are not used after an unusable response`
    }
    // Already over a limit when the outage starts: no separate message later.
    state.limitLogged = true
    const grace = state.failingSince + STALE_KEYS_GRACE_MS
    const age = state.fetchedAt + STALE_KEYS_MAX_AGE_MS
    return `${fetched} are not used: ` +
      this.limitText(state, grace <= age ? 'grace' : 'age', Math.min(grace, age))
  }

  private unavailable(state: IssuerState, code?: UnavailableCode, detail?: string) {
    const retryAfter = Math.max(1, seconds(state.waitUntil - this.now()))
    const reason = (state.failure?.reason || 'unknown failure') + (detail ? `; ${detail}` : '')
    const defaultCode = state.failure?.kind === 'unusable' ?
      'issuer_unusable' :
      'issuer_unreachable'
    return new IssuerUnavailableError(code || defaultCode, state.issuer, retryAfter, reason)
  }

  // The issuer isn't failing, but its key list can't be fetched again yet.
  private tooRecent(state: IssuerState) {
    const now = this.now()
    return new IssuerUnavailableError('last_fetch_too_recent', state.issuer
    , Math.max(1, seconds(state.fetchedAt + this.jwksCooldownMs - now))
    , `no key for this token in the key list fetched ${formatAge(now - state.fetchedAt)} ago; ` +
      `STF fetches the list for an unknown key at most once in ${seconds(this.jwksCooldownMs)} s`)
  }

  // Called while a fetch is failing: finds the token's key among the keys already cached,
  // without contacting the issuer, and decides whether it may be used.
  private async fromCache(
    state: IssuerState
  , jwks: RemoteJWKSet
  , header: JWSHeaderParameters
  , token: FlattenedJWSInput
  , use: KeyUse
  ) {
    const cached = jwks.jwks()
    if (!cached) {
      throw this.unavailable(state)
    }
    let key
    try {
      key = await createLocalJWKSet(cached)(header, token)
    }
    catch (err) {
      if (err instanceof errors.JWKSNoMatchingKey) {
        throw this.unavailable(state)
      }
      throw err
    }

    const now = this.now()
    use.ageMs = now - state.fetchedAt
    if (use.ageMs < this.jwksCacheMaxAgeMs) {
      // Fresh: jose wouldn't fetch these keys again yet in any case.
      use.stale = false
      return key
    }
    if (state.failure?.kind !== 'outage') {
      throw this.unavailable(state, 'issuer_unusable',
        'cached keys are not used after an unusable response')
    }
    const grace = state.failingSince + STALE_KEYS_GRACE_MS
    const age = state.fetchedAt + STALE_KEYS_MAX_AGE_MS
    if (now >= Math.min(grace, age)) {
      const limit = grace <= age ? 'grace' : 'age'
      const text = this.limitText(state, limit, Math.min(grace, age))
      if (!state.limitLogged) {
        state.limitLogged = true
        state.loggedFailing = true
        this.log.stateChange(state.issuer, 'error', `stopped using cached keys: ${text}. ` +
          `Tokens get 503 until a key list fetch succeeds${this.unlogged(state)}`)
      }
      throw this.unavailable(state, limit === 'grace' ? 'grace_expired' : 'keys_too_old', text)
    }
    use.stale = true
    return key
  }

  // Resolves to the issuer's key set, discovering it on first use. Concurrent callers share
  // one discovery. Only a successful discovery is cached.
  private discover(state: IssuerState): Promise<RemoteJWKSet> {
    if (state.jwks) {
      return Promise.resolve(state.jwks)
    }
    if (this.waiting(state)) {
      return Promise.reject(this.unavailable(state))
    }
    if (!state.discovery) {
      const url = discoveryUrl(state.issuer)
      state.discovery = this.fetchJwksUri(url, state.issuer)
        .then(jwksUri => {
          state.jwks = createRemoteJWKSet(jwksUri, {
            timeoutDuration: this.timeoutMs
          , cacheMaxAge: this.jwksCacheMaxAgeMs
          , cooldownDuration: this.jwksCooldownMs
          , [customFetch]: this.jwksFetch(state)
          })
          state.waitUntil = 0
          this.log.issuerEvent(state.issuer, 'info', `discovered: keys will be fetched from ${
            safe(jwksUri.href)}`)
          return state.jwks
        }, err => {
          this.fail(state, url, err)
          throw this.unavailable(state)
        })
        .finally(() => {
          delete state.discovery
        })
    }
    return state.discovery
  }

  private async fetchJwksUri(url: string, issuer: string): Promise<URL> {
    const response = await this.fetch(url, {
      headers: {accept: 'application/json'}
    , redirect: 'manual'
    , signal: AbortSignal.timeout(this.timeoutMs)
    })
    checkStatus(url, response)

    const body = await response.text()
    let doc: unknown
    try {
      doc = JSON.parse(body)
    }
    catch {
      throw new UnusableResponse(`${url} did not return valid JSON`)
    }
    if (!isObject(doc)) {
      throw new UnusableResponse(`${url} did not return a JSON object`)
    }
    checkIssuer(url, issuer, doc.issuer)
    return checkJwksUri(url, doc.jwks_uri)
  }

  // The fetch jose uses for the key list. It checks the response itself and records the
  // outcome, so the resolver can tell "the issuer is failing" (503) from "no such key" (401).
  private jwksFetch(state: IssuerState): FetchImplementation {
    return async(url, init) => {
      // The URL comes from the issuer's discovery document, so it is quoted in messages. The
      // discovery URL, built from the config, is not.
      const shown = safe(url)
      try {
        // Already checked in discovery; checked again so no other URL can ever be fetched.
        if (new URL(url).protocol !== 'https:') {
          throw new UnusableResponse(`key list URL ${shown} is not HTTPS`)
        }
        const response = await this.fetch(url, {...init, redirect: 'manual'})
        checkStatus(shown, response)
        const body = await response.text()
        let json: unknown
        try {
          json = JSON.parse(body)
        }
        catch {
          throw new UnusableResponse(`${shown} did not return valid JSON`)
        }
        if (!isObject(json) || !Array.isArray(json.keys) || !json.keys.every(isObject)) {
          throw new UnusableResponse(`${shown} did not return a JSON Web Key Set`)
        }
        this.succeed(state)
        return new Response(body, {status: 200, headers: response.headers})
      }
      catch (err) {
        this.fail(state, shown, err)
        throw err
      }
    }
  }
}
