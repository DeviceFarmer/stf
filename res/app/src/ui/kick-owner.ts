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
  if (!target.owner.reservationId || !target.channel) {
    // Only an owner recorded before reservations existed lacks one: nothing to fence with
    await kickDevice(target, true)
    return true
  }
  try {
    await releaseDevice(target)
    return true
  }
  catch (error) {
    // 409: another reservation holds it now; 403: nobody, or a user the admin cannot release from
    if (error instanceof ApiError && (error.status === 403 ||
        (error.status === 409 && error.data?.description === 'Device reservation changed'))) {
      throw new Error(translate('The device changed hands while you were confirming. Nothing was released.'))
    }
    throw error
  }
}
