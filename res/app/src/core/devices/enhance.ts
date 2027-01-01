import {appState} from '../app-state'
import {gettext, translate} from '../i18n'
import type {Device, DeviceState} from './types'
import {deviceImageUrl} from '../../../../../lib/util/device-image-paths'

const stateActions: Record<DeviceState, string> = {
  absent: gettext('Disconnected')
  , present: gettext('Connected')
  , offline: gettext('Offline')
  , unauthorized: gettext('Unauthorized')
  , preparing: gettext('Preparing')
  , using: gettext('Stop Using')
  , busy: gettext('Busy')
  , available: gettext('Use')
  , automation: gettext('Automated')
  , maintenance: gettext('Maintenance')
}

const statePassives: Record<DeviceState, string> = {
  absent: gettext('Disconnected')
  , present: gettext('Connected')
  , offline: gettext('Offline')
  , unauthorized: gettext('Unauthorized')
  , preparing: gettext('Preparing')
  , using: gettext('Using')
  , busy: gettext('Busy')
  , available: gettext('Available')
  , automation: gettext('Automated')
  , maintenance: gettext('Maintenance')
}

export const likelyLeaveReasons: Record<string, string> = {
  ungroup_request: gettext('You (or someone else) kicked the device.')
  , owner_change: gettext('Someone stole your device.')
  , automatic_timeout: gettext('Device was kicked by automatic timeout.')
  , device_absent: gettext('Device is not present anymore for some reason.')
  , status_change: gettext('Device is present but offline.')
}

export const batteryHealths: Record<string, string> = {
  cold: gettext('Cold')
  , good: gettext('Good')
  , dead: gettext('Dead')
  , over_voltage: gettext('Over Voltage')
  , overheat: gettext('Overheat')
  , unspecified_failure: gettext('Unspecified Failure')
}

export const batterySources: Record<string, string> = {
  ac: gettext('AC')
  , usb: gettext('USB')
  , wireless: gettext('Wireless')
}

export const batteryStatuses: Record<string, string> = {
  charging: gettext('Charging')
  , discharging: gettext('Discharging')
  , full: gettext('Full')
  , not_charging: gettext('Not Charging')
}

export const displayDensities: Record<string, string> = {
  '0.5': 'LDPI'
  , '1': 'MDPI'
  , '1.5': 'HDPI'
  , '2': 'XHDPI'
  , '3': 'XXHDPI'
  , '4': 'XXXHDPI'
}

export const networkTypes: Record<string, string> = {
  bluetooth: gettext('Bluetooth')
  , dummy: gettext('Dummy')
  , ethernet: gettext('Ethernet')
  , mobile: gettext('Mobile')
  , mobile_dun: gettext('Mobile DUN')
  , mobile_hipri: gettext('Mobile High Priority')
  , mobile_mms: gettext('Mobile MMS')
  , mobile_supl: gettext('Mobile SUPL')
  , wifi: gettext('Wi-Fi')
  , wimax: gettext('WiMAX')
}

export const networkServiceStates: Record<string, string> = {
  emergency_only: gettext('Emergency Calls Only')
  , in_service: gettext('In Service')
  , out_of_service: gettext('Out of Service')
  , power_off: gettext('Radio Off')
}

export function statusNameAction(state: string): string {
  return translate(stateActions[state as DeviceState] || gettext('Unknown'))
}

export function statusNamePassive(state: string): string {
  return translate(statePassives[state as DeviceState] || gettext('Unknown'))
}

/** Whether the device or its worker ended the session, and not somebody. */
export function leftByItself(reason?: string): boolean {
  return reason === 'device_absent' || reason === 'status_change'
}

export function likelyLeaveReason(reason?: string): string {
  return translate((reason && likelyLeaveReasons[reason]) || gettext('Unknown reason.'))
}

export function humanizedBool(value: unknown): string {
  if (value === true) {
    return translate(gettext('Yes'))
  }
  if (value === false) {
    return translate(gettext('No'))
  }
  return '-'
}

function lookup(table: Record<string, string>, key?: string | null): string {
  return key && table[key] ? translate(table[key]) : '-'
}

export function isAutomated(device: Pick<Device, 'owner' | 'usage'>): boolean {
  return Boolean(device.owner && device.usage === 'automation')
}

/** Held by the current user, or by someone else for an administrator, who may still control it. */
export function hasControlAccess(device: Pick<Device, 'using' | 'adminAccess'>): boolean {
  return Boolean(device.using || device.adminAccess)
}

/** Kept for the current user while the device or its worker restarts: nobody has it meanwhile. */
export function isClaimedByYou(device: Device, now = Date.now()): boolean {
  return Boolean(device.claimedByYou && !device.owner &&
    typeof device.claimExpiresAt === 'number' && device.claimExpiresAt > now)
}

/**
 * Held by or kept for the current user while its next worker starts. It cannot be controlled then,
 * but the API still releases it.
 */
export function canReleaseWithoutWorker(device: Device): boolean {
  return isClaimedByYou(device) || Boolean(device.present && device.ready && device.status === 4 &&
    device.platform !== 'iOS' && !isAutomated(device) && device.channel &&
    device.owner?.reservationId && device.owner.email === appState.user?.email)
}

export function canViewDevice(device: Device): boolean {
  return Boolean(device.present && device.status === 3 && device.ready &&
    (hasControlAccess(device) || isAutomated(device)))
}

/** Kept for someone else after a reboot: nobody else may take it until the claim expires. */
export function isClaimedForOther(device: Device, now = Date.now()): boolean {
  return Boolean(device.claimed && !device.claimedByYou &&
    typeof device.claimExpiresAt === 'number' && device.claimExpiresAt > now)
}

/** Flagged by an administrator: only an administrator may take it, and only by hand. */
export function isInMaintenance(device: Pick<Device, 'maintenance'>): boolean {
  return Boolean(device.maintenance)
}

/** A device in maintenance that the current user may not take. */
export function isKeptForMaintenance(device: Pick<Device, 'maintenance'>): boolean {
  return isInMaintenance(device) && appState.user?.privilege !== 'admin'
}

/**
 * Whether adb reaches the device over the network. The serial is then an address, such as
 * 192.168.1.123:5555, or the mDNS name of a device with wireless debugging.
 */
export function isNetworkSerial(serial: string): boolean {
  return serial.includes(':') || /\._adb(-tls-connect)?\._tcp\.?$/.test(serial)
}

export function computeState(device: Device): DeviceState {
  if (!device.present) {
    return 'absent'
  }
  switch (device.status) {
    case 1:
      return 'offline'
    case 2:
      return 'unauthorized'
    case 3:
      if (!device.ready) {
        return 'preparing'
      }
      if (isAutomated(device)) {
        return 'automation'
      }
      if (device.using) {
        return 'using'
      }
      if (device.owner || isClaimedForOther(device)) {
        return 'busy'
      }
      // Whoever holds a flagged device keeps it, so this only shows once it is free
      return isInMaintenance(device) ? 'maintenance' : 'available'
    default:
      return 'present'
  }
}

/** Whether STF has no working connection to the device, and isn't making one either. */
export function isUnreachable({state}: Pick<Device, 'state'>): boolean {
  return state === 'absent' || state === 'offline' || state === 'unauthorized'
}

export function userProfileUrl(email?: string): string | undefined {
  if (!email) {
    return undefined
  }
  const template = appState.config.userProfileUrl
  if (template) {
    return template.indexOf('{user}') !== -1 ?
      template.replace('{user}', email) :
      template + email
  }
  if (email.indexOf('@') !== -1) {
    return `mailto:${email}`
  }
  return `/#/user/${email}`
}

export function setDeviceImage(device: Device): void {
  device.enhancedImage120 = deviceImageUrl(device.image, 'icon/x120', device)
  device.enhancedImage24 = deviceImageUrl(device.image, 'icon/x24', device)
}

export function enhanceDevice(device: Device): Device {
  const online = Boolean(device.present && device.status === 3 && device.ready)
  device.usable = online && Boolean(device.owner ? device.using :
    !isClaimedForOther(device) && !isKeptForMaintenance(device))

  if (!device.usable || !device.owner) {
    device.using = false
  }
  if (!online || !device.owner || device.using) {
    device.adminAccess = false
  }

  device.state = computeState(device)
  device.enhancedName = device.marketName || device.name || device.model || device.serial ||
    'Unknown'
  device.enhancedModel = device.model || 'Unknown'
  setDeviceImage(device)
  device.enhancedStateAction = statusNameAction(device.state)
  device.enhancedStatePassive = statusNamePassive(device.state)

  if (device.battery) {
    device.enhancedBatteryPercentage =
      `${device.battery.level / device.battery.scale * 100}%`
    device.enhancedBatteryHealth = lookup(batteryHealths, device.battery.health)
    device.enhancedBatterySource = lookup(batterySources, device.battery.source)
    device.enhancedBatteryStatus = lookup(batteryStatuses, device.battery.status)
    device.enhancedBatteryTemp = `${device.battery.temp}°C`
  }
  else if (device.ios?.battery) {
    device.enhancedBatteryPercentage = `${device.ios.battery.level}%`
  }

  if (device.owner) {
    device.enhancedUserProfileUrl = userProfileUrl(device.owner.email)
    device.enhancedUserName = device.owner.name || 'No name'
  }

  device.enhancedGroupOwnerProfileUrl = userProfileUrl(device.group?.owner?.email)

  return device
}
