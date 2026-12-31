import {useState, type CSSProperties} from 'react'
import {Loader, Text} from '@mantine/core'
import {useDebouncedValue, useInViewport} from '@mantine/hooks'
import {useOnViewportChange, useReactFlow} from '@xyflow/react'
import {canViewDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {DeviceImage} from '@/ui/DeviceImage'
import {DeviceChassis} from '../control/device-control/DeviceChassis'
import {DeviceScreen} from '../control/screen/DeviceScreen'
import {bezelOf} from './use-canvas-frames'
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

function LiveScreen({device, scale}: {device: Device, scale: number}) {
  const control = useDeviceControl(device)
  const sharpness = useSharpness()

  // A screen that nobody sees doesn't stream
  const {ref, inViewport} = useInViewport<HTMLDivElement>()
  const [visible] = useDebouncedValue(inViewport, inViewport ? resumeDelay : pauseDelay)
  const style = {'--sharpness': sharpness, '--device-scale': scale * sharpness} as CSSProperties
  return (
    <div ref={ref} className={classes.screen}>
      <div className={classes.sharp} style={style}>
        <DeviceScreen device={device} control={control} showScreen paused={!visible} />
      </div>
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
export function DeviceFrame({device, scale, pending}: {device: Device, scale: number, pending: boolean}) {
  const live = device.using && canViewDevice(device)
  const style = {'--device-scale': scale, '--device-bezel': `${bezelOf(device) * scale}px`} as CSSProperties
  return (
    <div className={classes.device} style={style} data-ios={device.platform === 'iOS' || undefined}>
      <DeviceChassis device={device}>
        {live ?
          <LiveScreen device={device} scale={scale} /> :
          <IdleScreen device={device} pending={pending} />}
      </DeviceChassis>
    </div>
  )
}
