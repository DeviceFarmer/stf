import {useEffect, useRef} from 'react'
import type {Device} from '@/core/devices/types'
import {scalingCoordinator, type Size} from '@/core/scaling'
import {useStandalone} from '@/ui/modes'

const SIZE_TOLERANCE = 1
// Browsers can report the old size for a moment after resizeTo, also in the resize event
const SETTLE_MS = 300

function sameSize(a: Size, b: Size) {
  return Math.abs(a.width - b.width) <= SIZE_TOLERANCE && Math.abs(a.height - b.height) <= SIZE_TOLERANCE
}

function turned({width, height}: Size): Size {
  return {width: height, height: width}
}

// Keeps the standalone window in the shape of the phone, also after the phone turns or folds
export function useStandaloneWindow(device: Device, rotation: number | null) {
  // Not on a small screen, which gets the same panel in a normal tab
  const standalone = useStandalone()
  const width = device.display?.width
  const height = device.display?.height
  const shownSize = useRef<Size | null>(null)
  // The size asked for when the phone turned or folded
  const asked = useRef<Size & {at: number} | null>(null)
  // The window after a fold or a later turn, and the area it was meant to have
  const folded = useRef<Size & {area: number} | null>(null)

  useEffect(() => {
    if (!standalone || !width || !height || rotation === null) {
      return undefined
    }
    const scaler = scalingCoordinator(width, height)
    const sideways = rotation === 90 || rotation === 270
    const wide = sideways ? height > width : width > height
    let timer: ReturnType<typeof setTimeout> | undefined

    function settling() {
      return asked.current ? Math.max(0, asked.current.at + SETTLE_MS - performance.now()) : 0
    }

    function currentSize(): Size {
      return settling() ? asked.current! : {width: window.outerWidth, height: window.outerHeight}
    }

    function fitted(size: Size): Size {
      // The projected size is the one of the upright phone
      const upright = scaler.projectedSize(size.width, size.height, rotation!)
      const fit = sideways ? turned(upright) : upright
      return sameSize(fit, size) ? size : fit
    }

    function fit() {
      clearTimeout(timer)
      if (settling()) {
        timer = setTimeout(fit, settling())
        return
      }
      const size = currentSize()
      const target = fitted(size)
      // Smaller than asked for if the browser did not allow more, which the user did not choose
      if (asked.current && folded.current) {
        folded.current = {...target, area: folded.current.area}
      }
      asked.current = null
      if (target !== size) {
        window.resizeTo(target.width, target.height)
      }
    }

    function wantedArea(size: Size) {
      const last = folded.current
      return last && (sameSize(last, size) || sameSize(turned(last), size)) ? last.area : null
    }

    function resize(size: Size, area: number | null) {
      asked.current = {...size, at: performance.now()}
      folded.current = area ? {...size, area} : null
      window.resizeTo(size.width, size.height)
    }

    // Another screen of a foldable: a window of the same area. The area is kept until the user
    // resizes the window, so that folding and unfolding does not change its size step by step.
    function fold() {
      const size = currentSize()
      const area = wantedArea(size) ?? size.width * size.height
      // Not every browser has the last two, and TypeScript does not know them
      const {availWidth, availHeight, availLeft = 0, availTop = 0} =
        window.screen as Screen & {availLeft?: number, availTop?: number}
      const ratio = Math.min(width!, height!) / Math.max(width!, height!)
      // The long side follows from the short one: the other way round, rounding changes the shape
      // enough for another fit
      const short = Math.floor(Math.min(Math.round(Math.sqrt(area * ratio))
        , wide ? availHeight : availWidth, (wide ? availWidth : availHeight) * ratio))
      const upright = {width: short, height: Math.floor(short / ratio)}
      const target = wide ? turned(upright) : upright
      // First, as a browser may not let the window grow over the edge of the screen
      const left = Math.min(window.screenX, availLeft + availWidth - target.width)
      const top = Math.min(window.screenY, availTop + availHeight - target.height)
      if (left !== window.screenX || top !== window.screenY) {
        window.moveTo(left, top)
      }
      resize(target, area)
    }

    window.addEventListener('resize', fit)
    const shown = shownSize.current
    shownSize.current = {width, height}
    const size = currentSize()
    if (shown && (shown.width !== width || shown.height !== height)) {
      fold()
    }
    else if (wide !== size.width > size.height) {
      resize(fitted(turned(size)), wantedArea(size))
    }
    if (asked.current) {
      fit()
    }
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', fit)
    }
  }, [standalone, width, height, rotation])
}
