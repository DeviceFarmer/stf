import {gettext} from '@/core/i18n'
import type {DeviceUsageTotal, UsageSession} from '@/core/usage-api'

// The server reads every session of the window, so its length is limited here
export const maxRangeDays = 92

const day = 24 * 60 * 60 * 1000

export interface UsageWindow {
  from: Date
  to: Date
}

export interface KnownDevice {
  serial: string
  model?: string | null
  manufacturer?: string | null
}

export interface DeviceTotal {
  serial: string
  device: string
  sessions: number
  users: number
  ms: number
  // Share of the wall-clock time of the window, 0 to 1
  share: number
}

export function lastDays(days: number, now: Date): UsageWindow {
  return {from: new Date(now.getTime() - days * day), to: now}
}

// Counted in calendar days, so a daylight saving change does not make a range too long
function isTooLong({from, to}: UsageWindow): boolean {
  const limit = new Date(from)
  limit.setDate(limit.getDate() + maxRangeDays)
  return to > limit
}

export function validateRange(range: UsageWindow, now: Date): string {
  if (isNaN(range.from.getTime()) || isNaN(range.to.getTime())) {
    return gettext('Enter both dates')
  }
  if (range.from >= range.to) {
    return gettext('The start must be before the end')
  }
  if (range.from >= now) {
    return gettext('The start must be in the past')
  }
  return isTooLong(range) ? gettext('The period can be up to {{days}} days long') : ''
}

// Time that has not passed yet is neither used nor idle
export function untilNow({from, to}: UsageWindow, now: Date): UsageWindow {
  return {from, to: to > now ? now : to}
}

export function sessionMs(session: UsageSession): number {
  return session.durationSeconds * 1000
}

export function deviceName({manufacturer, model, serial}: KnownDevice): string {
  return [manufacturer, model].filter(Boolean).join(' ') || serial
}

// Known devices without a session are listed with zeros. The usage history
// names a device as in its latest session, if that is recorded.
export function deviceTotals(
  used: DeviceUsageTotal[]
  , {from, to}: UsageWindow
  , known: KnownDevice[] = []
): DeviceTotal[] {
  const length = to.getTime() - from.getTime()
  const totals = new Map<string, DeviceTotal>()
  for (const device of known) {
    const {serial} = device
    totals.set(serial, {serial, device: deviceName(device), sessions: 0, users: 0, ms: 0, share: 0})
  }
  for (const total of used) {
    const {serial, sessions, users} = total
    const ms = total.seconds * 1000
    totals.set(serial, {
      serial
      , device: total.model ? deviceName(total) : totals.get(serial)?.device ?? serial
      , sessions
      , users
      , ms
      , share: length > 0 ? Math.min(1, ms / length) : 0
    })
  }
  return [...totals.values()]
}

// Used for a moment must not look like never used
export function formatShare(share: number): string {
  return share > 0 && share < 0.001 ? '< 0.1%' : `${(share * 100).toFixed(1)}%`
}
