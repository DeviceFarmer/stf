import type {Device} from '@/core/devices/types'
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
