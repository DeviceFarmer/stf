import {useMemo, useState} from 'react'
import {createControl, type Control} from '@/core/control'
import {canReleaseWithoutWorker, isAutomated} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {inviteDevice, kickDevice, releaseDevice} from '@/core/group'
import {translate} from '@/core/i18n'
import {setSetting} from '@/core/settings'
import {notifyFailure} from '@/ui/notify'

export interface DeviceSessions {

  /** The devices that are being taken or released. */
  pending: string[]
  onUse: (device: Device) => void
  onStop: (device: Device) => void
}

/** Takes and releases devices. Whether one is in use comes from the device itself. */
export function useDeviceSessions(): DeviceSessions {
  const [pending, setPending] = useState<string[]>([])

  function run({serial}: Device, title: string, request: () => Promise<unknown>) {
    if (pending.includes(serial)) {
      return
    }
    setPending((current) => [...current, serial])
    request()
      .catch((error) => notifyFailure(error, title))
      .finally(() => setPending((current) => current.filter((other) => other !== serial)))
  }

  return {
    pending
    , onUse: (device) => run(device, translate('Error'), () => inviteDevice(device)
      .then(() => setSetting('lastUsedDevice', device.serial)))
    , onStop: (device) => run(device, translate('Stop Using'), () => (
      canReleaseWithoutWorker(device) ? releaseDevice(device) : kickDevice(device)))
  }
}

/** Sends commands to a device, for as long as the user has it. */
export function useDeviceControl(device: Device): Control {
  const readOnly = !device.using || isAutomated(device)

  // Every update of a device is a new object, but only another worker needs a new control
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => createControl(device, device.channel, () => readOnly), [device.serial, device.channel, readOnly])
}
