import {emit, getSocket} from './socket'
import {api} from './api'
import {appState} from './app-state'
import {createTransaction, TransactionError} from './transaction'
import {translateFor} from './devices/ipad'
import type {Device} from './devices/types'
import {computeState, isAutomated, isClaimedByYou, leftByItself} from './devices/enhance'
import {gettext, translate} from './i18n'

const groupTimeout = 'GROUP_REQUEST_TIMEOUT'
const notSent = 'GROUP_REQUEST_NOT_SENT'

export class GroupRequestTimeoutError extends Error {}

// The websocket's refusal of an invite for a device kept for someone else (CLAIMED_FOR_OTHER)
const claimedForOther = 'Device is kept for its previous user'
// ...and of one an administrator put into maintenance (UNDER_MAINTENANCE)
const underMaintenance = 'Device is under maintenance'
// The refusal of an iPhone provider with --auto-screen-sleep (iosScreenWakeFailed)
const iosScreenWakeFailed = 'ios_screen_wake_failed'

// How long a release can still be reported after its device went away. The API waits as long.
const absentReleaseTimeoutMs = 15000

const refusals: Record<string, string> = {
  [claimedForOther]: 'Device is kept for its previous user while it restarts. Try again in two minutes.'
  , [underMaintenance]: 'Device is under maintenance'
  , [iosScreenWakeFailed]: gettext('iPhone screen could not be unlocked. If it needs a passcode, unlock it by hand.')
}

// A lost reply does not tell us whether the operation took effect. Report the latest
// ownership without adopting or releasing a reservation that might belong to another tab.
async function timeoutMessage(device: Pick<Device, 'serial' | 'channel'>): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)
  try {
    const response = await fetch(`/api/v1/devices/${encodeURIComponent(device.serial)}`, {
      cache: 'no-store', redirect: 'error', signal: controller.signal
    })
    if (response.ok) {
      const {device: current}: {device: Device} = await response.json()
      if (current?.serial === device.serial && current.channel === device.channel) {
        const state = computeState(current)
        if (state === 'available' && current.owner === null && !current.claimed) {
          return translate('The request timed out. The device is unreserved. Refresh the device list.')
        }
        if (state === 'using' && current.owner) {
          return translate('The request timed out. You have a reservation for this device. Refresh the device list.')
        }
        if (state === 'busy' || state === 'automation') {
          return translate('The request timed out. The device is busy. Refresh the device list.')
        }
      }
    }
  }
  catch {
    // The device API can be unavailable as well.
  }
  finally {
    clearTimeout(timer)
  }
  return translate('The request timed out. Refresh the device list to check the reservation before trying again.')
}

interface RequestOptions {
  signal?: AbortSignal | undefined
  releasedBefore?: (deadline: number) => boolean
}

function request(
  action: 'group.invite' | 'group.kick', device: Device, {signal, releasedBefore}: RequestOptions = {}
): Promise<Device> {
  // Android may spend a minute preparing or cleaning up a session. Include the
  // baseline copy on entry and match releaseTimeout() in the API on exit.
  // An iPhone may need to take WDA back from Appium and wake the screen.
  const androidTimeout = action === 'group.invite' ? 70000 : 65000
  const timeout = device.platform === 'iOS' ? 60000 : androidTimeout
  const deadline = Date.now() + timeout
  const {channel, serial} = device
  const reservationId = action === 'group.kick' ? device.owner?.reservationId : null
  const socket = getSocket()
  // The user may leave the page or enter Watch before a reconnect.
  if (!socket.connected) {
    return Promise.reject(new Error(translate('Device was disconnected')))
  }
  const tx = createTransaction(device, timeout, groupTimeout)
  const cancel = () => tx.cancel('Invite cancelled')
  signal?.addEventListener('abort', cancel, {once: true})
  emit(action, channel, tx.channel, {
    requirements: {serial: {value: serial, match: 'exact'}}
    , ...(reservationId ? {reservationId} : {})
  })
  // Socket.IO may discover a lost heartbeat inside emit(), before disconnect.
  // Remove only this unsent packet. The buffer flushes before the connect event.
  const queued = socket.sendBuffer.findIndex(packet =>
    packet.data[0] === action && packet.data[2] === tx.channel)
  if (queued !== -1) {
    socket.sendBuffer.splice(queued, 1)
    tx.cancel(notSent)
  }
  async function timedOut(): Promise<Device> {
    // The deadline can beat the one-second wait for a departing worker's last reply.
    if (releasedBefore?.(deadline) && tx.workerGone()) {
      return device
    }
    throw new GroupRequestTimeoutError(await timeoutMessage({serial, channel}))
  }
  return tx.promise
    .then((result) => {
      // On wake, a reply can arrive before the suspended transaction timer fires.
      if (Date.now() >= deadline) {
        return timedOut()
      }
      return action === 'group.invite' && result.body?.owner ?
        {...result.device, owner: result.body.owner} : result.device
    })
    .catch((error) => {
      if (error instanceof TransactionError) {
        if (error.code === notSent) {
          throw new Error(translate('Device was disconnected'))
        }
        if (error.code === groupTimeout || Date.now() >= deadline) {
          return timedOut()
        }
        if (error.code === translate('Device was disconnected')) {
          throw error
        }
        throw new Error(Object.hasOwn(refusals, error.code) ? translateFor(device, refusals[error.code]!) :
          'Device refused to join the group')
      }
      throw error
    })
    .finally(() => signal?.removeEventListener('abort', cancel))
}

export function inviteDevice(device: Device, signal?: AbortSignal): Promise<Device> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  if (isAutomated(device) || !device.usable) {
    return Promise.reject(new Error('Device is not usable'))
  }
  return request('group.invite', device, {signal})
}

export function kickDevice(device: Device, force = false): Promise<Device> {
  if (isAutomated(device) || (!force && !device.usable)) {
    return Promise.reject(new Error('Device is not usable'))
  }
  // A device that goes away during its release does not answer, but others hear that it was released
  const socket = getSocket()
  let released!: () => void
  const release = new Promise<void>((resolve) => {
    released = resolve
  })
  const originalReservation = device.owner?.reservationId
  let releasedAt: number | undefined
  let sawRelease = false
  function confirmRelease() {
    releasedAt ??= Date.now()
    released()
  }
  const deviceReleased = ({serial, reservationId}: {serial: string, reservationId?: string}) => {
    if (serial === device.serial) {
      sawRelease = true
      if (!reservationId || !originalReservation || reservationId === originalReservation) {
        confirmRelease()
      }
    }
  }
  // An older websocket unit only sends this, and not after it reported the device absent
  const deviceChange = ({data}: {data: Partial<Device>}) => {
    if (!sawRelease && data.serial === device.serial && data.owner === null && data.likelyLeaveReason &&
        !leftByItself(data.likelyLeaveReason)) {
      confirmRelease()
    }
  }
  socket.on('device.released', deviceReleased)
  socket.on('device.change', deviceChange)
  let timer: ReturnType<typeof setTimeout> | undefined
  return request('group.kick', device, {
    releasedBefore: deadline => releasedAt !== undefined && releasedAt < deadline
  })
    .catch((error) => {
      if (!(error instanceof TransactionError)) {
        throw error
      }
      return Promise.race([
        release.then(() => device)
        , new Promise<never>((_resolve, reject) => {
          timer = setTimeout(reject, absentReleaseTimeoutMs, error)
        })
      ])
    })
    .finally(() => {
      clearTimeout(timer)
      socket.off('device.released', deviceReleased)
      socket.off('device.change', deviceChange)
    })
}

// Use the API for explicit administrative release and popup cleanup, which can
// finish after the child window's socket has already disappeared.
export async function releaseDevice(device: Device): Promise<void> {
  const url = `/api/v1/user/devices/${encodeURIComponent(device.serial)}`
  if (isClaimedByYou(device)) {
    // Nobody has it, so there is no reservation to name, and the API gives up the claim of this
    // user. An administrator could end the session of whoever has the device by now that way.
    const {device: current} = await api.get<{device: Device}>(
      `/api/v1/devices/${encodeURIComponent(device.serial)}`)
    if (current.owner && current.owner.email !== appState.user.email) {
      throw new Error('Device ownership is unavailable')
    }
    return api.delete(url)
  }
  if (!device.owner?.reservationId || !device.channel) {
    throw new Error('Device ownership is unavailable')
  }
  const query = new URLSearchParams({
    reservationId: device.owner.reservationId
    , deviceChannel: device.channel
  })
  return api.delete(`${url}?${query}`)
}
