import type {DeviceUsageDocument} from '../types/stf.js'

type Session = Pick<DeviceUsageDocument, 'id' | 'serial' | 'email' | 'name' | 'start' | 'end'
  | 'model' | 'manufacturer'>

export interface UsageWindow {
  from: Date
  to: Date
}

interface Total {
  sessions: number
  others: Set<string | null>
  ms: number
  // The latest session that can name the device or the user
  named?: Session
}

export type UsageSortKey = 'start' | 'end' | 'duration' | 'device' | 'serial' | 'name' | 'email'

export interface UsageView {
  search: string
  sort: UsageSortKey
  descending: boolean
}

// The fields totals() and ordering() read
export const SESSION_FIELDS: Array<keyof Session> =
  ['id', 'serial', 'email', 'name', 'start', 'end', 'model', 'manufacturer']

// Whole seconds, like everywhere in the API. An open session runs until now.
export function durationSeconds({start, end}: Pick<Session, 'start' | 'end'>, now: number): number {
  return Math.max(0, Math.round(((end ? end.getTime() : now) - start.getTime()) / 1000))
}

// The part of the session inside the window
function msInWindow(session: Session, {from, to}: UsageWindow, now: number): number {
  const start = session.start.getTime()
  const end = session.end ? session.end.getTime() : start + durationSeconds(session, now) * 1000
  return Math.max(0, Math.min(end, to.getTime()) - Math.max(start, from.getTime()))
}

function byStart(a: Session, b: Session): number {
  return a.start.getTime() - b.start.getTime() || (a.id < b.id ? -1 : Number(a.id > b.id))
}

// Null comes last
function byKey<V>([a]: [string | null, V], [b]: [string | null, V]): number {
  if (a === null || b === null) {
    return Number(a === null) - Number(b === null)
  }
  return a < b ? -1 : 1
}

// Adds the sessions up one by one, in any order, so that they need not be in memory together
export function totals(window: UsageWindow, now: number) {
  const devices = new Map<string, Total>()
  const users = new Map<string | null, Total>()
  let sessions = 0
  let ms = 0

  function count<K>(all: Map<K, Total>, key: K, other: string | null, session: Session
  , time: number, names: boolean) {
    let total = all.get(key)
    if (!total) {
      total = {sessions: 0, others: new Set(), ms: 0}
      all.set(key, total)
    }
    total.sessions++
    total.others.add(other)
    total.ms += time
    if (names && (!total.named || byStart(total.named, session) < 0)) {
      total.named = session
    }
  }

  return {
    add(session: Session) {
      const email = session.email ?? null
      const time = msInWindow(session, window, now)
      sessions++
      ms += time
      count(devices, session.serial, email, session, time, Boolean(session.model))
      count(users, email, session.serial, session, time, email !== null)
    }
  , result() {
      return {
        sessions
      , seconds: ms / 1000
      , devices: [...devices].sort(byKey).map(([serial, total]) => ({
          serial
        , ...total.named ? {model: total.named.model} : {}
        , ...total.named?.manufacturer ? {manufacturer: total.named.manufacturer} : {}
        , sessions: total.sessions
        , users: total.others.size
        , seconds: total.ms / 1000
        }))
      , users: [...users].sort(byKey).map(([email, total]) => ({
          email
        , name: total.named?.name ?? null
        , sessions: total.sessions
        , devices: total.others.size
        , seconds: total.ms / 1000
        }))
      }
    }
  }
}

function deviceName({manufacturer, model, serial}: Session): string {
  return [manufacturer, model].filter(Boolean).join(' ') || serial
}

// Sessions of deleted users can be found by the text the UI shows for them
function userName({email, name}: Session): string {
  return (email ? name : 'Deleted user') || ''
}

function sortValue(session: Session, key: UsageSortKey, now: number): string | number {
  switch (key) {
  case 'start':
    return session.start.getTime()
  case 'end':
    return session.end ? session.end.getTime() : Number.MAX_SAFE_INTEGER
  case 'duration':
    return durationSeconds(session, now)
  case 'device':
    return deviceName(session)
  case 'name':
    return userName(session)
  default:
    return session[key] ?? ''
  }
}

// Like the tables of the UI: any of the visible texts contains it, and a leading ! turns it around
function matcher(search: string): (session: Session) => boolean {
  const negated = search.startsWith('!')
  const needle = (negated ? search.slice(1) : search).toLowerCase()
  if (!needle) {
    return () => true
  }
  return (session) => [deviceName(session), session.serial, userName(session), session.email]
    .some(text => (text ?? '').toLowerCase().includes(needle)) !== negated
}

const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'})

// Texts repeat a lot, and comparing numbers is much faster than collating texts, so each distinct
// text gets its position. Texts that collate as equal share one.
function ranks(values: Set<string>): Map<string, number> {
  const sorted = [...values].sort(collator.compare)
  let rank = 0
  return new Map(sorted.map((value, index) => {
    if (index && collator.compare(sorted[index - 1]!, value) !== 0) {
      rank = index
    }
    return [value, rank]
  }))
}

// Collects what is needed to order the sessions, and gives their IDs in that order
export function ordering({search, sort, descending}: UsageView, now: number) {
  const matches = matcher(search)
  const keys: Array<{id: string, start: number, value: string | number}> = []
  const texts = new Set<string>()

  return {
    add(session: Session) {
      if (!matches(session)) {
        return
      }
      const value = sortValue(session, sort, now)
      if (typeof value === 'string') {
        texts.add(value)
      }
      keys.push({id: session.id, start: session.start.getTime(), value})
    }
  , ids(): string[] {
      const rank = ranks(texts)
      const order = (value: string | number) =>
        typeof value === 'string' ? rank.get(value)! : value
      keys.sort((a, b) => order(a.value) - order(b.value) || a.start - b.start ||
        (a.id < b.id ? -1 : 1))
      if (descending) {
        keys.reverse()
      }
      return keys.map(key => key.id)
    }
  }
}
