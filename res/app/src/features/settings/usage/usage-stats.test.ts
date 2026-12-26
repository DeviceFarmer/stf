import {describe, expect, it} from 'vitest'
import type {DeviceUsageTotal} from '@/core/usage-api'
import {
  deviceTotals
  , formatShare
  , lastDays
  , untilNow
  , validateRange
} from './usage-stats'

const hour = 60 * 60 * 1000
const window = {from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z')}

function used(serial: string, seconds: number, extra: Partial<DeviceUsageTotal> = {}): DeviceUsageTotal {
  return {serial, sessions: 1, users: 1, seconds, ...extra}
}

describe('deviceTotals', () => {
  it('adds the name and the share of the period', () => {
    expect(deviceTotals([
      used('phone-1', 6 * 3600, {manufacturer: 'Acme', model: 'One', sessions: 2, users: 2})
      , used('phone-2', 3600, {model: 'Two'})
    ], window)).toEqual([
      {serial: 'phone-1', device: 'Acme One', sessions: 2, users: 2, ms: 6 * hour, share: 0.25}
      , {serial: 'phone-2', device: 'Two', sessions: 1, users: 1, ms: hour, share: 1 / 24}
    ])
  })

  it('lists known devices that nobody used, and used ones that are no longer known', () => {
    const totals = deviceTotals(
      [used('removed', 3600), used('no-model', 0), used('renamed', 0, {model: 'New'})]
      , window
      , [
        {serial: 'idle', manufacturer: 'Acme', model: 'Idle'}
        , {serial: 'new', manufacturer: null, model: null}
        , {serial: 'no-model', model: 'Known'}
        , {serial: 'renamed', model: 'Old'}
      ]
    )
    expect(totals.map(({serial, device, sessions, share}) => [serial, device, sessions, share])).toEqual([
      ['idle', 'Acme Idle', 0, 0]
      , ['new', 'new', 0, 0]
      , ['no-model', 'Known', 1, 0]
      , ['renamed', 'New', 1, 0]
      , ['removed', 'removed', 1, 1 / 24]
    ])
  })

  it('never exceeds the whole period', () => {
    expect(deviceTotals([used('phone-1', 48 * 3600)], window)[0]!.share).toBe(1)
  })
})

describe('ranges', () => {
  const now = new Date('2026-12-10T00:00:00Z')

  function reason(from: string, to: string): string {
    return validateRange({from: new Date(from), to: new Date(to)}, now)
  }

  it('accepts past ranges up to the limit', () => {
    expect(reason('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')).toBe('')
    expect(reason('2026-07-01T00:00:00Z', '2026-10-01T00:00:00Z')).toBe('')
    expect(reason('2026-07-01T00:00:00Z', '2026-10-02T02:00:00Z')).toMatch(/up to/)
  })

  it('refuses missing, reversed and future ranges', () => {
    expect(reason('', '2026-12-02T00:00:00Z')).toBe('Enter both dates')
    expect(reason('2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z')).toBe('The start must be before the end')
    expect(reason('2026-12-11T00:00:00Z', '2026-12-12T00:00:00Z')).toBe('The start must be in the past')
  })

  it('stops a range at the present', () => {
    const from = new Date('2026-12-09T00:00:00Z')
    expect(untilNow({from, to: new Date('2026-12-20T00:00:00Z')}, now)).toEqual({from, to: now})
    expect(untilNow({from, to: from}, now)).toEqual({from, to: from})
    expect(lastDays(1, now)).toEqual({from, to: now})
  })
})

it('shows a barely used device apart from an unused one', () => {
  expect([0, 0.00001, 0.1234, 1].map(formatShare)).toEqual(['0.0%', '< 0.1%', '12.3%', '100.0%'])
})
