import {isIpad} from './ipad'
import type {Device} from './types'

const isSize = (inches?: number): inches is number => (
  typeof inches === 'number' && Number.isFinite(inches) && inches > 0)

/** The diagonal of the screen that the device reports. */
export function reportedInches(display?: Device['display']): number | undefined {
  return [display?.inches, display?.size].find(isSize)
}

/** The pixels per inch of an iPhone or iPad, which don't report it. Apple uses few of them. */
function applePixelsPerInch(device: Device, longSide: number): number {
  if (isIpad(device)) {
    // Of the ones with a resolution of its own, only the iPad mini is denser
    return longSide === 2266 ? 326 : 264
  }
  return longSide <= 1792 ? 326 : 460
}

/** The diagonal of the screen, if it is known. */
export function screenInches(device: Device): number | undefined {
  const {display} = device
  const reported = reportedInches(display)
  if (reported || device.platform !== 'iOS' || !display?.width || !display.height) {
    return reported
  }
  const {width, height} = display
  return Math.hypot(width, height) / applePixelsPerInch(device, Math.max(width, height))
}
