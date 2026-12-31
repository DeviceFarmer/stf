import {useState} from 'react'
import sortBy from 'lodash/sortBy'
import type {FrameBox, FrameBoxes} from '@/components/composite/workspace/frame-box'
import {screenInches} from '@/core/devices/display'
import type {Device} from '@/core/devices/types'
import type {CameraChoice} from '@/core/device-bodies/camera'
import {fittingBody, frameLayout, type FrameSize} from './device-body'

interface FramePlace {
  x: number
  y: number
  scale: number

  /** Chosen instead of the one that fits the device. */
  body?: string | null

  /** Chosen instead of the first color of the body. */
  color?: string | null

  /** Drawn on the generic Android body. The ones of the library have their own. */
  camera?: CameraChoice | null
}

export interface DeviceFrameState {
  box: FrameBox
  scale: number

  /** The chosen body, or null for the one that fits the device by itself. */
  body: string | null
  color: string | null
  camera: CameraChoice | null

  /** The size at 100%, which is the real size of the device next to the others. */
  original: FrameSize
}

export const minScale = 0.25

// Enough for the resolution of the sharpest screens
export const maxScale = 10

// An inch in CSS
export const pixelsPerInch = 96

// For a device that doesn't tell
const fallbackScreen = {width: 1080, height: 2340}
const fallbackInches = 6
const gap = 80

// The first one is clear of its own title
const start = {x: 80, y: 96}

/** How large the screen is at 100%, while the device is upright. */
export function screenSize(device: Device): FrameSize {
  const {display} = device
  const panel = display?.width && display.height ? display : fallbackScreen
  const inches = screenInches(device) ?? fallbackInches
  const ratio = inches * pixelsPerInch / Math.hypot(panel.width, panel.height)
  return {width: Math.round(panel.width * ratio), height: Math.round(panel.height * ratio)}
}

/** The size of a device at 100%, the way it is turned now. */
export function originalSize(device: Device, body: string | null = null): FrameSize {
  const {width, height} = frameLayout(body ?? fittingBody(device), screenSize(device), device.display?.rotation)
  return {width, height}
}

/** The scale at which every pixel of the device is one of the canvas. */
export function resolutionScale(device: Device): number | undefined {
  const {display} = device
  return display?.width && display.height ? display.width / screenSize(device).width : undefined
}

/** Puts new devices to the right of the others, first the ones that can be used. */
function placeNew(devices: Device[], places: Record<string, FramePlace>): Record<string, FramePlace> {
  const added = sortBy(devices.filter(({serial}) => !places[serial]), ({using, present}) => {
    if (using) {
      return 0
    }
    return present ? 1 : 2
  })
  if (!added.length) {
    return places
  }
  const next = {...places}
  let x = devices.reduce((right, device) => {
    const place = places[device.serial]
    return place ? Math.max(right, place.x + originalSize(device, place.body).width * place.scale + gap) : right
  }, start.x)
  for (const device of added) {
    next[device.serial] = {x: Math.round(x), y: start.y, scale: 1}
    x += originalSize(device).width + gap
  }
  return next
}

/** Where the frame of every device is, and how large. Turning a device keeps its scale. */
// TODO: Sync with the backend, along with the order and the visibility.
export function useCanvasFrames(devices: Device[]) {
  const [places, setPlaces] = useState<Record<string, FramePlace>>({})
  const placed = placeNew(devices, places)
  if (placed !== places) {
    setPlaces(placed)
  }

  function frameOf(device: Device): DeviceFrameState {
    const {x, y, scale, body = null, color = null, camera = null} = placed[device.serial]!
    const original = originalSize(device, body)
    const box = {x, y, width: original.width * scale, height: original.height * scale}
    return {box, scale, body, color, camera, original}
  }

  function setBoxes(boxes: FrameBoxes) {
    const changed = devices.flatMap((device) => {
      const box = boxes[device.serial]
      const place = placed[device.serial]
      const scale = box && box.width / originalSize(device, place?.body).width
      return box ? [[device.serial, {...place, x: box.x, y: box.y, scale}]] : []
    })
    setPlaces((current) => ({...current, ...Object.fromEntries(changed)}))
  }

  /** Gives a device another body around the same screen, or with null the one that fits it. */
  function setBody(serial: string, body: string | null) {
    setPlaces((current) => ({...current, [serial]: {...current[serial]!, body, color: null}}))
  }

  function setColor(serial: string, color: string) {
    setPlaces((current) => ({...current, [serial]: {...current[serial]!, color}}))
  }

  function setCamera(serial: string, camera: CameraChoice | null) {
    setPlaces((current) => ({...current, [serial]: {...current[serial]!, camera}}))
  }

  return {frameOf, setBoxes, setBody, setColor, setCamera}
}
