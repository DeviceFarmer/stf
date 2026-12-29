import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {translate} from '@/core/i18n'
import {notifyFailure} from '@/ui/notify'

export function rotationOf(device: Device): number {
  return device.display ? device.display.rotation : 0
}

export function rotateBy(control: Control, rotation: number, delta: number) {
  control.rotate((rotation + delta + 360) % 360)
}

export function saveScreenshot(control: Control) {
  control.screenshot()
    .then((result) => {
      // Not a navigation, which would ask whether to leave a window that is recording.
      const link = document.createElement('a')
      link.href = `${result.body.href}?download`
      link.download = ''
      link.click()
    })
    .catch((error) => {
      notifyFailure(error, translate('Save ScreenShot'))
    })
}
