// Finds the key that a token was signed with, among its issuer's keys.
//
// Nothing is fetched at startup. On first use of an issuer, STF fetches its OpenID discovery
// document, checks it, and hands the key list URL (jwks_uri) to jose's createRemoteJWKSet.
// jose caches the key list, fetches it again once it is JWKS_CACHE_MAX_AGE_MS old, and also
// when a token names a key it doesn't have (at most once per JWKS_COOLDOWN_MS).
//
// A token whose key can't be found gets one of two answers:
// - 401, if a fetch made for it, or for a concurrent request, has no key for it;
// - 503 (IssuerUnavailableError), if STF can't tell. Either the issuer is failing, or its list
//   was fetched too recently to fetch it again: the key may be made up, or one the issuer has
//   just started to use.
//
// The rest is in:
// - issuer-client.ts: the requests to the issuer, and what counts as an outage;
// - issuer-health.ts: the wait after a failed fetch, and logging outages and recoveries;
// - key-limits.ts: how long cached keys may be used while the issuer is failing.

import {createLocalJWKSet, createRemoteJWKSet, customFetch, errors} from 'jose'
import type {CryptoKey, FlattenedJWSInput, JWSHeaderParameters, RemoteJWKSet} from 'jose'

import {IssuerUnavailableError} from './errors.js'
import type {UnavailableCode} from './errors.js'
import {formatAge, safe, wholeSeconds} from './format.js'
import {
  describeFailure
, discoveryUrl
, FETCH_TIMEOUT_MS
, fetchJwksUri
, fetchKeyList
} from './issuer-client.js'
import type {FetchFunction} from './issuer-client.js'
import {IssuerHealth} from './issuer-health.js'
import {cachedKeys, JWKS_CACHE_MAX_AGE_MS} from './key-limits.js'
import type {KeyList} from './key-limits.js'
import type {TrustedIssuerLog} from './log.js'

// After a successful key list fetch, how long a token naming an unknown key gets 503 without
// fetching the list again (jose's default).
export const JWKS_COOLDOWN_MS = 30_000

// For tests. Production uses the defaults.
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

// The keys of one issuer.
class KeysOfIssuer {
  private readonly issuer: string
  private readonly log: TrustedIssuerLog
  private readonly options: Required<IssuerKeysOptions>
  private readonly health: IssuerHealth
  // jose's key set, once discovery has succeeded, and the discovery in progress, if any.
  private jwks?: RemoteJWKSet
  private discovery?: Promise<RemoteJWKSet>
  // The last key list fetched successfully, and how many there have been.
  private keyList?: KeyList
  private fetches = 0

  constructor(issuer: string, log: TrustedIssuerLog, options: Required<IssuerKeysOptions>) {
    this.issuer = issuer
    this.log = log
    this.options = options
    this.health = new IssuerHealth(issuer, log, options.now)
  }

  async find(header: JWSHeaderParameters, token: FlattenedJWSInput, use: KeyUse) {
    const jwks = await this.discover()

    if (!this.health.waiting()) {
      const fetchesBefore = this.fetches
      try {
        const key = await jwks(header, token)
        use.stale = false
        use.ageMs = this.keyAge()
        return key
      }
      catch (err) {
        // Unless a key list fetch made for this token (or a concurrent one) just failed, the
        // key list has no key for this token, or the key doesn't fit it. If the list wasn't
        // fetched for this token, it was fetched too recently for jose to fetch it again.
        if (!this.health.waiting()) {
          if (err instanceof errors.JWKSNoMatchingKey && this.fetches === fetchesBefore) {
            throw this.tooRecent()
          }
          throw err
        }
      }
    }
    return this.findInCache(jwks, header, token, use)
  }

  // Called while the issuer is failing: finds the token's key among the keys already cached,
  // without contacting the issuer, and checks that it may be used.
  private async findInCache(
    jwks: RemoteJWKSet
  , header: JWSHeaderParameters
  , token: FlattenedJWSInput
  , use: KeyUse
  ) {
    const jwksCached = jwks.jwks()
    if (!jwksCached || !this.keyList) {
      throw this.unavailable()
    }
    let key
    try {
      key = await createLocalJWKSet(jwksCached)(header, token)
    }
    catch (err) {
      if (err instanceof errors.JWKSNoMatchingKey) {
        throw this.unavailable()
      }
      throw err
    }

    const now = this.options.now()
    const cached = cachedKeys(this.keyList, this.health.failing(), now)
    if (!cached.usable) {
      if (cached.code !== 'issuer_unusable') {
        this.health.limitEnded(cached.reason)
      }
      throw this.unavailable(cached.code, cached.reason)
    }
    use.stale = cached.stale
    use.ageMs = now - this.keyList.fetchedAt
    return key
  }

  // Resolves to the issuer's key set, discovering it on first use. Concurrent callers share
  // one discovery. Only a successful discovery is cached.
  private async discover(): Promise<RemoteJWKSet> {
    if (this.jwks) {
      return this.jwks
    }
    if (this.health.waiting()) {
      throw this.unavailable()
    }
    this.discovery ??= this.fetchDiscovery().finally(() => {
      delete this.discovery
    })
    return this.discovery
  }

  private async fetchDiscovery(): Promise<RemoteJWKSet> {
    const {fetch, timeoutMs, jwksCacheMaxAgeMs, jwksCooldownMs} = this.options
    let jwksUri
    try {
      jwksUri = await fetchJwksUri(fetch, this.issuer, timeoutMs)
    }
    catch (err) {
      this.health.failed(describeFailure(discoveryUrl(this.issuer), err, timeoutMs), this.keyList)
      throw this.unavailable()
    }
    this.jwks = createRemoteJWKSet(jwksUri, {
      timeoutDuration: timeoutMs
    , cacheMaxAge: jwksCacheMaxAgeMs
    , cooldownDuration: jwksCooldownMs
    , [customFetch]: (url, init) => this.fetchKeys(url, init)
    })
    this.health.discovered()
    this.log.issuerEvent(this.issuer, 'info', `discovered: keys will be fetched from ${
      safe(jwksUri.href)}`)
    return this.jwks
  }

  // The fetch jose uses for the key list. It records the outcome, so that find() can tell "the
  // issuer is failing" (503) from "no such key" (401).
  private async fetchKeys(url: string, init: RequestInit): Promise<Response> {
    const {fetch, timeoutMs, jwksCacheMaxAgeMs, now} = this.options
    let response
    try {
      response = await fetchKeyList(fetch, url, init)
    }
    catch (err) {
      this.health.failed(describeFailure(safe(url), err, timeoutMs), this.keyList)
      throw err
    }
    this.keyList = {fetchedAt: now(), maxAgeMs: jwksCacheMaxAgeMs}
    this.fetches++
    this.health.recovered()
    return response
  }

  private keyAge() {
    return this.options.now() - (this.keyList?.fetchedAt ?? 0)
  }

  // The issuer is failing. Without a code, STF has no key for the token.
  private unavailable(code?: UnavailableCode, detail?: string) {
    const {failure} = this.health
    const reason = (failure?.reason || 'unknown failure') + (detail ? `; ${detail}` : '')
    const defaultCode = failure?.kind === 'unusable' ? 'issuer_unusable' : 'issuer_unreachable'
    return new IssuerUnavailableError(code || defaultCode, this.issuer, this.health.retryAfter()
    , reason)
  }

  // The issuer isn't failing, but its key list can't be fetched again yet.
  private tooRecent() {
    const {jwksCooldownMs} = this.options
    const age = this.keyAge()
    return new IssuerUnavailableError('last_fetch_too_recent', this.issuer
    , Math.max(1, wholeSeconds(jwksCooldownMs - age))
    , `no key for this token in the key list fetched ${formatAge(age)} ago; ` +
      `STF fetches the list for an unknown key at most once in ${wholeSeconds(jwksCooldownMs)} s`)
  }
}

// The keys of all issuers. Each issuer's are found separately, on first use.
export class IssuerKeys {
  private readonly issuers = new Map<string, KeysOfIssuer>()
  private readonly log: TrustedIssuerLog
  private readonly options: Required<IssuerKeysOptions>

  constructor(log: TrustedIssuerLog, options: IssuerKeysOptions = {}) {
    this.log = log
    this.options = {
      fetch: options.fetch || ((url, init) => fetch(url, init))
    , now: options.now || Date.now
    , timeoutMs: options.timeoutMs ?? FETCH_TIMEOUT_MS
    , jwksCacheMaxAgeMs: options.jwksCacheMaxAgeMs ?? JWKS_CACHE_MAX_AGE_MS
    , jwksCooldownMs: options.jwksCooldownMs ?? JWKS_COOLDOWN_MS
    }
  }

  // A key resolver for jose's jwtVerify, which records in `use` how the key was found.
  // It may throw IssuerUnavailableError.
  resolver(issuer: string, use: KeyUse): KeyResolver {
    return async(header, token) => {
      let keys = this.issuers.get(issuer)
      if (!keys) {
        keys = new KeysOfIssuer(issuer, this.log, this.options)
        this.issuers.set(issuer, keys)
      }
      return keys.find(header, token, use)
    }
  }
}
