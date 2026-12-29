import {useEffect, useEffectEvent, useRef} from 'react'
import {leftByItself} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {currentUser} from '@/core/user'

interface RebootRestoreOptions {
  device: Device | undefined
  // The device as it was when this page joined it
  joined: Device | null
  // Reservation from the last accepted Use, if it was a manual session
  acceptedManual: {reservationId: string} | null
  lost: boolean
  watching: boolean
  reconnecting: boolean
  automated: boolean
  // Rejoins the device without reporting a failure; false when it did not even try, which then
  // does not count as this restore's attempt
  reconnect: () => boolean
}

// Rejoins the device after "Restart and Keep Device": once the reboot is over and the processor
// gives the device back to this user, the page invites it again on the new worker channel.
export function useRebootRestore({
  device, joined, acceptedManual, lost, watching, reconnecting, automated, reconnect
}: RebootRestoreOptions) {
  const autoReconnect = useEffectEvent(reconnect)
  const lostToDeparture = useRef(false)
  const freeWindowExpired = useRef(false)
  const attemptedRestore = useRef<string | null>(null)

  const hasDevice = Boolean(device)
  const devicePresent = Boolean(device?.present)
  const deviceStatus = device?.status
  const deviceReady = Boolean(device?.ready)
  const deviceChannel = device?.channel
  const deviceUsable = Boolean(device?.usable)
  const deviceUsing = Boolean(device?.using)
  const deviceClaimed = Boolean(device?.claimed)
  const deviceClaimedByYou = Boolean(device?.claimedByYou)
  const hasOwner = Boolean(device?.owner)
  const ownerEmail = device?.owner?.email
  const ownerReservationId = device?.owner?.reservationId
  const leaveReason = device?.likelyLeaveReason

  useEffect(() => {
    if (!lost) {
      lostToDeparture.current = false
      freeWindowExpired.current = false
      if (reconnecting) {
        return undefined
      }
      if (!joined || !hasDevice || watching || !deviceUsable || automated ||
          !deviceUsing || ownerEmail !== currentUser.email) {
        attemptedRestore.current = null
        return undefined
      }
      // If a background tab coalesced the whole reboot via requestAnimationFrame, lost never
      // became true; rebind when the worker channel or reboot reservation changed underneath us.
      const channelReplaced = Boolean(deviceChannel && deviceChannel !== joined.channel)
      // leaveReason can still tell that the device left here: the websocket sends none when it
      // returns to the same owner (see its JoinGroupMessage handler).
      const reservationReplacedAfterAbsence = Boolean(
        acceptedManual && ownerReservationId &&
        acceptedManual.reservationId !== ownerReservationId &&
        leftByItself(leaveReason)
      )
      if (channelReplaced || reservationReplacedAfterAbsence) {
        const key = `${deviceChannel}:${ownerReservationId || 'owner'}`
        if (attemptedRestore.current !== key && autoReconnect()) {
          attemptedRestore.current = key
        }
      }
      else {
        attemptedRestore.current = null
      }
      return undefined
    }
    if (hasDevice) {
      const unavailable = !devicePresent || deviceStatus !== 3 || !deviceReady
      if (unavailable) {
        // A second outage invalidates an in-flight restore even on the same worker.
        attemptedRestore.current = null
      }
      if (unavailable || deviceClaimedByYou) {
        freeWindowExpired.current = false
        lostToDeparture.current = true
      }
      else if (!freeWindowExpired.current &&
          (leftByItself(leaveReason) || Boolean(joined && deviceChannel !== joined.channel))) {
        lostToDeparture.current = true
      }
    }
    if (!lostToDeparture.current || !joined || !hasDevice || watching || reconnecting ||
        !deviceUsable || automated) {
      return undefined
    }
    // Rejoin automatically when the processor restores ownership to this user after a reboot,
    // or fall back to claiming it directly if a reboot claim for this user stays unfulfilled.
    if (deviceUsing && ownerEmail === currentUser.email) {
      const key = `${deviceChannel}:${ownerReservationId || 'owner'}`
      if (attemptedRestore.current !== key && autoReconnect()) {
        attemptedRestore.current = key
      }
      return undefined
    }
    if (deviceClaimedByYou && !hasOwner) {
      const key = `${deviceChannel}:claim`
      if (attemptedRestore.current !== key) {
        const timer = setTimeout(() => {
          if (autoReconnect()) {
            attemptedRestore.current = key
          }
        }, 1500)
        return () => clearTimeout(timer)
      }
      return undefined
    }
    if (!hasOwner && !deviceClaimed) {
      // Returned free with no claim: after the restore window passes, do not treat a later
      // manual session opened in another tab as a reboot restore for this one. While hidden,
      // DeviceTracker pauses requestAnimationFrame flushes, so wait until visible to expire.
      let timer: ReturnType<typeof setTimeout> | null = null
      const startTimer = () => {
        if (timer !== null || document.visibilityState === 'hidden') {
          return
        }
        timer = setTimeout(() => {
          freeWindowExpired.current = true
          lostToDeparture.current = false
        }, 5000)
      }
      const onVisibilityChange = () => {
        if (document.visibilityState === 'hidden') {
          if (timer !== null) {
            clearTimeout(timer)
            timer = null
          }
        }
        else {
          startTimer()
        }
      }
      startTimer()
      document.addEventListener('visibilitychange', onVisibilityChange)
      return () => {
        if (timer !== null) {
          clearTimeout(timer)
        }
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
    return undefined
  }, [
    lost
    , joined
    , acceptedManual
    , hasDevice
    , watching
    , reconnecting
    , automated
    , devicePresent
    , deviceStatus
    , deviceReady
    , deviceChannel
    , deviceUsable
    , deviceUsing
    , deviceClaimed
    , deviceClaimedByYou
    , hasOwner
    , ownerEmail
    , ownerReservationId
    , leaveReason
  ])
}
