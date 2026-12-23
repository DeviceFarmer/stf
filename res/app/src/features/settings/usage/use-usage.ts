import {useEffect, useState} from 'react'
import {devicesApi} from '@/core/devices-api'
import {usageApi, type UsageQuery, type UsageSession} from '@/core/usage-api'
import type {KnownDevice} from './usage-stats'

export interface UsageResult {
  query: UsageQuery
  sessions: UsageSession[]
  // Null when the list could not be loaded
  devices: KnownDevice[] | null
  error?: unknown
}

// The usage history only knows devices that were used. The origin target also has the devices
// that are booked into another group right now.
async function loadDevices(): Promise<KnownDevice[] | null> {
  try {
    const {devices} = await devicesApi.getDevices('origin', 'serial,model,manufacturer')
    return devices
  }
  catch {
    return null
  }
}

async function loadUsage(query: UsageQuery): Promise<UsageResult> {
  try {
    const [{sessions}, devices] = await Promise.all([
      usageApi.getSessions(query)
      , query.everyone ? loadDevices() : []
    ])
    return {query, sessions, devices}
  }
  catch (error) {
    return {query, sessions: [], devices: [], error}
  }
}

// Null while the answer to this query is on its way
export function useUsage(query: UsageQuery): UsageResult | null {
  const [result, setResult] = useState<UsageResult | null>(null)

  useEffect(() => {
    let cancelled = false
    loadUsage(query).then((loaded) => {
      if (!cancelled) {
        setResult(loaded)
      }
    })
    return () => {
      cancelled = true
    }
  }, [query])

  return result?.query === query ? result : null
}
