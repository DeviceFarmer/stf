// Decides whether cached keys may still be used while an issuer is failing. The rules are only
// here, and only calculated: nothing is fetched, stored or logged in this file.
//
// - Fresh keys (fetched less than the maximum age ago) are used, whatever the failure is.
// - Older, stale keys are used only in an outage, and only within both limits:
//   - less than STALE_KEYS_GRACE_MS since the first failed fetch, and
//   - less than STALE_KEYS_MAX_AGE_MS since the keys were fetched.
// - After an answer that STF can't use, stale keys are not used: it is usually a configuration
//   problem, not an outage.

import {formatTime} from './format.js'

const HOUR_MS = 60 * 60_000

// How long a key list is used before jose fetches it again (jose's default).
export const JWKS_CACHE_MAX_AGE_MS = 10 * 60_000
// During an outage, how long after the first failed fetch stale keys may still be used.
export const STALE_KEYS_GRACE_MS = HOUR_MS
// During an outage, the oldest keys (time since last successful fetch) that may be used.
export const STALE_KEYS_MAX_AGE_MS = 24 * HOUR_MS

export interface KeyList {
  // When it was fetched.
  fetchedAt: number
  // JWKS_CACHE_MAX_AGE_MS, except in tests.
  maxAgeMs: number
}

export interface Failing {
  // Whether the last failure was an outage, not an unusable answer.
  outage: boolean
  // When the first failure since the last successful fetch happened.
  since: number
}

export type CachedKeys =
  | {usable: true, stale: boolean, until: number}
  | {
    usable: false
  , code: 'issuer_unusable' | 'grace_expired' | 'keys_too_old'
    // For the log: which rule applies, and since when.
  , reason: string
  }

export function cachedKeys(keys: KeyList, failing: Failing, now: number): CachedKeys {
  const freshUntil = keys.fetchedAt + keys.maxAgeMs
  if (!failing.outage) {
    return now < freshUntil ?
      {usable: true, stale: false, until: freshUntil} :
      {
        usable: false
      , code: 'issuer_unusable'
      , reason: 'cached keys are not used after an unusable response'
      }
  }

  const graceEnd = failing.since + STALE_KEYS_GRACE_MS
  const maxAgeEnd = keys.fetchedAt + STALE_KEYS_MAX_AGE_MS
  const until = Math.max(freshUntil, Math.min(graceEnd, maxAgeEnd))
  if (now < until) {
    return {usable: true, stale: now >= freshUntil, until}
  }
  // The limit that ended first is the one to report.
  return graceEnd <= maxAgeEnd ?
    {
      usable: false
    , code: 'grace_expired'
    , reason: `the ${STALE_KEYS_GRACE_MS / HOUR_MS}-hour grace period after the first failure at ${
      formatTime(failing.since)} ended at ${formatTime(graceEnd)}`
    } :
    {
      usable: false
    , code: 'keys_too_old'
    , reason: `keys fetched at ${formatTime(keys.fetchedAt)} reached the ${
      STALE_KEYS_MAX_AGE_MS / HOUR_MS}-hour age limit at ${formatTime(maxAgeEnd)}`
    }
}
