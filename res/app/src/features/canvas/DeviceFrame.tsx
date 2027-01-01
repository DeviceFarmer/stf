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
import type {Control} from '@/core/control'
import {canViewDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {DeviceImage} from '@/ui/DeviceImage'
import {DeviceChassis, type GenericBody} from '../control/device-control/DeviceChassis'
import {useDeviceAudio, type DeviceSound} from '../control/device-control/use-device-audio'
import {useScreenRecording, type ScreenRecording} from '../control/device-control/use-screen-recording'
import {DeviceScreen} from '../control/screen/DeviceScreen'
import {BodyButtons} from './BodyButtons'
import {DeviceTools} from './DeviceTools'
import {bezels, fittingBody} from './device-body'
import {pixelsPerInch, screenSize} from './use-canvas-frames'
import {useDeviceControl} from './use-device-sessions'
import classes from './DeviceFrame.module.css'

// A frame that only passes by doesn't start a stream, and one that is soon back never stops
const resumeDelay = 200
const pauseDelay = 3000

/** How much sharper than its own size a screen has to be, once the canvas stops zooming. */
function useSharpness(recording: boolean): number {
  const {getZoom} = useReactFlow()
  const [wanted, setSharpness] = useState(() => Math.max(1, getZoom()))
  const [sharpness, setCurrent] = useState(wanted)

  // Another size would start another video
  if (!recording && !Object.is(sharpness, wanted)) {
    setCurrent(wanted)
  }
  useOnViewportChange({onEnd: ({zoom}) => setSharpness(Math.max(1, zoom))})
  return sharpness
}

function LiveScreen({device, control, recording, sound, scale, paused, altPinches}: {
  device: Device
  control: Control
  recording: ScreenRecording
  sound: DeviceSound
  scale: number
  paused: boolean
  altPinches: boolean
}) {
  const isRecording = recording.state !== 'idle'
  const sharpness = useSharpness(isRecording)

  // A screen that nobody sees doesn't stream, unless it is recorded
  const {ref, inViewport} = useInViewport<HTMLDivElement>()
  const [visible] = useDebouncedValue(inViewport, inViewport ? resumeDelay : pauseDelay)
  const style = {'--sharpness': sharpness, '--device-scale': scale * sharpness} as CSSProperties
  return (
    <div ref={ref} className={classes.screen} data-paused={paused || undefined}>
      <div className={classes.sharp} style={style}>
        <DeviceScreen device={device} control={control} showScreen paused={paused || (!visible && !isRecording)}
          altPinches={altPinches} onAndroidCodecChange={recording.setCodec} onAndroidAudioChange={sound.setOffered}
          recordingRef={recording.screenRef} />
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
export function DeviceFrame({device, body, color = null, camera = null, scale, pending, paused = false,
  altPinches = true, onStop}: {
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

  /** Whether Alt adds a second finger to the mouse. */
  altPinches?: boolean
  onStop: () => void
}) {
  const shown = body ?? fittingBody(device)
  const fromLibrary = libraryBody(shown)
  const control = useDeviceControl(device)
  const recording = useScreenRecording(device.serial)
  const sound = useDeviceAudio(device)
  const live = device.using && canViewDevice(device)
  const preparing = device.state === 'preparing' || undefined
  const screen = live ?
    <LiveScreen device={device} control={control} recording={recording} sound={sound} scale={scale} paused={paused}
      altPinches={altPinches} /> :
    <IdleScreen device={device} pending={pending} />

  const tools = live && (
    <DeviceTools device={device} control={control} recording={recording} sound={sound} onStop={onStop} />
  )

  if (fromLibrary) {
    const layout = bodyLayout(fromLibrary, screenSize(device), device.display?.rotation)
    return (
      <div className={classes.device} data-body={shown} data-preparing={preparing}>
        <DeviceBody body={fromLibrary} layout={layout} color={color}>{screen}</DeviceBody>
        {live && <BodyButtons device={device} control={control} body={fromLibrary} layout={layout} />}
        {tools}
      </div>
    )
  }
  const generic = shown as GenericBody
  const style = {'--device-scale': scale, '--device-bezel': `${bezels[generic] * scale}px`} as CSSProperties
  return (
    <div className={classes.device} style={style} data-body={generic} data-preparing={preparing}>
      <DeviceChassis device={device} body={generic}>{screen}</DeviceChassis>
      {generic === 'android' && camera && (
        <DeviceCamera {...camera} pixelsPerInch={pixelsPerInch * scale} rotation={device.display?.rotation ?? 0} />
      )}
      {tools}
    </div>
  )
}
