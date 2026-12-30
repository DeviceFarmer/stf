import {useEffect, useEffectEvent, useState, useSyncExternalStore} from 'react'
import {api} from '../api'
import {appState} from '../app-state'
import {mergeObject} from '../collection'
import {emit, onSocket} from '../socket'
import {enhanceDevice, isClaimedByYou, isClaimedForOther, leftByItself} from './enhance'
import type {Device} from './types'

type Filter = (device: Device) => boolean

interface DeviceEvent {
  important?: boolean
  data: Partial<Device> & {serial: string}
}

interface GroupDevicesEvent {
  important?: boolean
  devices: string[]
}

function merged(device: Device, data: Partial<Device>): Device {
  const next = mergeObject(device, data)
  // A new reservation must not inherit an explicit release. Reboot recovery still
  // needs the departure reason when a background tab sees the leave and join together.
  if (data.owner && data.owner.email === appState.user?.email &&
      (device.owner?.email !== data.owner.email || device.owner.reservationId !== next.owner?.reservationId) &&
      data.likelyLeaveReason === undefined && !leftByItself(device.likelyLeaveReason)) {
    delete next.likelyLeaveReason
  }
  if (next.owner && data.using === undefined && appState.user) {
    // Both were cleared while the device could not be used, but its owner is still known
    next.using = next.owner.email === appState.user.email
    next.adminAccess = !next.using && appState.user.privilege === 'admin'
  }
  return enhanceDevice(next)
}

export async function loadDevice(serial: string): Promise<Device> {
  const response = await api.get<{device: Device}>(`/api/v1/devices/${serial}`)
  return response.device
}

export async function loadDevices(url: string): Promise<Device[]> {
  const response = await api.get<{devices: Device[]}>(url)
  return response.devices || []
}

const pendingDeviceLoads = new Map<string, Promise<Device | null>>()

function loadDeviceShared(serial: string): Promise<Device | null> {
  let pending = pendingDeviceLoads.get(serial)
  if (!pending) {
    pending = loadDevice(serial)
      .catch(() => null)
      .finally(() => pendingDeviceLoads.delete(serial))
    pendingDeviceLoads.set(serial, pending)
  }
  return pending
}

export function updateDeviceNote(serial: string, note: string): void {
  emit('device.note', {serial, note})
}

export class DeviceTracker {
  private devices: Device[] = []
  private bySerial = new Map<string, number>()
  private snapshot: Device[] = []
  private listeners = new Set<() => void>()
  private unsubscribers: Array<() => void> = []
  private timer: ReturnType<typeof setTimeout> | null = null
  // A claim ends on its own: a device kept for someone else turns available, and one kept for this
  // user can no longer be released
  private claimTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private frame: number | null = null
  private lastFlush = 0

  constructor(private filter: Filter, private serial?: string) {
    this.unsubscribers.push(
      onSocket('device.add', (event: DeviceEvent) => this.onAdd(event))
      , onSocket('device.remove', (event: DeviceEvent) => this.onChange(event))
      , onSocket('device.change', (event: DeviceEvent) => this.onChange(event))
      , onSocket('device.addGroupDevices', (event: GroupDevicesEvent) =>
        this.onAddGroupDevices(event))
      , onSocket('device.removeGroupDevices', (event: GroupDevicesEvent) =>
        this.onRemoveGroupDevices(event))
      , onSocket('device.updateGroupDevice', (event: DeviceEvent) => this.onUpdate(event))
    )
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): Device[] => this.snapshot

  get(serial: string): Device | undefined {
    const index = this.bySerial.get(serial)
    return index === undefined ? undefined : this.devices[index]
  }

  add(device: Device): void {
    this.onAdd({important: true, data: device})
  }

  reset(devices: Device[]): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame)
      this.frame = null
    }
    this.clearClaimTimers()
    this.devices = []
    this.bySerial.clear()
    devices.forEach((device) => {
      const built = this.build(device)
      if (this.filter(built)) {
        this.insert(built)
      }
    })
    this.flush()
  }

  destroy(): void {
    this.unsubscribers.forEach((unsubscribe) => unsubscribe())
    this.unsubscribers = []
    this.clearClaimTimers()
    if (this.timer) {
      clearTimeout(this.timer)
    }
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame)
    }
    this.listeners.clear()
  }

  private flush = () => {
    this.timer = null
    this.frame = null
    this.lastFlush = Date.now()
    this.snapshot = this.devices.slice()
    this.listeners.forEach((listener) => listener())
  }

  private notify(important?: boolean) {
    if (important) {
      if (this.frame === null) {
        this.frame = requestAnimationFrame(this.flush)
      }
      return
    }
    if (this.timer || this.frame !== null) {
      return
    }
    const delta = Date.now() - this.lastFlush
    if (delta > 1000) {
      this.frame = requestAnimationFrame(this.flush)
    }
    else {
      this.timer = setTimeout(this.flush, 1000 - delta)
    }
  }

  private insert(device: Device) {
    this.bySerial.set(device.serial, this.devices.push(device) - 1)
    this.watchClaim(device)
  }

  private watchClaim(device: Device) {
    const pending = this.claimTimers.get(device.serial)
    if (pending) {
      clearTimeout(pending)
      this.claimTimers.delete(device.serial)
    }
    if (!isClaimedForOther(device) && !isClaimedByYou(device)) {
      return
    }
    this.claimTimers.set(device.serial, setTimeout(() => {
      this.claimTimers.delete(device.serial)
      const current = this.get(device.serial)
      if (current) {
        this.replace(current, {})
        this.notify(true)
      }
    }, Math.max(0, device.claimExpiresAt! - Date.now()) + 50))
  }

  private clearClaimTimers() {
    this.claimTimers.forEach((timer) => clearTimeout(timer))
    this.claimTimers.clear()
  }

  private build(data: Partial<Device>): Device {
    return enhanceDevice(mergeObject({}, data) as Device)
  }

  private replace(device: Device, data: Partial<Device>): Device {
    const next = merged(device, data)
    const index = this.bySerial.get(device.serial)
    if (index !== undefined) {
      this.devices[index] = next
      this.watchClaim(next)
    }
    return next
  }

  private remove(serial: string) {
    const index = this.bySerial.get(serial)
    if (index === undefined) {
      return
    }
    this.devices.splice(index, 1)
    this.bySerial.delete(serial)
    const claimTimer = this.claimTimers.get(serial)
    if (claimTimer) {
      clearTimeout(claimTimer)
      this.claimTimers.delete(serial)
    }
    for (const [key, value] of this.bySerial) {
      if (value > index) {
        this.bySerial.set(key, value - 1)
      }
    }
  }

  private onChange(event: DeviceEvent) {
    const device = this.get(event.data.serial)
    if (!device) {
      return
    }
    if (event.data.likelyLeaveReason === 'status_change' &&
        device.statusTimeStamp && event.data.statusTimeStamp &&
        device.statusTimeStamp > event.data.statusTimeStamp) {
      return
    }
    const next = this.replace(device, event.data)
    if (!this.filter(next)) {
      this.remove(next.serial)
    }
    this.notify(event.important)
  }

  private onAdd(event: DeviceEvent) {
    const device = this.get(event.data.serial)
    if (device) {
      this.replace(device, event.data)
      this.notify(event.important)
      return
    }
    const built = this.build(event.data)
    if (this.filter(built)) {
      this.insert(built)
      this.notify(event.important)
    }
  }

  private onUpdate(event: DeviceEvent) {
    const device = this.get(event.data.serial)
    if (device) {
      this.replace(device, event.data)
      this.notify(event.important)
    }
  }

  private async onAddGroupDevices(event: GroupDevicesEvent) {
    const serials = this.serial ? event.devices.filter((serial) => serial === this.serial) : event.devices
    const devices = await Promise.all(serials.map(loadDeviceShared))
    for (const device of devices) {
      if (device && !this.bySerial.has(device.serial)) {
        this.insert(this.build(device))
        this.notify(event.important)
      }
    }
  }

  private onRemoveGroupDevices(event: GroupDevicesEvent) {
    for (const serial of event.devices) {
      if (this.bySerial.has(serial)) {
        this.remove(serial)
        this.notify(event.important)
      }
    }
  }
}

interface SharedTracker {
  tracker: DeviceTracker
  load: () => Promise<Device[]>
  refs: number
  ready: Promise<void>
  loaded: boolean
  error: unknown
  keepAlive: boolean
  releaseTimer?: ReturnType<typeof setTimeout>
}

export const releaseGracePeriod = 10000

const shared = new Map<string, SharedTracker>()

const reloadListeners = new Set<() => void>()
// A reconnect may reload several trackers at different times and retry failed reads.
// Give them one identity, including requests queued while the socket is down.
let connectionId = 0
// A reload also supersedes initial requests started while the socket was down.
let loadGeneration = 0

export function getTrackerConnectionId(): number {
  return connectionId
}

export function onTrackersReloaded(listener: () => void): () => void {
  reloadListeners.add(listener)
  return () => {
    reloadListeners.delete(listener)
  }
}

export async function reloadTrackers(isFinalAttempt = false): Promise<boolean> {
  const connection = connectionId
  loadGeneration++
  const results = await Promise.all(Array.from(shared.values(), (entry) =>
    entry.load()
      .then((devices) => {
        if (connection !== connectionId) {
          return false
        }
        entry.error = null
        entry.loaded = true
        entry.tracker.reset(devices)
        return true
      })
      .catch((err) => {
        if (isFinalAttempt && connection === connectionId) {
          entry.error = err
          entry.loaded = true
          entry.tracker.reset([])
        }
        return false
      })
  ))
  const ok = connection === connectionId && results.every(Boolean)
  if (ok) {
    reloadListeners.forEach((listener) => {
      try {
        listener()
      }
      catch (err) {
        // eslint-disable-next-line no-console
        console.error('Tracker reload listener failed', err)
      }
    })
  }
  return ok
}

let hasDisconnected = false
let reloadRetryTimer: ReturnType<typeof setTimeout> | null = null

function clearReloadRetry(): void {
  if (reloadRetryTimer) {
    clearTimeout(reloadRetryTimer)
    reloadRetryTimer = null
  }
}

function reloadWithRetry(attemptsLeft = 10): void {
  clearReloadRetry()
  const connection = connectionId
  const isFinal = attemptsLeft <= 1
  reloadTrackers(isFinal)
    .then((ok) => {
      if (!ok && connection === connectionId) {
        if (attemptsLeft > 1 && !hasDisconnected) {
          const jitter = (Math.random() - 0.5) * 400
          const delay = Math.round(1000 + jitter)
          reloadRetryTimer = setTimeout(() => reloadWithRetry(attemptsLeft - 1), delay)
        }
        else if (attemptsLeft <= 1) {
          // eslint-disable-next-line no-console
          console.warn('Exhausted all retries attempting to reload device trackers after reconnect')
        }
      }
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error('Failed to reload device trackers', err)
    })
}

onSocket('disconnect', () => {
  connectionId++
  hasDisconnected = true
  clearReloadRetry()
})
onSocket('connect', () => {
  if (hasDisconnected) {
    hasDisconnected = false
    reloadWithRetry()
  }
})

interface TrackerOptions {
  serial?: string | undefined
  keepAlive?: boolean
}

function acquire(
  key: string
, filter: Filter
, load: () => Promise<Device[]>
, {serial, keepAlive = true}: TrackerOptions
): SharedTracker {
  let entry = shared.get(key)
  if (entry && entry.refs === 0) {
    clearTimeout(entry.releaseTimer)
    if (entry.error) {
      entry.tracker.destroy()
      entry = undefined
    }
  }
  if (!entry) {
    const tracker = new DeviceTracker(filter, serial)
    const created: SharedTracker = {
      tracker
      , load
      , refs: 0
      , loaded: false
      , error: null
      , keepAlive
      , ready: Promise.resolve()
    }
    const generation = loadGeneration
    const isCurrent = () => generation === loadGeneration && !hasDisconnected
    created.ready = load()
      .then((devices) => {
        if (isCurrent()) {
          devices.forEach((device) => tracker.add(device))
          created.loaded = true
        }
      })
      .catch((error) => {
        if (isCurrent()) {
          created.error = error
          created.loaded = true
        }
      })
    entry = created
    shared.set(key, entry)
  }
  entry.refs += 1
  return entry
}

function release(key: string): void {
  const entry = shared.get(key)
  if (!entry) {
    return
  }
  entry.refs -= 1
  if (entry.refs > 0) {
    return
  }
  const drop = () => {
    entry.tracker.destroy()
    shared.delete(key)
  }
  if (entry.keepAlive) {
    entry.releaseTimer = setTimeout(drop, releaseGracePeriod)
  }
  else {
    drop()
  }
}

const emptyDevices: Device[] = []
const emptySubscribe = () => () => undefined

export interface TrackedDevices {
  devices: Device[]
  loading: boolean
  error: unknown
}

function useTracker(
  key: string | null
, filter: Filter
, load: () => Promise<Device[]>
, options: TrackerOptions = {}
): TrackedDevices {
  const [entry, setEntry] = useState<SharedTracker | null>(null)
  const [loading, setLoading] = useState(true)
  const acquireTracker = useEffectEvent((trackerKey: string) => acquire(trackerKey, filter, load, options))

  useEffect(() => {
    if (!key) {
      return undefined
    }
    const acquired = acquireTracker(key)
    setEntry(acquired)
    setLoading(!acquired.loaded)
    let active = true
    acquired.ready.then(() => {
      if (active && acquired.loaded) {
        setLoading(false)
      }
    })
    return () => {
      active = false
      release(key)
    }
  }, [key])

  const devices = useSyncExternalStore(
    entry ? entry.tracker.subscribe : emptySubscribe
    , entry ? entry.tracker.getSnapshot : () => emptyDevices
  )

  return {devices, loading: !entry || (loading && !entry.loaded), error: entry?.error ?? null}
}

export function useDevices(): TrackedDevices {
  return useTracker('all', () => true, () => loadDevices('/api/v1/devices'))
}

export function useUserDevices(): TrackedDevices {
  return useTracker(
    'user'
    , (device) => Boolean(device.using)
    , () => loadDevices('/api/v1/user/devices')
    , {keepAlive: false}
  )
}

export function useDevice(serial: string | undefined): {
  device: Device | undefined
  loading: boolean
  error: unknown
} {
  const {devices, loading, error} = useTracker(
    serial ? `serial:${serial}` : null
    , (device) => device.serial === serial
    , async() => (serial ? [await loadDevice(serial)] : [])
    , {serial}
  )
  return {device: devices[0], loading, error}
}
