import {emit, getSocket} from './socket'
import {api} from './api'
import {appState} from './app-state'
import {createTransaction, TransactionError} from './transaction'
import {translateFor} from './devices/ipad'
import type {Device} from './devices/types'
import {isAutomated, isClaimedByYou, leftByItself} from './devices/enhance'
import {gettext, translate} from './i18n'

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

function request(
  action: 'group.invite' | 'group.kick', device: Device, signal?: AbortSignal
): Promise<Device> {
  const tx = createTransaction(device)
  const cancel = () => tx.cancel('Invite cancelled')
  signal?.addEventListener('abort', cancel, {once: true})
  emit(action, device.channel, tx.channel, {
    requirements: {
      serial: {
        value: device.serial
        , match: 'exact'
      }
    }
  })
  return tx.promise
    .then((result) => action === 'group.invite' && result.body?.owner ?
      {...result.device, owner: result.body.owner} : result.device)
    .catch((error) => {
      if (error instanceof TransactionError) {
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
  return request('group.invite', device, signal)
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
  const deviceReleased = ({serial}: {serial: string}) => {
    if (serial === device.serial) {
      released()
    }
  }
  // An older websocket unit only sends this, and not after it reported the device absent
  const deviceChange = ({data}: {data: Partial<Device>}) => {
    if (data.serial === device.serial && data.owner === null && data.likelyLeaveReason &&
        !leftByItself(data.likelyLeaveReason)) {
      released()
    }
  }
  socket.on('device.released', deviceReleased)
  socket.on('device.change', deviceChange)
  let timer: ReturnType<typeof setTimeout> | undefined
  return request('group.kick', device)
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
