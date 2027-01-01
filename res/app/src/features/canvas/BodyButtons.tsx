import {createPortal} from 'react-dom'
import {DeviceButtons, type DeviceButtonsProps} from '@/components/composite/device/device-buttons'
import {useFrame} from '@/components/composite/workspace/frame-context'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {notifyFailure} from '@/ui/notify'

type Actions = DeviceButtonsProps['actions']

function useActions(device: Device, control: Control): Actions {
  const {t} = useTranslation()
  const key = (name: string, label: string) => (
    {label, onDown: () => control.keyDown(name), onUp: () => control.keyUp(name)})

  // The rest of what an iPhone has can't be pressed from here
  if (device.platform === 'iOS') {
    const locked = device.ios?.locked === true
    const label = locked ? t('Unlock screen') : t('Lock screen')
    return {
      home: key('home', t('Home'))
      , power: {
        label
        , onDown: () => {
          const request = locked ? control.unlock() : control.lock()
          request.catch((error) => notifyFailure(error, label))
        }
      }
    }
  }
  return {
    power: key('power', t('Power'))
    , 'volume-up': key('volume_up', t('Volume Up'))
    , 'volume-down': key('volume_down', t('Volume Down'))
    , home: key('home', t('Home'))
    , back: key('back', t('Back'))
    , recents: key('app_switch', t('App switch'))
    , menu: key('menu', t('Menu'))
    , camera: key('camera', t('Camera'))
  }
}

/** The buttons in the picture of a device, which work while the pointer reaches its screen. */
export function BodyButtons({device, control, ...props}: Omit<DeviceButtonsProps, 'actions'> & {
  device: Device
  control: Control
}) {
  const {open, overlay} = useFrame()
  const actions = useActions(device, control)

  // Over the handles of the frame, which are on the same edges
  return open && overlay && !control.readOnly ?
    createPortal(<DeviceButtons {...props} actions={actions} />, overlay) : null
}
