/**
* Copyright © 2019 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

interface ClaimableDevice {
  owner?: {email?: string} | null
  restoreOwner?: {email?: string, expiresAt: number} | null
  group?: {id?: string | null} | null
  maintenance?: object | null
}

interface HoldableDevice extends ClaimableDevice {
  present: boolean
  ready: boolean
  status: number
  using?: boolean
  adminAccess?: boolean
  claimed?: boolean
  claimedByYou?: boolean
}

interface DeviceViewer {
  email: string
  privilege: string
  groups?: {subscribed?: string[]} | null
}

// Who is taking a device, as far as maintenance cares
interface MaintenanceTaker {
  email?: string
  privilege?: string
}

interface DeviceUtil {
  OWNER_CLAIM_TIMEOUT: number
  CRASH_RESTORE_WINDOW: number
  MAX_CRASH_RESTORES: number
  isOwnedByUser(device: HoldableDevice, user: DeviceViewer): boolean | null | undefined
  isAddable(device: HoldableDevice, user?: MaintenanceTaker, usage?: string | null): boolean
  maintenanceAllows(
    device: ClaimableDevice | null | undefined
  , user: MaintenanceTaker | null | undefined
  , usage?: string | null
  ): boolean
  isClaimLive(device: ClaimableDevice | null | undefined, now: number): boolean
  isClaimedForOther(device: ClaimableDevice | null | undefined, email: string, now: number): boolean
  isRestorable(
    device: ClaimableDevice
  , user: DeviceViewer | null | undefined
  , now: number
  ): user is DeviceViewer
}

var deviceutil: DeviceUtil = Object.create(null)

// How long a device is held for its owner once it disappears, long enough for a reboot to finish
deviceutil.OWNER_CLAIM_TIMEOUT = 120000

// How often a device is given back to the same user in this time after its worker ended without a
// goodbye. Something in the session may be what ends it, so then the session is cleaned up instead.
deviceutil.CRASH_RESTORE_WINDOW = 10 * 60 * 1000
deviceutil.MAX_CRASH_RESTORES = 3

deviceutil.isOwnedByUser = function(device: HoldableDevice, user: DeviceViewer) {
  return device.present &&
         device.ready &&
         device.owner &&
         (device.owner.email === user.email || user.privilege === 'admin') &&
         (device.using || device.adminAccess)
}

deviceutil.isAddable = function(
  device: HoldableDevice
, user?: MaintenanceTaker
, usage?: string | null
) {
  return device.present &&
         device.ready &&
         // Ready is not reset when adb loses the device, so it can still be set while the device is
         // offline or unauthorized, until the provider stops the worker
         device.status === 3 &&
         !device.using &&
         !device.owner &&
         // Held for whoever is coming back to it: ready and unowned, but not free, except to them
         (!device.claimed || Boolean(device.claimedByYou)) &&
         deviceutil.maintenanceAllows(device, user, usage)
}

// A device in maintenance is kept from everyone but an administrator taking it by hand. An
// automation or ADB reservation is refused even to them, since test runners often hold an
// administrator token, so that tests only get healthy devices. An administrator's own ADB key
// still works, as that is a person at a computer.
// Whoever holds the device when it is flagged keeps it until they release it, so their own
// re-invites (a reloaded control page, a reconnect, their ADB key) still go through.
deviceutil.maintenanceAllows = function(
  device: ClaimableDevice | null | undefined
, user: MaintenanceTaker | null | undefined
, usage?: string | null
) {
  if (!device || !device.maintenance) {
    return true
  }
  if (user && user.email && device.owner && device.owner.email === user.email) {
    return true
  }
  return Boolean(user && user.privilege === 'admin') && usage !== 'automation' && usage !== 'adb'
}

// The half of a claim that can be judged from the device row alone, without loading the user it
// names. A claim that fails this can never be honoured, so it is not holding the device either.
deviceutil.isClaimLive = function(device: ClaimableDevice | null | undefined, now: number) {
  var claim = device && device.restoreOwner

  if (!claim) {
    return false
  }

  // Someone won the race to take the device while it was coming back
  if (device!.owner) {
    return false
  }

  // Negated so that a missing or unparseable expiresAt refuses rather than restores
  if (!(claim.expiresAt > now)) {
    return false
  }

  // The device can be moved out of its group, and its group dropped, while it is away
  return Boolean(device!.group && device!.group.id)
}

// A live claim for anyone but `email` keeps the device from them, whoever they are.
deviceutil.isClaimedForOther = function(
  device: ClaimableDevice | null | undefined
, email: string
, now: number
) {
  return deviceutil.isClaimLive(device, now) && device!.restoreOwner!.email !== email
}

// A device that leaves while someone is using it is usually rebooting, so the processor records a
// claim on the row. The claim is only honoured if it would still be allowed as a fresh request.
deviceutil.isRestorable = function(
  device: ClaimableDevice
, user: DeviceViewer | null | undefined
, now: number
): user is DeviceViewer {
  if (!user || !deviceutil.isClaimLive(device, now)) {
    return false
  }

  var subscribed = user.groups && user.groups.subscribed || []

  return subscribed.indexOf(device.group!.id!) >= 0
}

namespace deviceutil {
  export type Claimable = ClaimableDevice
  export type Holdable = HoldableDevice
  export type Viewer = DeviceViewer
  export type Taker = MaintenanceTaker
}

export default deviceutil
