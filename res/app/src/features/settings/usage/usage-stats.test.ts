import {describe, expect, it} from 'vitest'
import type {UsageSession} from '@/core/usage-api'
import {
  deviceTotals
  , filterSessions
  , formatShare
  , lastDays
  , msInWindow
  , untilNow
  , userTotals
  , validateRange
} from './usage-stats'

const hour = 60 * 60 * 1000
const window = {from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z')}

let nextId = 0

function session(start: string, end: string | null, extra: Partial<UsageSession> = {}): UsageSession {
  return {
    id: String(nextId++)
    , serial: 'phone-1'
    , email: 'alice@example.com'
    , name: 'Alice'
    , start
    , ...(end ? {end, durationSeconds: (Date.parse(end) - Date.parse(start)) / 1000} : {durationSeconds: 0})
    , open: !end
    , ...extra
  }
}

describe('msInWindow', () => {
  it('counts only the part inside the window', () => {
    expect(msInWindow(session('2026-12-01T10:00:00Z', '2026-12-01T12:00:00Z'), window)).toBe(2 * hour)
    expect(msInWindow(session('2026-11-30T20:00:00Z', '2026-12-01T01:00:00Z'), window)).toBe(hour)
    expect(msInWindow(session('2026-12-01T23:00:00Z', '2026-12-05T00:00:00Z'), window)).toBe(hour)
    expect(msInWindow(session('2026-11-01T00:00:00Z', '2026-12-31T00:00:00Z'), window)).toBe(24 * hour)
    expect(msInWindow(session('2026-12-03T00:00:00Z', '2026-12-04T00:00:00Z'), window)).toBe(0)
  })

  it('ends a running session where the server counted it', () => {
    const running = {durationSeconds: 3 * 60 * 60}
    expect(msInWindow(session('2026-12-01T10:00:00Z', null, running), window)).toBe(3 * hour)
    expect(msInWindow(session('2026-12-01T22:00:00Z', null, running), window)).toBe(2 * hour)
  })
})

describe('deviceTotals', () => {
  it('sums sessions, users and time per device', () => {
    const totals = deviceTotals([
      session('2026-11-30T20:00:00Z', '2026-12-01T03:00:00Z', {manufacturer: 'Acme', model: 'One'})
      , session('2026-12-01T10:00:00Z', '2026-12-01T13:00:00Z', {email: 'bob@example.com'})
      , session('2026-12-01T14:00:00Z', '2026-12-01T15:00:00Z', {serial: 'phone-2', model: 'Two'})
    ], window)
    expect(totals).toEqual([
      {serial: 'phone-1', device: 'Acme One', sessions: 2, users: 2, ms: 6 * hour, share: 0.25}
      , {serial: 'phone-2', device: 'Two', sessions: 1, users: 1, ms: hour, share: 1 / 24}
    ])
  })

  it('lists known devices that nobody used, and used ones that are no longer known', () => {
    const totals = deviceTotals(
      [session('2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z', {serial: 'removed'})]
      , window
      , [{serial: 'idle', manufacturer: 'Acme', model: 'Idle'}, {serial: 'new', manufacturer: null, model: null}]
    )
    expect(totals.map(({serial, device, sessions, share}) => [serial, device, sessions, share])).toEqual([
      ['idle', 'Acme Idle', 0, 0]
      , ['new', 'new', 0, 0]
      , ['removed', 'removed', 1, 1 / 24]
    ])
  })

  it('never exceeds the whole period', () => {
    const all = ['2026-11-01T00:00:00Z', '2026-12-31T00:00:00Z'] as const
    expect(deviceTotals([session(...all), session(...all)], window)[0]!.share).toBe(1)
  })
})

describe('userTotals', () => {
  it('sums per user and puts deleted users together', () => {
    const deleted = {email: null, name: null}
    expect(userTotals([
      session('2026-12-01T01:00:00Z', '2026-12-01T02:00:00Z', {name: 'Old name'})
      , session('2026-12-01T03:00:00Z', '2026-12-01T04:00:00Z', {serial: 'phone-2'})
      , session('2026-12-01T05:00:00Z', '2026-12-01T06:00:00Z', deleted)
      , session('2026-12-01T07:00:00Z', '2026-12-01T09:00:00Z', deleted)
    ], window)).toEqual([
      {email: 'alice@example.com', name: 'Alice', sessions: 2, devices: 2, ms: 2 * hour}
      , {email: null, name: null, sessions: 2, devices: 1, ms: 3 * hour}
    ])
  })
})

describe('filterSessions', () => {
  it('applies both filters', () => {
    const sessions = [
      session('2026-12-01T01:00:00Z', null)
      , session('2026-12-01T01:00:00Z', null, {serial: 'phone-2'})
      , session('2026-12-01T01:00:00Z', null, {email: null})
    ]
    expect(filterSessions(sessions, {email: null, serial: null})).toHaveLength(3)
    expect(filterSessions(sessions, {email: 'alice@example.com', serial: null})).toHaveLength(2)
    expect(filterSessions(sessions, {email: 'alice@example.com', serial: 'phone-2'})).toEqual([sessions[1]])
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
