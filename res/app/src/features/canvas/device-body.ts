import {libraryBody} from '@/core/device-bodies/bodies'
import {bodyLayout} from '@/core/device-bodies/layout'
import {matchBody} from '@/core/device-bodies/match'
import type {Device} from '@/core/devices/types'
import {genericBodyOf, type GenericBody} from '../control/device-control/DeviceChassis'

export interface FrameSize {
  width: number
  height: number
}

// How far each generic body reaches past the screen, as DeviceChassis and DeviceScreen draw it
export const bezels: Record<GenericBody, number> = {android: 7, iphone: 10, ipad: 16}

/** The body that the device gets by itself: from the library, or else a generic one of its kind. */
export function fittingBody(device: Device): string {
  return matchBody(device)?.id ?? genericBodyOf(device)
}

/** The size of a body around a screen, which is given for the upright device. */
export function frameLayout(body: string, screen: FrameSize, rotation = 0): FrameSize {
  const fromLibrary = libraryBody(body)
  if (fromLibrary) {
    return bodyLayout(fromLibrary, screen, rotation)
  }
  const bezel = 2 * bezels[body as GenericBody]
  const width = screen.width + bezel
  const height = screen.height + bezel
  return rotation % 180 ? {width: height, height: width} : {width, height}
}
