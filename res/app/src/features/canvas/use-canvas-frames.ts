import {useState} from 'react'
import sortBy from 'lodash/sortBy'
import type {FrameBox, FrameBoxes} from '@/components/composite/workspace/frame-box'
import {isIpad} from '@/core/devices/ipad'
import type {Device} from '@/core/devices/types'

interface FramePlace {
  x: number
  y: number
  scale: number
}

export interface FrameSize {
  width: number
  height: number
}

export interface DeviceFrameState {
  box: FrameBox
  scale: number

  /** The size at 100%. */
  original: FrameSize
}

export const minScale = 0.25
export const maxScale = 4

// The longer side of a screen at 100%
const screenLength = 640
const fallbackScreen = {width: 1080, height: 2340}
const gap = 80

// The first one is clear of its own title
const start = {x: 80, y: 96}

/** How far the body of the device reaches past its screen, as DeviceChassis and DeviceScreen draw it. */
export function bezelOf(device: Device): number {
  if (device.platform !== 'iOS') {
    return 7
  }
  return isIpad(device) ? 16 : 10
}

/** The size of a device at 100%, the way it is turned now. */
export function originalSize(device: Device): FrameSize {
  const {display} = device
  const panel = display?.width && display.height ? display : fallbackScreen
  const turned = display?.rotation === 90 || display?.rotation === 270
  const ratio = screenLength / Math.max(panel.width, panel.height)
  const bezel = 2 * bezelOf(device)
  const width = Math.round(panel.width * ratio) + bezel
  const height = Math.round(panel.height * ratio) + bezel
  return turned ? {width: height, height: width} : {width, height}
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
    return place ? Math.max(right, place.x + originalSize(device).width * place.scale + gap) : right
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
    const {x, y, scale} = placed[device.serial]!
    const original = originalSize(device)
    return {box: {x, y, width: original.width * scale, height: original.height * scale}, scale, original}
  }

  function setBoxes(boxes: FrameBoxes) {
    const changed = devices.flatMap((device) => {
      const box = boxes[device.serial]
      return box ? [[device.serial, {x: box.x, y: box.y, scale: box.width / originalSize(device).width}]] : []
    })
    setPlaces((current) => ({...current, ...Object.fromEntries(changed)}))
  }

  return {frameOf, setBoxes}
}
