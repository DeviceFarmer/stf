// Keeps track of whether an issuer is failing, and logs when that changes.
//
// After a failed fetch, STF waits FAILURE_WAIT_MS before it contacts the issuer again.
//
// What is logged:
// - state changes: the issuer becomes unreachable or unusable, STF stops using its cached keys,
//   or the issuer recovers. Failures are logged this way at most once per
//   STATE_CHANGE_INTERVAL_MS, so that an issuer that comes and goes doesn't fill the log. The
//   number of changes left out is given in the next state change.
// - one ordinary line for every other failed fetch, which the wait limits.
// A failed fetch is a warning while cached keys may still be used during an outage. It is an
// error when there are none, as every token from the issuer then gets 503, and after any
// unusable answer.

import {formatAge, formatTime, wholeSeconds} from './format.js'
import type {Failure} from './issuer-client.js'
import {cachedKeys} from './key-limits.js'
import type {CachedKeys, Failing, KeyList} from './key-limits.js'
import type {TrustedIssuerLog} from './log.js'

// After a failed fetch, how long STF waits before contacting the issuer again.
export const FAILURE_WAIT_MS = 30_000
// How often an issuer's failure may be logged as a state change.
export const STATE_CHANGE_INTERVAL_MS = 5 * 60_000

const KIND_WORDS = {outage: 'unreachable', unusable: 'unusable'}

export class IssuerHealth {
  // The last failure since the last successful key list fetch.
  failure?: Failure
  private readonly issuer: string
  private readonly log: TrustedIssuerLog
  private readonly now: () => number
  // Until when (ms) STF won't contact the issuer, after a failure. 0 when not waiting.
  private waitUntil = 0
  // When the first failure since the last successful key list fetch happened. 0 if none.
  private failingSince = 0

  // The rest is only for logging.
  // Whether the last state change logged was a failure.
  private loggedFailing = false
  // When a failure was last logged as a state change.
  private failureLoggedAt = -Infinity
  // State changes not logged because of the rate limit, since the last one logged.
  private unloggedChanges = 0
  // Whether the end of a limit on stale keys has been logged in this outage.
  private limitLogged = false

  constructor(issuer: string, log: TrustedIssuerLog, now: () => number) {
    this.issuer = issuer
    this.log = log
    this.now = now
  }

  waiting() {
    return this.waitUntil > this.now()
  }

  // Whole seconds until the wait is over, at least 1.
  retryAfter() {
    return Math.max(1, wholeSeconds(this.waitUntil - this.now()))
  }

  failing(): Failing {
    return {outage: this.failure?.kind === 'outage', since: this.failingSince}
  }

  // A fetch failed. Called once for each failed fetch (concurrent requests share a fetch).
  // `keys` is the last key list fetched, if any.
  failed(failure: Failure, keys?: KeyList) {
    const now = this.now()
    const previous = this.failure?.kind
    this.waitUntil = now + FAILURE_WAIT_MS
    this.failure = failure
    this.failingSince = this.failingSince || now

    const cached = keys && cachedKeys(keys, this.failing(), now)
    const level = failure.kind === 'outage' && cached?.usable ? 'warn' : 'error'
    const description = KIND_WORDS[failure.kind]
    const retry = `Retrying in ${wholeSeconds(FAILURE_WAIT_MS)} s`
    const changed = previous !== failure.kind
    if (changed && now - this.failureLoggedAt >= STATE_CHANGE_INTERVAL_MS) {
      this.failureLoggedAt = now
      this.loggedFailing = true
      const became = previous ?
        `is now ${description} (was ${KIND_WORDS[previous]})` :
        `became ${description}`
      const status = this.keyStatus(now, keys, cached)
      this.log.stateChange(this.issuer, level,
        `${became}: ${failure.reason}. ${status}. ${retry}${this.unlogged()}`)
      return
    }
    if (changed) {
      this.unloggedChanges++
    }
    this.log.issuerEvent(this.issuer, level, `is ${description}: ${failure.reason}. ${retry}`)
  }

  // Discovery succeeded, so the key list can be fetched now. This isn't a recovery yet: only a
  // key list ends the failure.
  discovered() {
    this.waitUntil = 0
  }

  // The key list was fetched. Called once for each successful fetch.
  recovered() {
    if (this.failingSince) {
      if (this.loggedFailing) {
        this.loggedFailing = false
        const duration = formatAge(this.now() - this.failingSince)
        this.log.stateChange(this.issuer, 'info', 'recovered: it had been failing since ' +
          `${formatTime(this.failingSince)} (${duration}, until this successful fetch)${
            this.unlogged()}`)
      }
      else {
        this.unloggedChanges++
      }
    }
    this.waitUntil = 0
    delete this.failure
    this.failingSince = 0
    this.limitLogged = false
  }

  // A token needed a stale key after one of the limits had ended. Logged once per outage, and
  // never left out.
  limitEnded(reason: string) {
    if (this.limitLogged) {
      return
    }
    this.limitLogged = true
    this.loggedFailing = true
    this.log.stateChange(this.issuer, 'error', `stopped using cached keys: ${reason}. ` +
      `Tokens get 503 until a key list fetch succeeds${this.unlogged()}`)
  }

  // Describes the cached keys for a state change.
  private keyStatus(now: number, keys?: KeyList, cached?: CachedKeys) {
    if (!keys || !cached) {
      return 'No cached keys'
    }
    const fetched = `Cached keys fetched ${formatAge(now - keys.fetchedAt)} ago`
    if (cached.usable) {
      return `${fetched} will be used until ${formatTime(cached.until)}`
    }
    if (cached.code === 'issuer_unusable') {
      return `${fetched} are not used after an unusable response`
    }
    // Already over a limit when this is logged: no separate message later.
    this.limitLogged = true
    return `${fetched} are not used: ${cached.reason}`
  }

  private unlogged() {
    const n = this.unloggedChanges
    this.unloggedChanges = 0
    return n ? `. ${n} more failure or recovery changes were not logged` : ''
  }
}
