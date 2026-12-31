import {useState, type CSSProperties} from 'react'
import {Loader, Text} from '@mantine/core'
import {useDebouncedValue, useInViewport} from '@mantine/hooks'
import {IconPlayerPause} from '@tabler/icons-react'
import {useOnViewportChange, useReactFlow} from '@xyflow/react'
import {DeviceBody} from '@/components/composite/device/device-body'
import {DeviceCamera} from '@/components/composite/device/device-camera'
import {libraryBody} from '@/core/device-bodies/bodies'
import type {CameraChoice} from '@/core/device-bodies/camera'
import {bodyLayout} from '@/core/device-bodies/layout'
import {canViewDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {DeviceImage} from '@/ui/DeviceImage'
import {DeviceChassis, type GenericBody} from '../control/device-control/DeviceChassis'
import {DeviceScreen} from '../control/screen/DeviceScreen'
import {bezels, fittingBody} from './device-body'
import {pixelsPerInch, screenSize} from './use-canvas-frames'
import {useDeviceControl} from './use-device-sessions'
import classes from './DeviceFrame.module.css'

// A frame that only passes by doesn't start a stream, and one that is soon back never stops
const resumeDelay = 200
const pauseDelay = 3000

/** How much sharper than its own size a screen has to be, once the canvas stops zooming. */
function useSharpness(): number {
  const {getZoom} = useReactFlow()
  const [sharpness, setSharpness] = useState(() => Math.max(1, getZoom()))
  useOnViewportChange({onEnd: ({zoom}) => setSharpness(Math.max(1, zoom))})
  return sharpness
}

function LiveScreen({device, scale, paused}: {device: Device, scale: number, paused: boolean}) {
  const control = useDeviceControl(device)
  const sharpness = useSharpness()

  // A screen that nobody sees doesn't stream
  const {ref, inViewport} = useInViewport<HTMLDivElement>()
  const [visible] = useDebouncedValue(inViewport, inViewport ? resumeDelay : pauseDelay)
  const style = {'--sharpness': sharpness, '--device-scale': scale * sharpness} as CSSProperties
  return (
    <div ref={ref} className={classes.screen} data-paused={paused || undefined}>
      <div className={classes.sharp} style={style}>
        <DeviceScreen device={device} control={control} showScreen paused={paused || !visible} />
      </div>
      {paused && <div className={classes.paused}><IconPlayerPause /></div>}
    </div>
  )
}

function IdleScreen({device, pending}: {device: Device, pending: boolean}) {
  const {t} = useTranslation()
  return (
    <div className={classes.idle}>
      {pending ? <Loader color='gray' type='dots' /> : (
        <>
          <DeviceImage src={device.enhancedImage120} w={64} h={64} alt='' />
          <Text inherit>{t(device.enhancedStatePassive)}</Text>
        </>
      )}
    </div>
  )
}

/** A device in its frame: its body and its screen, which is live while the user has the device. */
export function DeviceFrame({device, body, color = null, camera = null, scale, pending, paused = false}: {
  device: Device

  /** Null for the one that fits the device. */
  body: string | null
  color?: string | null

  /** For the generic Android body. */
  camera?: CameraChoice | null
  scale: number
  pending: boolean

  /** Keeps the screen from streaming even if it can be seen. */
  paused?: boolean
}) {
  const shown = body ?? fittingBody(device)
  const fromLibrary = libraryBody(shown)
  const live = device.using && canViewDevice(device)
  const screen = live ?
    <LiveScreen device={device} scale={scale} paused={paused} /> :
    <IdleScreen device={device} pending={pending} />

  if (fromLibrary) {
    const layout = bodyLayout(fromLibrary, screenSize(device), device.display?.rotation)
    return (
      <div className={classes.device} data-body={shown}>
        <DeviceBody body={fromLibrary} layout={layout} color={color}>{screen}</DeviceBody>
      </div>
    )
  }
  const generic = shown as GenericBody
  const style = {'--device-scale': scale, '--device-bezel': `${bezels[generic] * scale}px`} as CSSProperties
  return (
    <div className={classes.device} style={style} data-body={generic}>
      <DeviceChassis device={device} body={generic}>{screen}</DeviceChassis>
      {generic === 'android' && camera && (
        <DeviceCamera {...camera} pixelsPerInch={pixelsPerInch * scale} rotation={device.display?.rotation ?? 0} />
      )}
    </div>
  )
}
