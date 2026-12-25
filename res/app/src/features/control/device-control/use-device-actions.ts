import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useNavigate} from 'react-router'
import type {Control} from '@/core/control'
import {canStopAdbTunnel, matchesAdbReservation, useActiveAdbTunnels} from '@/core/devices/adb-tunnels'
import {canReleaseWithoutWorker, isAutomated} from '@/core/devices/enhance'
import {useUserDevices} from '@/core/devices/store'
import type {Device} from '@/core/devices/types'
import {kickDevice, releaseDevice} from '@/core/group'
import {translate} from '@/core/i18n'
import {currentUser} from '@/core/user'
import {releaseFromOwner} from '@/ui/kick-owner'
import {useStandalone} from '@/ui/modes'
import {notifyFailure} from '@/ui/notify'
import {rotateBy, rotationOf} from './device-commands'

export type Orientation = 'portrait' | 'landscape'

interface StreamRotation {
  angle: number | null
  revision: string | null
  ready: boolean
}

interface RotationRequest {
  control: Control
  revision: string
  timer: ReturnType<typeof setTimeout>
}

const ROTATION_SETTLE_MS = 400
const ROTATION_FRAME_TIMEOUT_MS = 5000

function isPortrait(rotation: number | null): boolean {
  return rotation === 0 || rotation === 180
}

function isLandscape(rotation: number | null): boolean {
  return rotation === 90 || rotation === 270
}

function orientationOf(rotation: number | null): Orientation | null {
  if (isPortrait(rotation)) {
    return 'portrait'
  }
  if (isLandscape(rotation)) {
    return 'landscape'
  }
  return null
}

export function useDeviceActions(device: Device, control: Control, streamRotation?: StreamRotation) {
  const navigate = useNavigate()
  const standalone = useStandalone()
  const {devices: groupDevices} = useUserDevices()
  const activeAdbReservations = useActiveAdbTunnels()
  const deviceRef = useRef(device)
  const groupDevicesRef = useRef(groupDevices)
  const [currentRotation, setCurrentRotation] = useState<Orientation>('portrait')
  const [rotationRequest, setRotationRequest] = useState<RotationRequest | null>(null)
  const activeRotation = useRef<RotationRequest | null>(null)
  const deviceRotation = rotationOf(device)
  const rotation = streamRotation ? streamRotation.angle : deviceRotation
  const streamReady = streamRotation?.ready
  const streamRevision = streamRotation?.revision
  const rotationDisabled = Boolean(streamRotation && (!streamReady || rotationRequest?.control === control))

  useLayoutEffect(() => {
    deviceRef.current = device
    groupDevicesRef.current = groupDevices
  })

  useEffect(() => {
    const orientation = orientationOf(deviceRotation)
    if (orientation) {
      setCurrentRotation(orientation)
    }
  }, [deviceRotation])

  const finishRotation = useCallback(() => {
    clearTimeout(activeRotation.current?.timer)
    activeRotation.current = null
    setRotationRequest(null)
  }, [])

  useEffect(() => {
    const request = activeRotation.current
    if (request && (request.control !== control ||
      (streamReady && streamRevision && streamRevision !== request.revision))) {
      finishRotation()
    }
  }, [control, finishRotation, streamReady, streamRevision])

  useEffect(() => () => {
    clearTimeout(activeRotation.current?.timer)
  }, [])

  // A release can finish after the control page is gone: navigating then would yank the user away
  // from wherever they went
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function beginRotation(changesAngle: boolean) {
    if (!streamRotation) {
      return true
    }
    if (rotationDisabled || activeRotation.current || !streamRevision) {
      return false
    }
    if (changesAngle) {
      const timer = setTimeout(finishRotation, ROTATION_FRAME_TIMEOUT_MS)
      const request = {control, revision: streamRevision, timer}
      activeRotation.current = request
      setRotationRequest(request)
    }
    return true
  }

  function tryToRotate(orientation: Orientation) {
    if (streamRotation) {
      const angle = orientation === 'portrait' ? 0 : 90
      if (beginRotation(angle !== streamRotation.angle)) {
        control.rotate(angle)
      }
      return
    }
    setCurrentRotation(orientation)
    if (orientation === 'portrait') {
      control.rotate(0)
      window.setTimeout(() => {
        if (isLandscape(rotationOf(deviceRef.current))) {
          setCurrentRotation('landscape')
        }
      }, ROTATION_SETTLE_MS)
    }
    else {
      control.rotate(90)
      window.setTimeout(() => {
        if (isPortrait(rotationOf(deviceRef.current))) {
          setCurrentRotation('portrait')
        }
      }, ROTATION_SETTLE_MS)
    }
  }

  function kick(target: Device) {
    const release = canReleaseWithoutWorker(target) ||
      canStopAdbTunnel(target, matchesAdbReservation(target, activeAdbReservations)) ?
      releaseDevice(target) : kickDevice(target)
    release.catch((error) => {
      notifyFailure(error, translate('Stop Using'))
    })
  }

  // An administrator on someone else's device: the owner loses it, so ask first
  function kickOwner(target: Device) {
    releaseFromOwner(target)
      .then((released) => {
        if (released && mounted.current && target.serial === deviceRef.current.serial) {
          // As after stopping one's own device: on to another device this user holds, if any
          const next = nextHeldDevice(target.serial)
          if (next) {
            controlDevice(next)
          }
          else {
            navigate('/devices')
          }
        }
      })
      .catch((error) => {
        notifyFailure(error, translate('Stop Using'))
      })
  }

  // Read when it is needed, after a dialog and a request: only a device this user still holds,
  // since opening any other one would ask for it
  function nextHeldDevice(serial: string): Device | undefined {
    return groupDevicesRef.current.find((candidate) => candidate.serial !== serial &&
      candidate.owner?.email === currentUser.email)
  }

  function controlDevice(target: Device) {
    navigate(`/control/${target.serial}`)
  }

  function stopUsing(target: Device) {
    if (control.readOnly && target.serial === device.serial && !canReleaseWithoutWorker(target) &&
        !canStopAdbTunnel(target, matchesAdbReservation(target, activeAdbReservations))) {
      return
    }
    if (target.adminAccess && !isAutomated(target) &&
        !canStopAdbTunnel(target, matchesAdbReservation(target, activeAdbReservations))) {
      kickOwner(target)
      return
    }
    if (target.serial !== device.serial) {
      kick(target)
      return
    }
    const next = nextHeldDevice(device.serial)
    if (next) {
      controlDevice(next)
      kick(target)
    }
    else {
      kick(target)
      navigate('/devices')
    }
  }

  return {
    groupDevices
    , activeAdbReservations
    , rotation
    , rotationDisabled
    , currentRotation: streamRotation ? orientationOf(rotation) : currentRotation
    , rotateBy: (delta: number) => {
      const source = streamRotation ? streamRotation.angle : rotationOf(deviceRef.current)
      if (source !== null && beginRotation(delta % 360 !== 0)) {
        rotateBy(control, source, delta, standalone)
      }
    }
    , tryToRotate
    , stopUsing
    , controlDevice
  }
}

export type DeviceActions = ReturnType<typeof useDeviceActions>
