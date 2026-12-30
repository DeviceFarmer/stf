import {useMemo, type MouseEvent} from 'react'
import {useNavigate} from 'react-router'
import {canStopAdbTunnel} from '@/core/devices/adb-tunnels'
import type {Device} from '@/core/devices/types'
import {canReleaseWithoutWorker, isAutomated} from '@/core/devices/enhance'
import {GroupRequestTimeoutError, inviteDevice, kickDevice, releaseDevice} from '@/core/group'
import {currentUser} from '@/core/user'
import {useTranslation} from '@/core/i18n'
import {useAdminMode} from '@/ui/modes'
import {notifyFailure} from '@/ui/notify'
import {releaseFromOwner} from '@/ui/kick-owner'
import {confirmReleaseReservation} from '@/ui/release-reservation'
import {openStandalone} from './standalone'

export interface DeviceActions {
  adminMode: boolean
  open: (event: MouseEvent, device: Device) => Promise<void> | undefined
  status: (event: MouseEvent, device: Device, adbActive?: boolean) => Promise<void> | undefined
  stop: (device: Device, adbActive?: boolean) => Promise<void>
}

export function controlHref(device: Device): string {
  return `#/control/${device.serial}${isAutomated(device) ? '?mode=watch' : ''}`
}

export function canStartUsing(device: Device): boolean {
  return Boolean(device.usable && !device.using && !isAutomated(device))
}

export function canStopAutomation(device: Device): boolean {
  return currentUser.privilege === 'admin' && !device.automationLeaseId &&
    device.state === 'automation' && isAutomated(device)
}

/** Kept for the current user until its next worker is ready. From then on they can take it with Use. */
export function canStopKept(device: Device): boolean {
  return canReleaseWithoutWorker(device) && !canStartUsing(device)
}

export function useDeviceActions(): DeviceActions {
  const navigate = useNavigate()
  const {t} = useTranslation()
  const [showAdminActions] = useAdminMode()
  const adminMode = showAdminActions && currentUser.privilege === 'admin'

  return useMemo(() => {
    function fail(error: unknown) {
      notifyFailure(error, t('Error'))
    }

    function kick(device: Device, force = false): Promise<void> {
      return kickDevice(device, force)
        .then(() => undefined)
        .catch((error) => fail(error instanceof GroupRequestTimeoutError ?
          error : t('Device cannot get kicked from the group')))
    }

    // Someone else's device: only an administrator gets here, and the owner loses it
    function kickOwner(device: Device): Promise<void> {
      return releaseFromOwner(device)
        .then(() => undefined)
        .catch(fail)
    }

    async function stopAutomation(device: Device): Promise<void> {
      if (!canStopAutomation(device)) {
        return
      }
      const target = {...device, owner: device.owner ? {...device.owner} : null}
      try {
        if (await confirmReleaseReservation()) {
          await releaseDevice(target)
        }
      }
      catch (error) {
        fail(error)
      }
    }

    function invite(device: Device): Promise<void> {
      return inviteDevice(device)
        .then(() => undefined)
        .catch(fail)
    }

    function startUsing(device: Device): Promise<void> {
      return inviteDevice(device)
        .then(() => {
          navigate(`/control/${device.serial}`)
        })
        .catch(fail)
    }

    function modified(event: MouseEvent, device: Device): Promise<void> | undefined {
      if (device.state !== 'available') {
        return undefined
      }
      if (event.altKey) {
        event.preventDefault()
        return invite(device)
      }
      if (event.shiftKey) {
        event.preventDefault()
        openStandalone(device)
        return Promise.resolve()
      }
      return undefined
    }

    return {
      adminMode
      , open(event, device) {
        if (isAutomated(device)) {
          if (event.shiftKey && !event.metaKey && !event.ctrlKey && event.button === 0) {
            event.preventDefault()
            openStandalone(device)
          }
          else if (!event.metaKey && !event.ctrlKey && event.button === 0) {
            event.preventDefault()
            navigate(controlHref(device).slice(1))
          }
          return undefined
        }
        const handled = modified(event, device)
        if (handled || event.metaKey || event.ctrlKey || event.button !== 0) {
          return handled
        }
        if (canStartUsing(device)) {
          event.preventDefault()
          return startUsing(device)
        }
        return undefined
      }
      , status(event, device, adbActive = false) {
        if (canStopAdbTunnel(device, adbActive) || canStopKept(device)) {
          event.preventDefault()
          return releaseDevice(device).catch(fail)
        }
        if (isAutomated(device)) {
          event.preventDefault()
          if (event.shiftKey) {
            openStandalone(device)
          }
          else if (canStopAutomation(device)) {
            return stopAutomation(device)
          }
          else {
            navigate(controlHref(device).slice(1))
          }
          return undefined
        }
        const handled = modified(event, device)
        if (handled) {
          return handled
        }
        // A device kept for someone after a reboot is Busy with no owner: nothing to kick
        if (adminMode && device.state === 'busy' && device.owner) {
          return kickOwner(device)
        }
        if (device.using) {
          return kick(device)
        }
        if (canStartUsing(device)) {
          return startUsing(device)
        }
        return undefined
      }
      , stop(device, adbActive = false) {
        if (canStopAdbTunnel(device, adbActive)) {
          return releaseDevice(device).catch(fail)
        }
        if (canStopAutomation(device)) {
          return stopAutomation(device)
        }
        return device.adminAccess && !isAutomated(device) ? kickOwner(device) : kick(device)
      }
    }
  }, [navigate, t, adminMode])
}
