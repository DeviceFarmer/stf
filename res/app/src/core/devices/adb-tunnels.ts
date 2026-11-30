import {useEffect, useState} from 'react'
import {appState} from '../app-state'
import {currentUser} from '../user'
import type {Device} from './types'

const empty: ReadonlyMap<string, string> = new Map()
const pollInterval = 2000
const requestTimeout = 3000

export function matchesAdbReservation(device: Device, active: ReadonlyMap<string, string>): boolean {
  const reservationId = device.owner?.reservationId
  return Boolean(reservationId && active.get(device.serial) === reservationId)
}

export function isAdbTunnelVisible(device: Device, active: boolean): boolean {
  return Boolean(active && device.present && device.status === 3 && device.ready && device.owner)
}

export function canStopAdbTunnel(device: Device, active: boolean): boolean {
  return currentUser.privilege === 'admin' && isAdbTunnelVisible(device, active) &&
    Boolean(device.owner?.reservationId) && !device.automationLeaseId
}

async function loadActiveReservations(signal: AbortSignal): Promise<ReadonlyMap<string, string>> {
  const response = await fetch('/app/api/v1/adb-tunnel/active', {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal
  })
  if (!response.ok) {
    return empty
  }
  const snapshot: {devices?: unknown} | null = await response.json()
  if (!Array.isArray(snapshot?.devices)) {
    return empty
  }
  const reservations = new Map<string, string>()
  for (const device of snapshot.devices) {
    if (typeof device?.serial !== 'string' || typeof device.reservationId !== 'string') {
      return empty
    }
    reservations.set(device.serial, device.reservationId)
  }
  return reservations
}

export function useActiveAdbTunnels(): ReadonlyMap<string, string> {
  const enabled = appState.config.adbTunnelStatusEnabled === true
  const [reservations, setReservations] = useState(empty)

  useEffect(() => {
    if (!enabled) {
      return
    }
    let disposed = false
    let request: AbortController | undefined
    let nextPoll: number | undefined

    async function poll() {
      const controller = new AbortController()
      request = controller
      const timeout = window.setTimeout(() => controller.abort(), requestTimeout)
      let latest = empty
      try {
        latest = await loadActiveReservations(controller.signal)
      }
      catch {
        // A failed poll cannot establish that an earlier tunnel is still active.
      }
      finally {
        window.clearTimeout(timeout)
      }
      if (!disposed) {
        setReservations(current => current.size === latest.size &&
          Array.from(latest).every(([serial, reservationId]) => current.get(serial) === reservationId) ?
          current : latest)
        nextPoll = window.setTimeout(poll, pollInterval)
      }
    }

    poll()
    return () => {
      disposed = true
      window.clearTimeout(nextPoll)
      request?.abort()
    }
  }, [enabled])

  return enabled ? reservations : empty
}
