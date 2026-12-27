import {useEffect} from 'react'
import type {Device} from '@/core/devices/types'
import {scalingCoordinator} from '@/core/scaling'
import {useStandalone} from '@/ui/modes'

const SIZE_TOLERANCE = 1

// Keeps the standalone window in the shape of the phone, also after the phone turns
export function useStandaloneWindow(device: Device, rotation: number | null) {
  // Not on a small screen, which gets the same panel in a normal tab
  const standalone = useStandalone()
  const width = device.display?.width
  const height = device.display?.height

  useEffect(() => {
    if (!standalone || !width || !height || rotation === null) {
      return undefined
    }
    const scaler = scalingCoordinator(width, height)
    const sideways = rotation === 90 || rotation === 270

    function fit() {
      // The projected size is the one of the upright phone
      const upright = scaler.projectedSize(window.outerWidth, window.outerHeight, rotation!)
      const fitted = sideways ? {width: upright.height, height: upright.width} : upright
      if (Math.abs(fitted.width - window.outerWidth) > SIZE_TOLERANCE ||
          Math.abs(fitted.height - window.outerHeight) > SIZE_TOLERANCE) {
        window.resizeTo(fitted.width, fitted.height)
      }
    }

    window.addEventListener('resize', fit)
    const wide = sideways ? height > width : width > height
    if (wide !== window.outerWidth > window.outerHeight) {
      window.resizeTo(window.outerHeight, window.outerWidth)
    }
    return () => window.removeEventListener('resize', fit)
  }, [standalone, width, height, rotation])
}
