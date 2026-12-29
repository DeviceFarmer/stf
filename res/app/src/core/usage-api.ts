import {api} from './api'

export interface UsageSession {
  id: string
  serial: string
  // Null for a user who has since been deleted
  email: string | null
  name: string | null
  start: string
  // Missing while the session is still running
  end?: string
  // Length of the whole session, not clipped to the requested window; up to now while it runs
  durationSeconds: number
  open: boolean
  model?: string
  manufacturer?: string
}

export interface UsageQuery {
  // Every user's sessions, for administrators only
  everyone: boolean
  from: Date
  to: Date
}

// Null does not filter
export interface UsageFilters {
  email: string | null
  serial: string | null
}

export interface DeviceUsageTotal {
  serial: string
  model?: string
  manufacturer?: string
  sessions: number
  users: number
  // Only the part of the sessions inside the requested window, like all totals
  seconds: number
}

export interface UserUsageTotal {
  // Null for all deleted users together
  email: string | null
  name: string | null
  sessions: number
  devices: number
  seconds: number
}

export interface UsageTotals {
  sessions: number
  seconds: number
  devices: DeviceUsageTotal[]
  users: UserUsageTotal[]
}

export type UsageSortKey = 'start' | 'end' | 'duration' | 'device' | 'serial' | 'name' | 'email'

export interface UsagePage {
  search: string
  sort: UsageSortKey
  descending: boolean
  offset: number
  limit: number
}

function usageUrl(
  {everyone, from, to}: UsageQuery
  , {email, serial}: UsageFilters
  , extra: Record<string, string> = {}
  , path = ''
): string {
  const params = new URLSearchParams({
    from: from.toISOString()
    , to: to.toISOString()
    , ...(everyone && email ? {email} : {})
    , ...(serial ? {serial} : {})
    , ...extra
  })
  return `/api/v1/${everyone ? 'usage' : 'user/usage'}${path}?${params}`
}

export const usageApi = {
  getTotals: async(query: UsageQuery, filters: UsageFilters) =>
    (await api.get<{totals: UsageTotals}>(usageUrl(query, filters, {}, '/totals'))).totals
  // The total counts all sessions that match, not only those of the page
  , getSessions: (query: UsageQuery, filters: UsageFilters, page: UsagePage) =>
    api.get<{sessions: UsageSession[], total: number}>(usageUrl(query, filters, {
      sort: page.sort
      , order: page.descending ? 'desc' : 'asc'
      , offset: String(page.offset)
      , limit: String(page.limit)
      , ...(page.search ? {search: page.search} : {})
    }))
  , csvUrl: (query: UsageQuery, filters: UsageFilters) => usageUrl(query, filters, {format: 'csv'})
}
