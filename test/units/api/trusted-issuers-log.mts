import assert from 'node:assert/strict'

import sinon from 'sinon'

import logger from '../../../lib/util/logger.js'
import {formatAge, MAX_LOGGED_LENGTH, safe} from '../../../lib/units/api/trusted-issuers/format.js'
import {STATE_CHANGE_INTERVAL_MS} from '../../../lib/units/api/trusted-issuers/issuer-health.js'
import {
  AUDIT_MEMORY_SIZE
, auditKey
, SUMMARY_INTERVAL_MS
, TrustedIssuerLog
} from '../../../lib/units/api/trusted-issuers/log.js'
import type {AcceptedToken} from '../../../lib/units/api/trusted-issuers/log.js'

// Runs fn without STF's logger writing to the console.
function quietly(fn: () => void) {
  const stub = sinon.stub(console, 'error')
  try {
    fn()
  }
  finally {
    stub.restore()
  }
}

describe('api/trusted-issuers/log', () => {
  describe('defaults', () => {
    it('uses the agreed production values', () => {
      assert.equal(SUMMARY_INTERVAL_MS, 60_000)
      assert.equal(STATE_CHANGE_INTERVAL_MS, 5 * 60_000)
      assert.equal(AUDIT_MEMORY_SIZE, 10_000)
      assert.equal(MAX_LOGGED_LENGTH, 200)
    })
  })

  describe('safe', () => {
    it('quotes plain values', () => {
      assert.equal(safe('mycompany/app'), '"mycompany/app"')
      assert.equal(safe('say "hi" \\o/'), '"say \\"hi\\" \\\\o/"')
      assert.equal(safe(42), '"42"')
    })

    it('escapes control, format and line or paragraph separator characters', () => {
      const cases: [string, string][] = [
        ['\u0000', '\\u0000']
      , ['\n\r\t', '\\n\\r\\t']
      , ['\u001B', '\\u001b']
      , ['\u007F', '\\u007f']
      , ['\u0085', '\\u0085']
      , ['\u009F', '\\u009f']
      , ['\u00AD', '\\u00ad']
      , ['\u200B', '\\u200b']
      , ['\u202E', '\\u202e']
      , ['\u2066', '\\u2066']
      , ['\u2028', '\\u2028']
      , ['\u2029', '\\u2029']
      , ['\uFEFF', '\\ufeff']
      , ['\u{E0001}', '\\u{e0001}']
      ]
      for (const [input, escaped] of cases) {
        assert.equal(safe(`a${input}b`), `"a${escaped}b"`, JSON.stringify(input))
      }
    })

    it('leaves other non-ASCII characters alone', () => {
      assert.equal(safe('café \u212A 日本 😀'), '"café \u212A 日本 😀"')
    })

    it('shortens long values to the maximum, without splitting a character', () => {
      const long = safe('😀'.repeat(500))
      assert.equal(Array.from(long).length, MAX_LOGGED_LENGTH)
      assert.ok(long.endsWith('😀…"'))
      assert.equal(Array.from(safe('x'.repeat(198))).length, MAX_LOGGED_LENGTH)
      assert.ok(!safe('x'.repeat(198)).includes('…'))
    })
  })

  describe('formatAge', () => {
    it('uses seconds, minutes, or hours and minutes', () => {
      assert.equal(formatAge(45_999), '45s')
      assert.equal(formatAge(60_000), '1m')
      assert.equal(formatAge(23 * 60_000 + 59_000), '23m')
      assert.equal(formatAge(5 * 3_600_000 + 12 * 60_000), '5h12m')
    })

    // Rounding to the nearest would give "1s", "1m", "1h0m", "1h0m" and "24h0m".
    it('rounds each unit down, so an age is never shown above a limit it is under', () => {
      assert.equal(formatAge(900), '0s')
      assert.equal(formatAge(59_999), '59s')
      assert.equal(formatAge(59 * 60_000 + 40_000), '59m')
      assert.equal(formatAge(3_599_999), '59m')
      assert.equal(formatAge(23 * 3_600_000 + 59 * 60_000 + 59_999), '23h59m')
    })

    it('drops the seconds from ages of an hour or more', () => {
      assert.equal(formatAge(3_600_000), '1h0m')
      assert.equal(formatAge(3_601_000), '1h0m')
      assert.equal(formatAge(3_659_999), '1h0m')
      assert.equal(formatAge(3_660_000), '1h1m')
    })
  })

  describe('auditKey', () => {
    it('hashes issuer and jti, or the token when there is no jti', () => {
      assert.equal(auditKey('https://a.test', 'x', 't1'), auditKey('https://a.test', 'x', 't2'))
      assert.notEqual(auditKey('https://a.test', 'x', 't'), auditKey('https://b.test', 'x', 't'))
      assert.notEqual(auditKey('https://a.test', null, 't1'), auditKey('https://a.test', null, 't2'))
      assert.ok(!auditKey('https://a.test', null, 'secret-token').includes('secret'))
    })
  })

  describe('audit memory', () => {
    function token(n: number, exp: number): AcceptedToken {
      return {
        issuer: 'https://a.test'
      , email: 'a@example.com'
      , claims: {}
      , auditKey: `key-${n}`
      , exp
      , keys: {stale: false, ageMs: 0}
      }
    }

    it('keeps at most the size limit, forgetting the oldest first', () => {
      const log = new TrustedIssuerLog(() => 0)
      quietly(() => {
        for (let n = 0; n < AUDIT_MEMORY_SIZE; n++) {
          assert.equal(log.accepted(token(n, 3600)), true)
        }
        assert.equal(log.accepted(token(0, 3600)), false)
        // One more pushes out the oldest (entry 0), which is logged again when seen again.
        assert.equal(log.accepted(token(AUDIT_MEMORY_SIZE, 3600)), true)
        assert.equal(log.accepted(token(AUDIT_MEMORY_SIZE - 1, 3600)), false)
        assert.equal(log.accepted(token(0, 3600)), true)
        // That pushed out entry 1.
        assert.equal(log.accepted(token(1, 3600)), true)
        assert.equal(log.accepted(token(2, 3600)), true)
      })
    })

    it('drops expired entries first when full', () => {
      let now = 0
      const log = new TrustedIssuerLog(() => now)
      quietly(() => {
        assert.equal(log.accepted(token(0, 3600)), true)
        for (let n = 1; n < AUDIT_MEMORY_SIZE; n++) {
          log.accepted(token(n, n === 1 ? 10 : 3600))
        }
        now = 11_000
        log.accepted(token(AUDIT_MEMORY_SIZE, 3600))
        // Entry 1 had expired and made room, so the oldest (entry 0) is still remembered.
        assert.equal(log.accepted(token(0, 3600)), false)
      })
    })
  })

  describe('levels', () => {
    it('writes state changes at the level given, through STF\'s logger', () => {
      const seen: {priority: number, message: string}[] = []
      const collect = (entry: {priority: number, message: string}) => seen.push(entry)
      logger.on('entry', collect)
      try {
        quietly(() => {
          const log = new TrustedIssuerLog(() => 0)
          log.stateChange('https://a.test', 'error', 'became unusable: x')
          log.stateChange('https://a.test', 'info', 'recovered: y')
        })
      }
      finally {
        logger.off('entry', collect)
      }
      assert.deepEqual(seen.map(entry => entry.priority), [logger.Level.ERROR, logger.Level.INFO])
      assert.equal(seen[0]!.message, 'Trusted issuer https://a.test became unusable: x')
    })

    it('writes the first 503 per code in a minute as a warning, and counts the rest', () => {
      const seen: {priority: number, message: string}[] = []
      const collect = (entry: {priority: number, message: string}) => seen.push(entry)
      let now = 0
      logger.on('entry', collect)
      try {
        quietly(() => {
          const log = new TrustedIssuerLog(() => now)
          log.unavailable('https://a.test', 'issuer_unreachable', 30, 'reason one')
          log.unavailable('https://a.test', 'issuer_unreachable', 20, 'reason two')
          log.unavailable('https://a.test', 'keys_too_old', 20, 'reason three')
          log.rejected('https://a.test', 401, 'expired', 'detail')
          now = SUMMARY_INTERVAL_MS
          log.unavailable('https://a.test', 'issuer_unreachable', 5, 'reason four')
        })
      }
      finally {
        logger.off('entry', collect)
      }
      const {INFO, WARNING} = logger.Level
      assert.deepEqual(seen.map(entry => entry.priority),
        [WARNING, WARNING, INFO, WARNING, WARNING])
      assert.equal(seen[0]!.message, 'ID token refused with 503 (issuer_unreachable) for ' +
        'https://a.test: reason one. Retry-After: 30 s. Until 1970-01-01T00:01:00.000Z, further ' +
        'issuer_unreachable refusals for it are only counted')
      assert.match(seen[1]!.message, /^ID token refused with 503 \(keys_too_old\) .*reason three/)
      assert.equal(seen[3]!.message, 'Trusted issuer summary for https://a.test: since ' +
        '1970-01-01T00:00:00.000Z: 503 issuer_unreachable x1')
      assert.match(seen[4]!.message, /reason four\. Retry-After: 5 s\. Until 1970-01-01T00:02:00/)
    })
  })

  describe('summaries', () => {
    function token(issuer: string, key: string): AcceptedToken {
      return {
        issuer
      , email: 'a@example.com'
      , claims: {}
      , auditKey: key
      , exp: 3600
      , keys: {stale: false, ageMs: 0}
      }
    }

    // The start time in this summary ends in .503Z, which must not be taken for a 503.
    it('writes a summary without 503s or stale keys as info, whatever its start time', () => {
      const seen: {priority: number, message: string}[] = []
      const collect = (entry: {priority: number, message: string}) => seen.push(entry)
      let now = 503
      logger.on('entry', collect)
      try {
        quietly(() => {
          const log = new TrustedIssuerLog(() => now)
          log.rejected('https://a.test', 401, 'expired', 'detail')
          log.rejected('https://a.test', 401, 'expired', 'detail')
          now += SUMMARY_INTERVAL_MS
          log.accepted(token('https://a.test', 'a-1'))
        })
      }
      finally {
        logger.off('entry', collect)
      }
      assert.equal(seen[1]!.message, 'Trusted issuer summary for https://a.test: since ' +
        '1970-01-01T00:00:00.503Z: 401 expired x1')
      assert.equal(seen[1]!.priority, logger.Level.INFO)
    })

    it('writes a summary with only stale keys as a warning', () => {
      const seen: {priority: number, message: string}[] = []
      const collect = (entry: {priority: number, message: string}) => seen.push(entry)
      let now = 0
      logger.on('entry', collect)
      try {
        quietly(() => {
          const log = new TrustedIssuerLog(() => now)
          log.staleKeys('https://a.test')
          now = SUMMARY_INTERVAL_MS
          log.staleKeys('https://a.test')
        })
      }
      finally {
        logger.off('entry', collect)
      }
      assert.deepEqual(seen.map(entry => [entry.priority, entry.message]), [[logger.Level.WARNING
      , 'Trusted issuer summary for https://a.test: since 1970-01-01T00:00:00.000Z: served with ' +
        'stale keys x1']])
    })

    it('writes the summary before the line of an accepted token after the minute', () => {
      const seen: string[] = []
      const collect = (entry: {message: string}) => seen.push(entry.message)
      let now = 0
      logger.on('entry', collect)
      try {
        quietly(() => {
          const log = new TrustedIssuerLog(() => now)
          log.rejected('https://a.test', 401, 'not_in_table', 'detail')
          log.rejected('https://a.test', 401, 'not_in_table', 'detail')
          log.rejected('https://a.test', 401, 'not_in_table', 'detail')
          // Another issuer's accepted token doesn't write this issuer's summary.
          now = SUMMARY_INTERVAL_MS
          log.accepted(token('https://b.test', 'b-1'))
          log.accepted(token('https://a.test', 'a-1'))
        })
      }
      finally {
        logger.off('entry', collect)
      }
      assert.equal(seen.length, 4)
      assert.match(seen[0]!, /^ID token rejected with 401 \(not_in_table\) for https:\/\/a\.test/)
      assert.match(seen[1]!, /^ID token accepted from https:\/\/b\.test /)
      assert.equal(seen[2]!, 'Trusted issuer summary for https://a.test: since ' +
        '1970-01-01T00:00:00.000Z: 401 not_in_table x2')
      assert.match(seen[3]!, /^ID token accepted from https:\/\/a\.test /)
    })
  })
})
