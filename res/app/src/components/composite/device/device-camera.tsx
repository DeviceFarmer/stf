import {useId} from 'react'
import type {CameraKind} from '@/core/device-bodies/bodies'
import {typicalCameras, typicalCornerCamera, type CameraPosition} from '@/core/device-bodies/camera'
import classes from './device-camera.module.css'

export interface DeviceCameraProps {
  kind: CameraKind

  /** Of a pinhole. The others are always in the center. */
  position?: CameraPosition

  /** How large an inch of the device is shown, in pixels. */
  pixelsPerInch: number

  /** As the device reports it: 90 is turned counterclockwise. */
  rotation?: number
}

// Reaches into the edge of the body, so that no line shows between them
const overlap = 4

/** The outline in a box as high as 100. The lower corners of a notch are round, like those of the library. */
function outline(kind: CameraKind, width: number): string {
  return kind === 'notch' ?
    `M0 ${-overlap}H${width}V50Q${width} 100 ${width - 50} 100H50Q0 100 0 50Z` :
    `M50 0H${width - 50}A50 50 0 0 1 ${width - 50} 100H50A50 50 0 0 1 50 0Z`
}

/** The camera of a phone, over its screen. It fills the parent, which is as large as the screen. */
export function DeviceCamera({kind, position = 'center', pixelsPerInch, rotation = 0}: DeviceCameraProps) {
  const lens = useId()
  const corner = kind === 'punch' && position !== 'center'
  const camera = corner ? typicalCornerCamera : typicalCameras[kind]
  const width = 100 * camera.width / camera.height
  return (
    <div
      className={classes.root}
      style={{transform: `translate(-50%, -50%) rotate(${-rotation}deg)`}}
      data-camera={kind}
      data-position={corner ? position : 'center'}
      data-sideways={rotation % 180 ? true : undefined}
      aria-hidden='true'
    >
      <svg
        className={classes.camera}
        style={{
          ...(corner ? {[position]: (typicalCornerCamera.side - camera.width / 2) * pixelsPerInch} : {})
          , top: camera.top * pixelsPerInch
          , width: camera.width * pixelsPerInch
          , height: camera.height * pixelsPerInch
        }}
        viewBox={`0 0 ${width} 100`}
      >
        <radialGradient id={lens}>
          <stop stopColor='#263b50' /><stop offset='.5' stopColor='#121824' /><stop offset='1' stopColor='#07080a' />
        </radialGradient>
        <path d={outline(kind, width)} fill='#050608' />
        <circle cx={width - 50} cy='50' r='32' fill={`url(#${lens})`} />
      </svg>
    </div>
  )
}
