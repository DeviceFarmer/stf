import {ApiError} from '@/core/api'
import type {Device} from '@/core/devices/types'
import {kickDevice, releaseDevice} from '@/core/group'
import {translate} from '@/core/i18n'
import {openConfirm} from './modals'

/** An administrator taking someone else's device away from them: ask first. */
export function confirmKickOwner(device: Pick<Device, 'owner'>): Promise<boolean> {
  return openConfirm({
    title: translate('Stop Using')
    , message: translate('{{user}} is using this device. Release it from them?'
      , {user: device.owner?.name || device.owner?.email || translate('Another user')})
    , confirmLabel: translate('Release device')
    , danger: true
  })
}

/**
 * Asks, then releases exactly the reservation the question named. The device can change hands
 * while the dialog is open, and a plain kick goes by serial, so the release is fenced by the
 * reservation and the channel instead: the server refuses it if either changed. Resolves to
 * whether the device was released.
 */
export async function releaseFromOwner(device: Device): Promise<boolean> {
  // What the dialog shows is what gets released, whatever the device says by the time it closes
  const target = {...device, owner: device.owner ? {...device.owner} : null}
  if (!target.owner || !await confirmKickOwner(target)) {
    return false
  }
  if (!target.owner.reservationId) {
    // Only an owner recorded before reservations existed lacks one: nothing to fence with
    await kickDevice(target, true)
    return true
  }
  if (!target.channel) {
    // The API fences on the reservation and the channel together, and refuses one without the
    // other: without a worker channel there is nothing that could be released safely
    throw new Error(translate('The device can\'t be released right now.'))
  }
  try {
    await releaseDevice(target)
    return true
  }
  catch (error) {
    if (error instanceof ApiError) {
      // Another reservation holds it now
      if (error.status === 409 && error.data?.description === 'Device reservation changed') {
        throw new Error(translate('The device changed hands while you were confirming. Nothing was released.'))
      }
      // Nobody holds it any more, or it is offline or not ready
      if (error.status === 403) {
        throw new Error(translate('The device can\'t be released right now.'))
      }
    }
    throw error
  }
}
