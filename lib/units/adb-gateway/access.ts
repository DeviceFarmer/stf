import net from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'

import logger from '../../util/logger.js'
import {HttpError, originUrl} from './types.js'
import type {Access, AdbDevice, PreparedOpen, Target} from './types.js'

const log = logger.createLogger('adb-gateway')

export interface ProviderRoute {
  host: string
  adbPorts: number[]
}

export interface StfAccessOptions {
  stfUrl: string
  providers: Record<string, ProviderRoute>
  timeoutMs?: number
  // Accept a plain HTTP stfUrl away from loopback, for example a private Compose network.
  allowHttpStfUrl?: boolean
}

type ObjectValue = Record<string, unknown>

const RESERVATION_REQUEST_TIMEOUT_MS = 10000

class RemoteStoppedError extends HttpError {
  constructor() {
    super(403, 'Remote ADB was stopped in STF')
  }
}

function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(502, 'STF returned an invalid response')
  }
  return value as ObjectValue
}

function field(value: ObjectValue, name: string): string {
  if (typeof value[name] !== 'string' || !value[name]) {
    throw new HttpError(502, 'STF returned incomplete device information')
  }
  return value[name] as string
}

function validSerial(value: string): boolean {
  return value.length > 0 && value.length <= 256 && value !== '.' && value !== '..' &&
    !/[\p{Cc}\p{Cf}\s/\\?#]/u.test(value)
}

function currentReservation(device: ObjectValue): string {
  const {reservationId} = object(device.owner)
  if (typeof reservationId !== 'string' || !reservationId) {
    throw new HttpError(409,
      'Release this older reservation in STF and reconnect to reserve the device for ADB',
      'adb_reservation_required')
  }
  return reservationId
}

function deviceState(device: ObjectValue, email: string): NonNullable<AdbDevice['state']> {
  // A worker can still be marked ready when ADB has already gone offline (status 3 is online).
  if (device.platform !== 'Android' || device.present !== true || device.status !== 3 ||
      device.ready !== true) {
    throw new HttpError(403, 'Select a ready Android device in STF', 'device_unavailable')
  }
  if (device.automationLeaseId) {
    throw new HttpError(409, 'The device has an automation lease', 'device_busy')
  }
  if (device.claimed === true) {
    throw new HttpError(409, 'STF is holding this device while it reconnects', 'device_busy')
  }
  // Whoever holds a device in maintenance keeps it, but nobody else can reserve it over ADB
  if (device.maintenance && (device.owner === null || object(device.owner).email !== email)) {
    throw new HttpError(403, 'The device is under maintenance in STF', 'device_unavailable')
  }
  if (device.owner === null) {
    return 'available'
  }
  // Device access must come from the actual owner, including when a token belongs to an admin.
  if (object(device.owner).email !== email) {
    throw new HttpError(409, 'Use a device held by your own STF account or an available device',
      'device_busy')
  }
  currentReservation(device)
  return 'reserved'
}

function checkAdbKeys(adbKeys: unknown, localKeys: string[]) {
  const registered = new Set<string>()
  if (Array.isArray(adbKeys)) {
    for (const entry of adbKeys) {
      const key = entry?.fingerprint
      if (typeof key === 'string' && /^(?:[a-f0-9]{2}:){15}[a-f0-9]{2}$/i.test(key)) {
        registered.add(key.toLowerCase())
      }
    }
  }
  if (registered.size === 0) {
    throw new HttpError(403,
      'Your STF account has no ADB keys. Add your public key in Settings → Keys → ADB Keys.',
      'adb_key_missing')
  }
  if (localKeys.length > 0 && !localKeys.some(key => registered.has(key.toLowerCase()))) {
    throw new HttpError(403,
      'The local ADB key is not registered in STF. Add it in Settings → Keys → ADB Keys.',
      'adb_key_unregistered')
  }
}

function routePort(address: unknown): number {
  // The hostname is deliberately discarded: only operator-configured destinations are dialled.
  if (typeof address !== 'string' ||
      !/^(?:[A-Za-z0-9.-]+|\[[a-fA-F0-9:]+\]):[0-9]{1,5}$/.test(address)) {
    throw new HttpError(502, 'STF returned an invalid Remote ADB address')
  }
  return Number(address.slice(address.lastIndexOf(':') + 1))
}

function stopFailed(error: unknown) {
  if (error instanceof HttpError && error.status === 401) {
    // Revoking an access token leaves Remote ADB on, and the gateway holds no other credential.
    log.warn('STF rejected the access token, so Remote ADB stays on until the device is released')
  }
  // 403 and 404 mean the device left its owner or STF, and STF stopped Remote ADB with that.
  else if (!(error instanceof HttpError) || ![403, 404].includes(error.status)) {
    log.warn('STF did not confirm that Remote ADB was turned off')
  }
}

function rejectionMessage(status: number): string {
  if (status === 401) {
    return 'STF access token was rejected'
  }
  if (status === 403) {
    return 'The device must be occupied by your STF account'
  }
  if (status === 404) {
    return 'The device or STF endpoint was not found'
  }
  if (status === 409) {
    return 'The device reservation changed'
  }
  return 'STF API is unavailable'
}

export class StfAccess implements Access {
  #origin: URL
  #providers: Map<string, ProviderRoute>
  #timeoutMs: number

  constructor(options: StfAccessOptions) {
    this.#origin = originUrl(options.stfUrl, 'stfUrl', options.allowHttpStfUrl === true)
    this.#timeoutMs = options.timeoutMs ?? 5000
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 1 || this.#timeoutMs > 30000) {
      throw new Error('STF request timeout must be between 1 and 30000 milliseconds')
    }
    if (!options.providers || typeof options.providers !== 'object' ||
        Array.isArray(options.providers)) {
      throw new Error('Configure at least one trusted provider route')
    }
    this.#providers = new Map(Object.entries(options.providers).map(([name, route]) => {
      if (!name || name.length > 128 || !route || typeof route.host !== 'string' ||
          !(net.isIP(route.host) || /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(route.host)) ||
          !Array.isArray(route.adbPorts) || route.adbPorts.length === 0 ||
          route.adbPorts.some(port =>
            !Number.isInteger(port) || port < 1 || port > 65535 || port === 5037)) {
        throw new Error(
          'Provider routes require a hostname and explicit device ADB ports (not 5037)')
      }
      return [name, {host: route.host, adbPorts: [...new Set(route.adbPorts)]}]
    }))
    if (!this.#providers.size) {
      throw new Error('Configure at least one trusted provider route')
    }
  }

  async #request(
    token: string, path: string, method = 'GET', signal?: AbortSignal, timeoutMs = this.#timeoutMs
  ): Promise<ObjectValue> {
    // eslint-disable-next-line no-control-regex -- rejects control characters in tokens
    if (!token || token.length > 4096 || /[\s\x00-\x1f\x7f]/.test(token)) {
      throw new HttpError(401, 'A valid STF access token is required')
    }
    try {
      const requestTimeout = AbortSignal.timeout(timeoutMs)
      const response = await fetch(new URL(path, this.#origin), {
        method, headers: {Authorization: `Bearer ${token}`, Accept: 'application/json'}
      , redirect: 'manual'
      , signal: signal ? AbortSignal.any([signal, requestTimeout]) : requestTimeout
      })
      if (!response.ok) {
        await response.body?.cancel()
        const status = [401, 403, 404, 409, 501].includes(response.status) ? response.status : 502
        throw new HttpError(status, rejectionMessage(status))
      }
      if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
        await response.body?.cancel()
        throw new HttpError(502, 'STF did not return JSON; check the API address')
      }
      const reader = response.body?.getReader()
      if (!reader) {
        throw new HttpError(502, 'STF returned an empty response')
      }
      const chunks: Uint8Array[] = []
      let size = 0
      while (true) {
        const {value, done} = await reader.read()
        if (done) {
          break
        }
        size += value.byteLength
        if (size > 1024 * 1024) {
          await reader.cancel()
          throw new HttpError(502, 'STF response exceeded its size limit')
        }
        chunks.push(value)
      }
      const data = object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      if (data.success !== true) {
        throw new HttpError(502, 'STF did not confirm the operation')
      }
      return data
    }
    catch (error) {
      if (error instanceof HttpError) {
        throw error
      }
      throw new HttpError(502, 'STF API request failed')
    }
  }

  async authenticate(token: string, signal?: AbortSignal) {
    const profile = await this.#request(token, '/api/v1/user', 'GET', signal)
    const user = object(profile.user)
    return {email: field(user, 'email'), adbKeys: user.adbKeys}
  }

  async #owned(
    token: string, serial: string, email: string, signal?: AbortSignal
  ): Promise<ObjectValue> {
    const response = await this.#request(token,
      `/api/v1/user/devices/${encodeURIComponent(serial)}`, 'GET', signal)
    const device = object(response.device)
    if (device.serial !== serial || deviceState(device, email) !== 'reserved') {
      throw new HttpError(403, 'The device is no longer held by your own STF account',
        'device_unavailable')
    }
    return device
  }

  #deviceRoute(device: ObjectValue) {
    const provider = object(device.provider)
    const name = field(provider, 'name')
    const route = this.#providers.get(name)
    if (!route) {
      throw new HttpError(403, 'The device provider is not configured for remote ADB',
        'device_unavailable')
    }
    const owner = device.owner === null ? null : object(device.owner)
    const binding = [field(device, 'channel'), field(provider, 'channel')
      , owner ? field(owner, 'group') : null]
    return {name, route, binding}
  }

  #target(email: string, device: ObjectValue, address: unknown): Target {
    const {name, route, binding} = this.#deviceRoute(device)
    const port = routePort(address)
    if (!route.adbPorts.includes(port)) {
      throw new HttpError(403, 'Remote ADB is outside the configured provider routes',
        'device_unavailable')
    }
    const reservationId = currentReservation(device)
    return {
      serial: field(device, 'serial'), email, reservationId, provider: name, host: route.host, port
    , binding: JSON.stringify([...binding, reservationId, address])
    }
  }

  async list(token: string, signal?: AbortSignal): Promise<AdbDevice[]> {
    const {email} = await this.authenticate(token, signal)
    const fields = ['serial', 'marketName', 'name', 'model', 'platform', 'present', 'status'
      , 'ready', 'owner', 'provider', 'channel', 'claimed', 'automationLeaseId', 'maintenance'
      , 'remoteConnect', 'remoteConnectUrl']
    const {devices} = await this.#request(token,
      `/api/v1/devices?fields=${fields.join(',')}`, 'GET', signal)
    if (!Array.isArray(devices)) {
      throw new HttpError(502, 'STF returned an invalid device list')
    }
    const available: AdbDevice[] = []
    for (const row of devices) {
      try {
        const device = object(row)
        const serial = field(device, 'serial')
        if (!validSerial(serial)) {
          continue
        }
        const state = deviceState(device, email)
        const {route} = this.#deviceRoute(device)
        if (device.remoteConnect === true &&
            !route.adbPorts.includes(routePort(device.remoteConnectUrl))) {
          continue
        }
        const name = [device.marketName, device.name, device.model]
          .filter((value): value is string => typeof value === 'string')
          .map(value => value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 256))
          .find(Boolean) ?? serial
        available.push({serial, name, state})
      }
      catch (error) {
        if (!(error instanceof HttpError)) {
          throw error
        }
      }
    }
    return available
  }

  async #reserve(token: string, serial: string, email: string) {
    let result: ObjectValue
    try {
      // STF starts its worker acknowledgement timer after taking the device lock.
      // Keep reading an in-flight reservation until its own timeout so startup
      // cancellation can release it by the exact ID returned in the receipt.
      result = await this.#request(token,
        `/api/v1/user/devices/${encodeURIComponent(serial)}/adbReservation`, 'POST', undefined,
        Math.max(this.#timeoutMs, RESERVATION_REQUEST_TIMEOUT_MS))
    }
    catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        throw new HttpError(404, 'This STF API cannot reserve the device for ADB',
          'adb_reservation_unsupported')
      }
      if (error instanceof HttpError && error.status === 501) {
        throw new HttpError(501,
          'The Android provider must be upgraded to support fenced ADB reservations',
          'adb_reservation_unsupported')
      }
      if (error instanceof HttpError && [403, 409].includes(error.status)) {
        throw new HttpError(409, 'The device is no longer available to reserve', 'device_busy')
      }
      throw error
    }
    const owner = object(result.owner)
    if (owner.email !== email) {
      throw new HttpError(409, 'The device reservation changed', 'device_busy')
    }
    return {
      reservationId: field(owner, 'reservationId'), deviceChannel: field(result, 'deviceChannel')
    }
  }

  async #waitForReservation(
    token: string, serial: string, email: string, reservationId: string, deviceChannel: string,
    signal?: AbortSignal
  ) {
    // The worker acknowledges its reservation before the processor necessarily publishes it.
    for (let attempt = 0; ; attempt++) {
      try {
        const device = await this.#owned(token, serial, email, signal)
        if (object(device.owner).reservationId !== reservationId ||
            device.channel !== deviceChannel) {
          throw new HttpError(409, 'The device reservation changed', 'device_busy')
        }
        return device
      }
      catch (error) {
        if (!(error instanceof HttpError) || ![403, 404].includes(error.status) || attempt === 4) {
          throw error
        }
        await delay(100, undefined, signal ? {signal} : {})
      }
    }
  }

  async #releaseReservation(token: string, serial: string, reservation: {
    reservationId: string
    deviceChannel: string
  }) {
    const query = new URLSearchParams(reservation)
    const signal = AbortSignal.timeout(this.#timeoutMs)
    for (const wait of [0, 100, 250, 500, 1000]) {
      if (wait) {
        await delay(wait, undefined, {signal}).catch(() => {})
      }
      if (signal.aborted) {
        break
      }
      try {
        await this.#request(token,
          `/api/v1/user/devices/${encodeURIComponent(serial)}?${query}`, 'DELETE', signal)
        return
      }
      catch (error) {
        // A 403 can mean that the worker's successful join has not reached the database yet.
        // A different reservation or worker means there is nothing for this request to release.
        if (!(error instanceof HttpError) || ![403, 502].includes(error.status)) {
          return
        }
      }
    }
    log.warn('STF did not confirm release of an unconfirmed ADB reservation')
  }

  async prepare(
    token: string, serial: string, signal?: AbortSignal, adbKeyFingerprints: string[] = []
  ): Promise<PreparedOpen> {
    if (!validSerial(serial)) {
      throw new HttpError(400, 'Provide a valid Android device serial')
    }
    const {email, adbKeys} = await this.authenticate(token, signal)
    const visible = await this.#request(token,
      `/api/v1/devices/${encodeURIComponent(serial)}`, 'GET', signal)
    const device = object(visible.device)
    if (device.serial !== serial) {
      throw new HttpError(404, 'Device not found', 'device_unavailable')
    }
    deviceState(device, email)
    // Reject incomplete or unknown routes before asking STF to start anything.
    this.#deviceRoute(device)
    checkAdbKeys(adbKeys, adbKeyFingerprints)
    return openingSignal => this.#open(token, serial, email, device, openingSignal)
  }

  async open(
    token: string, serial: string, signal?: AbortSignal, adbKeyFingerprints?: string[]
  ): Promise<Target> {
    const open = await this.prepare(token, serial, signal, adbKeyFingerprints)
    return open(signal)
  }

  async #open(
    token: string, serial: string, email: string, device: ObjectValue, signal?: AbortSignal
  ): Promise<Target> {
    signal?.throwIfAborted()
    const reservation = device.owner === null ?
      await this.#reserve(token, serial, email) : undefined
    const releaseReservation = reservation ?
      () => this.#releaseReservation(token, serial, reservation) : undefined
    // Set once this call may have turned Remote ADB on for a reservation it did not make
    let stopUnder: string | undefined
    try {
      signal?.throwIfAborted()
      const initial = reservation ? await this.#waitForReservation(
        token, serial, email, reservation.reservationId, reservation.deviceChannel, signal
      ) : await this.#owned(token, serial, email, signal)
      if (!reservation && (currentReservation(initial) !== currentReservation(device) ||
          initial.channel !== device.channel)) {
        throw new HttpError(409, 'The device reservation changed', 'device_busy')
      }
      this.#deviceRoute(initial)
      // Only Remote ADB that this gateway turned on is turned off again when its tunnels end.
      const remoteStartedHere = initial.remoteConnect !== true
      // The device may start Remote ADB even when the request fails, times out or returns an
      // address outside the configured routes.
      stopUnder = remoteStartedHere ? currentReservation(initial) : undefined
      const response = await this.#request(token,
        `/api/v1/user/devices/${encodeURIComponent(serial)}/remoteConnect`, 'POST', signal)
      const target = {...this.#target(email, initial, response.remoteConnectUrl), remoteStartedHere}
      // Ownership, worker or port assignment may change while Remote ADB is starting.
      for (let attempt = 0; ; attempt++) {
        try {
          await this.check(token, target, signal)
          break
        }
        catch (error) {
          // STF announces the URL before its asynchronous database update is necessarily visible.
          if (!(error instanceof RemoteStoppedError) || attempt === 4) {
            throw error
          }
          await delay(100, undefined, signal ? {signal} : {})
        }
      }
      signal?.throwIfAborted()
      return releaseReservation ? {...target, releaseReservation} : target
    }
    catch (error) {
      // Releasing a reservation also stops its Remote ADB.
      if (releaseReservation) {
        await releaseReservation()
      }
      else if (stopUnder) {
        await this.#stopRemote(token, serial, email, stopUnder)
      }
      throw error
    }
  }

  // Under a newer reservation of the same account, Remote ADB is that reservation's.
  async #stopRemote(token: string, serial: string, email: string, reservationId: string) {
    const signal = AbortSignal.timeout(this.#timeoutMs)
    try {
      const device = await this.#owned(token, serial, email, signal)
      if (object(device.owner).reservationId === reservationId) {
        await this.#request(token,
          `/api/v1/user/devices/${encodeURIComponent(serial)}/remoteConnect`, 'DELETE', signal)
      }
    }
    catch (error) {
      stopFailed(error)
    }
  }

  async stopRemote(token: string, target: Target): Promise<void> {
    if (target.remoteStartedHere) {
      await this.#stopRemote(token, target.serial, target.email, target.reservationId)
    }
  }

  async check(token: string, target: Target, signal?: AbortSignal): Promise<void> {
    // The owned-device request rejects a revoked token, and its owner check ties the device to
    // the account that opened the tunnel, so the user profile does not need to be read again.
    const {email} = target
    const device = await this.#owned(token, target.serial, email, signal)
    if (device.remoteConnect !== true) {
      throw new RemoteStoppedError()
    }
    const current = this.#target(email, device, device.remoteConnectUrl)
    if (current.email !== target.email || current.provider !== target.provider ||
        current.host !== target.host || current.port !== target.port ||
        current.binding !== target.binding) {
      throw new HttpError(403, 'The device session changed; connect again from STF')
    }
  }
}
