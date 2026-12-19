import {emit, getSocket} from './socket'
import {api} from './api'
import {createTransaction, TransactionError} from './transaction'
import type {Device} from './devices/types'
import {computeState, isAutomated} from './devices/enhance'
import {translate} from './i18n'

const groupTimeout = 'GROUP_REQUEST_TIMEOUT'

export class GroupRequestTimeoutError extends Error {}

// The websocket's refusal of an invite for a device kept for someone else (CLAIMED_FOR_OTHER)
const claimedForOther = 'Device is kept for its previous user'
// ...and of one an administrator put into maintenance (UNDER_MAINTENANCE)
const underMaintenance = 'Device is under maintenance'

const refusals: Record<string, string> = {
  [claimedForOther]: 'Device is kept for its previous user while it restarts. Try again in two minutes.'
  , [underMaintenance]: 'Device is under maintenance'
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

function request(action: 'group.invite' | 'group.kick', device: Device): Promise<Device> {
  // An iPhone may need to hand WebDriverAgent back from Appium and wake the screen.
  const timeout = device.platform === 'iOS' ? 60000 : 15000
  const deadline = Date.now() + timeout
  const {channel, serial} = device
  const reservationId = action === 'group.kick' ? device.owner?.reservationId : null
  const canWait = action === 'group.invite' || Boolean(reservationId)
  const socket = getSocket()
  // A legacy kick has no reservation ID to protect a subsequent owner's session.
  if (!socket.connected && !canWait) {
    return Promise.reject(new Error(translate('Device cannot get kicked from the group')))
  }
  const tx = createTransaction(device, timeout, groupTimeout)
  function send() {
    // When a tab wakes, connect can run before the timeout callback.
    if (Date.now() >= deadline) {
      return
    }
    if (socket.connected) {
      emit(action, channel, tx.channel, {
        requirements: {serial: {value: serial, match: 'exact'}}
        , ...(reservationId ? {reservationId} : {})
      })
      // Socket.IO can detect an expired heartbeat inside emit(), before disconnect.
      // Take back only this unsent packet. Its buffer flushes before the connect event.
      const queued = socket.sendBuffer.findIndex(packet =>
        packet.data[0] === action && packet.data[2] === tx.channel)
      if (queued === -1) {
        return
      }
      socket.sendBuffer.splice(queued, 1)
    }
    if (canWait) {
      socket.once('connect', send)
    }
  }
  async function timedOut(): Promise<never> {
    throw new GroupRequestTimeoutError(await timeoutMessage({serial, channel}))
  }
  send()
  return tx.promise
    .finally(() => socket.off('connect', send))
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
        if (error.code === groupTimeout || Date.now() >= deadline) {
          return timedOut()
        }
        if (action === 'group.kick') {
          throw new Error(translate('Device cannot get kicked from the group'))
        }
        throw new Error(Object.hasOwn(refusals, error.code) ? refusals[error.code] :
          'Device refused to join the group')
      }
      throw error
    })
}

export function inviteDevice(device: Device): Promise<Device> {
  if (isAutomated(device) || !device.usable) {
    return Promise.reject(new Error('Device is not usable'))
  }
  return request('group.invite', device)
}

export function kickDevice(device: Device, force = false): Promise<Device> {
  if (isAutomated(device) || (!force && !device.usable)) {
    return Promise.reject(new Error('Device is not usable'))
  }
  return request('group.kick', device)
}

// Use the API for explicit administrative release and popup cleanup, which can
// finish after the child window's socket has already disappeared.
export function releaseDevice(device: Device): Promise<void> {
  if (!device.owner?.reservationId || !device.channel) {
    return Promise.reject(new Error('Device ownership is unavailable'))
  }
  const query = new URLSearchParams({
    reservationId: device.owner.reservationId
    , deviceChannel: device.channel
  })
  return api.delete(`/api/v1/user/devices/${encodeURIComponent(device.serial)}?${query}`)
}
