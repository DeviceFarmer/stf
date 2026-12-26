// Logging for trusted-issuer ID tokens.
//
// STF's logger writes every level, so nothing here is logged once per request. Instead:
// - the first refusal (401, 403 or 503) per bucket and code in each minute is logged; the rest
//   are counted. 401 and 403 lines are info; 503 lines are warnings, like summaries with 503s;
// - counts are written as a summary at most once per bucket per minute, with the next event
//   after the minute is up, or as part of the next state-change message (there are no timers).
//   An event is any request for the issuer, accepted or refused, so that counts don't wait
//   for the next refusal once tokens are accepted again;
// - issuer state changes are logged by keys.ts through stateChange(), other issuer events
//   (such as later failed fetches, which the wait limits) through issuerEvent();
// - an accepted token is logged once (see accepted()).
//
// A bucket is a configured issuer, or UNKNOWN_ISSUER_BUCKET for everything else.

import crypto from 'node:crypto'

import logger from '../../../util/logger.js'
import type {ForbiddenCode, RejectCode, UnavailableCode} from './errors.js'

// How often a bucket's counts may be written as a summary.
export const SUMMARY_INTERVAL_MS = 60_000
// How often an issuer's failure may be logged as a state change.
export const STATE_CHANGE_INTERVAL_MS = 5 * 60_000
// How many accepted tokens are remembered, so each is logged only once.
export const AUDIT_MEMORY_SIZE = 10_000
// Longest value (in characters, quotes included) written to the log.
export const MAX_LOGGED_LENGTH = 200

// The bucket for tokens whose iss isn't configured, or that can't be decoded. Bucket names are
// otherwise only configured issuers (never a token's iss), and the config schema requires
// those to match ^https://[^\s]+$, so this name (no https://, has a space) can't collide with
// one. If that pattern is ever relaxed, check this still holds.
export const UNKNOWN_ISSUER_BUCKET = 'unknown issuer'

// Characters that safe() escapes, by Unicode general category (\p{...} needs the u flag):
// - Cc, control characters: U+0000-001F (newline, carriage return, ESC, which starts
//   terminal escape sequences), U+007F and U+0080-009F (including U+0085, next line);
// - Cf, invisible format characters, such as U+202E (right-to-left override, which makes
//   text display in reverse), U+200B (zero-width space) and the U+E0000 tag characters;
// - Zl and Zp, U+2028 and U+2029 (line and paragraph separators), which some viewers show as
//   line breaks.
// A value containing these could otherwise forge extra log lines or hide what it says.
// JSON.stringify already escapes U+0000-001F, but not the rest. The u flag also makes
// characters above U+FFFF (such as the tag characters) match as one character, not as two
// halves of a surrogate pair; g replaces every match, not only the first.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

// Quotes a value from a token, an issuer response or a header for the log: control, format
// and line or paragraph separator characters are escaped, and the result is shortened.
export function safe(value: unknown): string {
  const quoted = JSON.stringify(String(value)).replace(UNSAFE, c => {
    const code = c.codePointAt(0)!.toString(16)
    return code.length > 4 ? `\\u{${code}}` : '\\u' + code.padStart(4, '0')
  })
  const chars = Array.from(quoted)
  return chars.length > MAX_LOGGED_LENGTH ?
    chars.slice(0, MAX_LOGGED_LENGTH - 2).join('') + '…"' :
    quoted
}

// "45s", "23m", "5h12m". Each unit is rounded down (toward 0), not to the nearest, so a shown
// age is never more than the real one. Ages are printed next to the time limits (the 1-hour
// grace period, the 24-hour key age): rounding to the nearest would show keys that are 59m40s
// old as "1h0m", as if they had been used past the limit. Messages that need the exact time
// also give it as a timestamp.
export function formatAge(ms: number) {
  const s = Math.floor(ms / 1000)
  if (s < 60) {
    return `${s}s`
  }
  if (s < 3600) {
    return `${Math.floor(s / 60)}m`
  }
  return `${Math.floor(s / 3600)}h${Math.floor(s % 3600 / 60)}m`
}

// Formats identifying claims (already chosen by the verifier) as name="value" pairs.
export function formatClaims(claims: Record<string, string | number>) {
  return Object.entries(claims)
    .map(([name, value]) => `${name}=${typeof value === 'number' ? value : safe(value)}`)
    .join(' ')
}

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

interface Bucket {
  windowStart: number
  // Codes already logged individually in this window.
  logged: Set<string>
  // Events not logged individually since the last summary, by category.
  counts: Map<string, number>
  countsSince: number
}

type Level = 'info' | 'warn' | 'error'

export class TrustedIssuerLog {
  private readonly log = logger.createLogger('api:trusted-issuers')
  private readonly now: () => number
  private readonly buckets = new Map<string, Bucket>()
  // auditKey -> token expiry (ms). Oldest first.
  private readonly seen = new Map<string, number>()

  constructor(now: () => number = Date.now) {
    this.now = now
  }

  // A 401 or 403. `detail` has already been made safe for the log.
  rejected(bucket: string, status: 401 | 403, code: RejectCode | ForbiddenCode, detail: string) {
    const b = this.bucket(bucket)
    if (this.countIfLogged(b, status, code)) {
      return
    }
    this.log.info('ID token rejected with %d (%s) for %s: %s. Until %s, further %s ' +
      'rejections for it are only counted', status, code, bucket, detail, this.windowEnd(b), code)
  }

  // A 503. `reason` has already been made safe for the log. It holds no claims: the token's
  // signature could not be checked.
  unavailable(issuer: string, code: UnavailableCode, retryAfter: number, reason: string) {
    const b = this.bucket(issuer)
    if (this.countIfLogged(b, 503, code)) {
      return
    }
    this.log.warn('ID token refused with 503 (%s) for %s: %s. Retry-After: %d s. Until %s, ' +
      'further %s refusals for it are only counted', code, issuer, reason, retryAfter,
    this.windowEnd(b), code)
  }

  // A request served with stale keys during an outage.
  staleKeys(issuer: string) {
    this.count(this.bucket(issuer), 'served with stale keys')
  }

  // Logs an issuer state change, with any counts not yet written.
  stateChange(issuer: string, level: Level, message: string) {
    const counts = this.takeCounts(issuer)
    this.log[level]('Trusted issuer %s %s%s', issuer, message,
      counts ? `. Not yet reported: ${counts}` : '')
  }

  // Any other issuer event, such as a failed fetch that isn't a state change.
  issuerEvent(issuer: string, level: Level, message: string) {
    this.log[level]('Trusted issuer %s %s', issuer, message)
  }

  // Logs an accepted token, unless it was already logged and is still remembered.
  // Returns whether it was logged. Called for every accepted request, so it first writes the
  // issuer's summary if the minute is over, even when the token itself isn't logged again.
  accepted(token: AcceptedToken) {
    this.bucket(token.issuer)
    const now = this.now()
    const expires = this.seen.get(token.auditKey)
    if (typeof expires === 'number' && expires > now) {
      return false
    }
    this.remember(token.auditKey, token.exp * 1000, now)
    const keys = token.keys.stale ? `stale(age ${formatAge(token.keys.ageMs)})` : 'fresh'
    this.log.info('ID token accepted from %s for %s keys=%s %s',
      token.issuer, safe(token.email), keys, formatClaims(token.claims))
    return true
  }

  private remember(key: string, expires: number, now: number) {
    this.seen.delete(key)
    if (this.seen.size >= AUDIT_MEMORY_SIZE) {
      for (const [oldKey, oldExpires] of this.seen) {
        if (oldExpires <= now) {
          this.seen.delete(oldKey)
        }
      }
    }
    while (this.seen.size >= AUDIT_MEMORY_SIZE) {
      this.seen.delete(this.seen.keys().next().value!)
    }
    this.seen.set(key, expires)
  }

  // Returns the bucket, first writing its summary and starting a new window if the current
  // window is over.
  private bucket(name: string): Bucket {
    const now = this.now()
    let b = this.buckets.get(name)
    if (!b) {
      b = {windowStart: now, logged: new Set(), counts: new Map(), countsSince: now}
      this.buckets.set(name, b)
    }
    else if (now - b.windowStart >= SUMMARY_INTERVAL_MS) {
      const counts = this.format(b)
      if (counts) {
        const level = counts.includes('503') || counts.includes('stale') ? 'warn' : 'info'
        this.log[level]('Trusted issuer summary for %s: %s', name, counts)
      }
      b.windowStart = now
      b.logged.clear()
    }
    return b
  }

  // If the code was already logged in this window, counts the event and returns true.
  // Otherwise marks the code as logged and returns false, so the caller logs it.
  private countIfLogged(b: Bucket, status: 401 | 403 | 503, code: string) {
    if (b.logged.has(code)) {
      this.count(b, `${status} ${code}`)
      return true
    }
    b.logged.add(code)
    return false
  }

  private windowEnd(b: Bucket) {
    return new Date(b.windowStart + SUMMARY_INTERVAL_MS).toISOString()
  }

  private count(b: Bucket, category: string) {
    if (b.counts.size === 0) {
      b.countsSince = this.now()
    }
    b.counts.set(category, (b.counts.get(category) || 0) + 1)
  }

  private takeCounts(name: string) {
    const b = this.buckets.get(name)
    return b ? this.format(b) : ''
  }

  // Formats and clears a bucket's counts.
  private format(b: Bucket) {
    if (b.counts.size === 0) {
      return ''
    }
    const counts = [...b.counts].map(([category, n]) => `${category} x${n}`).join(', ')
    b.counts.clear()
    return `since ${new Date(b.countsSince).toISOString()}: ${counts}`
  }
}
