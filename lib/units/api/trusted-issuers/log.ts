// Logging for trusted-issuer ID tokens: which lines are written, and which events are only
// counted.
//
// The counts are there to stop the log from growing very fast. STF's logger writes every level,
// and anyone who can reach the API can send bad tokens, as fast as they like. An issuer outage or
// a job that keeps retrying can also cause many refusals. With one line for each, the log would
// grow with the number of requests. Instead, each issuer gets at most one line per reason code
// and one summary in a minute, however many requests are refused. The summary shows how many
// there were. So nothing here is logged once per request:
// - refusals (401, 403, 503): the first with each code in each minute gets a line, and the rest
//   are counted (see MinuteCounts);
// - accepted tokens: one line per token, not per request (see AcceptedTokens);
// - issuer events, such as an outage: decided by issuer-health.ts, and always written.
//
// Counts are kept for each configured issuer, and in UNKNOWN_ISSUER_BUCKET for everything else.
// They are written as a summary with the next request for the issuer after the minute is over,
// accepted or refused, or as part of its next state change. There are no timers.

import crypto from 'node:crypto'

import logger from '../../../util/logger.js'
import type {ForbiddenCode, RejectCode, UnavailableCode} from './errors.js'
import {formatAge, formatClaims, safe} from './format.js'

// How often an issuer's counts may be written as a summary.
export const SUMMARY_INTERVAL_MS = 60_000
// How many accepted tokens are remembered, so each is logged only once.
export const AUDIT_MEMORY_SIZE = 10_000

// The bucket for tokens whose iss isn't configured, or that can't be decoded. Bucket names are
// otherwise only configured issuers (never a token's iss), and the config schema requires
// those to match ^https://[^\s]+$, so this name (no https://, has a space) can't collide with
// one. If that pattern is ever relaxed, check this still holds.
export const UNKNOWN_ISSUER_BUCKET = 'unknown issuer'

export interface AcceptedToken {
  issuer: string
  email: string
  claims: Record<string, string | number>
  // Hash identifying the token (see auditKey()).
  auditKey: string
  // Token expiry, in seconds since the epoch.
  exp: number
  keys: {stale: boolean, ageMs: number}
}

// Identifies a token without storing it: issuer + jti, or the whole token if it has no jti.
export function auditKey(issuer: string, jti: unknown, token: string) {
  const input = typeof jti === 'string' ? `jti\n${issuer}\n${jti}` : `token\n${token}`
  return crypto.createHash('sha256').update(input).digest('base64url')
}

type Level = 'info' | 'warn' | 'error'

// What requests served with stale keys are counted as.
const STALE_KEYS = 'served with stale keys'

// What happened in one bucket in the current minute: which codes have had their line, and how
// many events were only counted. Counts are kept until they are taken, even after the minute.
class MinuteCounts {
  private readonly now: () => number
  private minuteStart: number
  private readonly logged = new Set<string>()
  private readonly counts = new Map<string, number>()
  // When the first event in counts happened.
  private countsSince = 0

  constructor(now: () => number) {
    this.now = now
    this.minuteStart = now()
  }

  // Starts a new minute if the current one is over. Returns the summary to write, or null if
  // nothing was counted or the minute isn't over. A summary with 503s or stale keys is a warning.
  nextMinute(): {level: Level, counts: string} | null {
    const now = this.now()
    if (now - this.minuteStart < SUMMARY_INTERVAL_MS) {
      return null
    }
    this.minuteStart = now
    this.logged.clear()
    const warn = [...this.counts.keys()]
      .some(category => category === STALE_KEYS || category.startsWith('503 '))
    const counts = this.take()
    return counts ? {level: warn ? 'warn' : 'info', counts} : null
  }

  minuteEnd() {
    return new Date(this.minuteStart + SUMMARY_INTERVAL_MS).toISOString()
  }

  // The first refusal with a code in this minute gets a line. Any other is counted here.
  refusal(status: 401 | 403 | 503, code: string): 'first' | 'counted' {
    if (this.logged.has(code)) {
      this.count(`${status} ${code}`)
      return 'counted'
    }
    this.logged.add(code)
    return 'first'
  }

  count(category: string) {
    if (this.counts.size === 0) {
      this.countsSince = this.now()
    }
    this.counts.set(category, (this.counts.get(category) || 0) + 1)
  }

  // Returns the counts as text ('' if there are none), and starts again from zero.
  take() {
    if (this.counts.size === 0) {
      return ''
    }
    const counts = [...this.counts].map(([category, n]) => `${category} x${n}`).join(', ')
    this.counts.clear()
    return `since ${new Date(this.countsSince).toISOString()}: ${counts}`
  }
}

// Remembers accepted tokens until they expire, so that each is logged once. If there are too
// many, the oldest are forgotten, and logged again if they are used again.
class AcceptedTokens {
  // auditKey -> token expiry (ms). Oldest first.
  private readonly expiries = new Map<string, number>()

  // Returns false if the token is already remembered. Otherwise remembers it and returns true.
  add(key: string, expires: number, now: number) {
    const known = this.expiries.get(key)
    if (typeof known === 'number' && known > now) {
      return false
    }
    this.expiries.delete(key)
    this.makeRoom(now)
    this.expiries.set(key, expires)
    return true
  }

  private makeRoom(now: number) {
    if (this.expiries.size >= AUDIT_MEMORY_SIZE) {
      for (const [key, expires] of this.expiries) {
        if (expires <= now) {
          this.expiries.delete(key)
        }
      }
    }
    while (this.expiries.size >= AUDIT_MEMORY_SIZE) {
      this.expiries.delete(this.expiries.keys().next().value!)
    }
  }
}

export class TrustedIssuerLog {
  private readonly log = logger.createLogger('api:trusted-issuers')
  private readonly now: () => number
  private readonly buckets = new Map<string, MinuteCounts>()
  private readonly acceptedTokens = new AcceptedTokens()

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  // A 401 or 403. `detail` has already been made safe for the log.
  rejected(bucket: string, status: 401 | 403, code: RejectCode | ForbiddenCode, detail: string) {
    const counts = this.countsFor(bucket)
    if (counts.refusal(status, code) === 'first') {
      this.log.info('ID token rejected with %d (%s) for %s: %s. Until %s, further %s ' +
        'rejections for it are only counted', status, code, bucket, detail, counts.minuteEnd(),
      code)
    }
  }

  // A 503. `reason` has already been made safe for the log. It holds no claims: the token's
  // signature could not be checked.
  unavailable(issuer: string, code: UnavailableCode, retryAfter: number, reason: string) {
    const counts = this.countsFor(issuer)
    if (counts.refusal(503, code) === 'first') {
      this.log.warn('ID token refused with 503 (%s) for %s: %s. Retry-After: %d s. Until %s, ' +
        'further %s refusals for it are only counted', code, issuer, reason, retryAfter,
      counts.minuteEnd(), code)
    }
  }

  // A request served with stale keys during an outage. Only counted.
  staleKeys(issuer: string) {
    this.countsFor(issuer).count(STALE_KEYS)
  }

  // Logs an accepted token, unless it was already logged and is still remembered.
  // Returns whether it was logged.
  accepted(token: AcceptedToken) {
    // Writes the issuer's summary if it is due, even if this token isn't logged again.
    this.countsFor(token.issuer)
    if (!this.acceptedTokens.add(token.auditKey, token.exp * 1000, this.now())) {
      return false
    }
    const keys = token.keys.stale ? `stale(age ${formatAge(token.keys.ageMs)})` : 'fresh'
    this.log.info('ID token accepted from %s for %s keys=%s %s',
      token.issuer, safe(token.email), keys, formatClaims(token.claims))
    return true
  }

  // An issuer state change, with any counts not yet written.
  stateChange(issuer: string, level: Level, message: string) {
    const counts = this.buckets.get(issuer)?.take()
    this.log[level]('Trusted issuer %s %s%s', issuer, message,
      counts ? `. Not yet reported: ${counts}` : '')
  }

  // Any other issuer event, such as a failed fetch that isn't a state change.
  issuerEvent(issuer: string, level: Level, message: string) {
    this.log[level]('Trusted issuer %s %s', issuer, message)
  }

  // Returns a bucket's counts for the current minute, after writing the summary of the last
  // one if it is due. Called for every request, so that counts don't wait for the next refusal.
  private countsFor(bucket: string) {
    let counts = this.buckets.get(bucket)
    if (!counts) {
      counts = new MinuteCounts(this.now)
      this.buckets.set(bucket, counts)
    }
    const summary = counts.nextMinute()
    if (summary) {
      this.log[summary.level]('Trusted issuer summary for %s: %s', bucket, summary.counts)
    }
    return counts
  }
}
