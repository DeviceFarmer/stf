import {gettext} from '@/core/i18n'
import type {UsageFilters, UsageSession} from '@/core/usage-api'

// The server returns the whole window at once, so its length is limited here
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

export interface UserTotal {
  // Null for all deleted users together
  email: string | null
  name: string | null
  sessions: number
  devices: number
  ms: number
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

// The part of the session inside the window. A running session is counted by the server's clock.
export function msInWindow(session: UsageSession, {from, to}: UsageWindow): number {
  const start = Date.parse(session.start)
  const end = session.end ? Date.parse(session.end) : start + sessionMs(session)
  return Math.max(0, Math.min(end, to.getTime()) - Math.max(start, from.getTime()))
}

export function deviceName({manufacturer, model, serial}: KnownDevice): string {
  return [manufacturer, model].filter(Boolean).join(' ') || serial
}

export function filterSessions(sessions: UsageSession[], {email, serial}: UsageFilters): UsageSession[] {
  return sessions.filter((session) =>
    (!email || session.email === email) && (!serial || session.serial === serial))
}

// Known devices without a session are listed with zeros. Sessions are ordered by start, so the
// latest one that knows the model names the device.
export function deviceTotals(
  sessions: UsageSession[]
  , window: UsageWindow
  , known: KnownDevice[] = []
): DeviceTotal[] {
  const length = window.to.getTime() - window.from.getTime()
  const totals = new Map<string, {device: string, sessions: number, users: Set<string | null>, ms: number}>()
  for (const device of known) {
    totals.set(device.serial, {device: deviceName(device), sessions: 0, users: new Set(), ms: 0})
  }
  for (const session of sessions) {
    let total = totals.get(session.serial)
    if (!total) {
      total = {device: session.serial, sessions: 0, users: new Set(), ms: 0}
      totals.set(session.serial, total)
    }
    if (session.model) {
      total.device = deviceName(session)
    }
    total.sessions++
    total.users.add(session.email)
    total.ms += msInWindow(session, window)
  }
  return [...totals].map(([serial, total]) => ({
    ...total
    , serial
    , users: total.users.size
    , share: length > 0 ? Math.min(1, total.ms / length) : 0
  }))
}

export function userTotals(sessions: UsageSession[], window: UsageWindow): UserTotal[] {
  const totals = new Map<string | null, {name: string | null, sessions: number, devices: Set<string>, ms: number}>()
  for (const session of sessions) {
    let total = totals.get(session.email)
    if (!total) {
      total = {name: null, sessions: 0, devices: new Set(), ms: 0}
      totals.set(session.email, total)
    }
    total.name = session.email && session.name
    total.sessions++
    total.devices.add(session.serial)
    total.ms += msInWindow(session, window)
  }
  return [...totals].map(([email, total]) => ({...total, email, devices: total.devices.size}))
}

// Used for a moment must not look like never used
export function formatShare(share: number): string {
  return share > 0 && share < 0.001 ? '< 0.1%' : `${(share * 100).toFixed(1)}%`
}
