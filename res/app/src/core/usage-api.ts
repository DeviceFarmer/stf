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

function usageUrl({everyone, from, to}: UsageQuery, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({from: from.toISOString(), to: to.toISOString(), ...extra})
  return `/api/v1/${everyone ? 'usage' : 'user/usage'}?${params}`
}

export const usageApi = {
  getSessions: (query: UsageQuery) => api.get<{sessions: UsageSession[]}>(usageUrl(query))
  , csvUrl: (query: UsageQuery, {email, serial}: UsageFilters) => usageUrl(query, {
    format: 'csv'
    , ...(query.everyone && email ? {email} : {})
    , ...(serial ? {serial} : {})
  })
}
