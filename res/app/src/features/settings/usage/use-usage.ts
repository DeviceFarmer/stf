import {useEffect, useState} from 'react'
import {devicesApi} from '@/core/devices-api'
import {usageApi, type UsageFilters, type UsageQuery, type UsageTotals} from '@/core/usage-api'
import type {KnownDevice} from './usage-stats'

export const noFilters: UsageFilters = {email: null, serial: null}

export interface Loaded<K, V> {
  request: K
  value?: V
  error?: unknown
}

// The last answer, which is for an older request while the next one is on its way, or null after no request. The request must
// stay the same object as long as nothing changes, and load must be defined outside the component.
export function useLatest<K extends object, V>(
  request: K | null
  , load: (request: K) => Promise<V>
): Loaded<K, V> | null {
  const [result, setResult] = useState<Loaded<K, V> | null>(null)

  useEffect(() => {
    if (!request) {
      setResult(null)
      return
    }
    let cancelled = false
    const show = (loaded: Loaded<K, V>) => {
      if (!cancelled) {
        setResult(loaded)
      }
    }
    load(request).then((value) => show({request, value}), (error: unknown) => show({request, error}))
    return () => {
      cancelled = true
    }
  }, [request, load])

  return result
}

export interface UsageOverview {
  totals: UsageTotals
  // Null when the list could not be loaded
  devices: KnownDevice[] | null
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

export async function loadOverview(query: UsageQuery): Promise<UsageOverview> {
  const [totals, devices] = await Promise.all([
    usageApi.getTotals(query, noFilters)
    , query.everyone ? loadDevices() : []
  ])
  return {totals, devices}
}

export interface FilteredQuery {
  query: UsageQuery
  filters: UsageFilters
}

export function loadFiltered({query, filters}: FilteredQuery): Promise<UsageTotals> {
  return usageApi.getTotals(query, filters)
}
