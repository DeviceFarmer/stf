import {Tooltip} from '@mantine/core'
import {
  IconDimensions
  , IconRotate
  , IconRotateClockwise
  , IconRuler2
} from '@tabler/icons-react'
import {BoxFields} from '@/components/composite/workspace/box-fields'
import type {FrameBox} from '@/components/composite/workspace/frame-box'
import {PanelSection} from '@/components/composite/workspace/panel-section'
import {Button} from '@/components/ui/button'
import type {CameraChoice} from '@/core/device-bodies/camera'
import {screenInches} from '@/core/devices/display'
import {canReleaseWithoutWorker, isAutomated} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {DeviceNavKeys} from '../control/device-control/DeviceNavKeys'
import {rotateBy, rotationOf} from '../control/device-control/device-commands'
import InfoPane from '../control/panes/info/InfoPane'
import {BodySection} from './BodySection'
import {maxScale, minScale, resolutionScale, type DeviceFrameState} from './use-canvas-frames'
import {useDeviceControl} from './use-device-sessions'
import classes from './FramePanel.module.css'

export interface FramePanelProps {
  device: Device
  frame: DeviceFrameState
  onBoxChange: (box: FrameBox) => void
  onBodyChange: (body: string | null) => void
  onColorChange: (color: string) => void
  onCameraChange: (camera: CameraChoice | null) => void
  pending: boolean
  onUse: () => void
  onStop: () => void
}

/** What the right panel shows for the selected frame. */
export function FramePanel({device, frame: {box, body, color, camera, original}, onBoxChange, onBodyChange,
  onColorChange, onCameraChange, pending, onUse, onStop}: FramePanelProps) {
  const {t} = useTranslation()
  const control = useDeviceControl(device)
  const held = !isAutomated(device) && (device.using || canReleaseWithoutWorker(device))
  const resolution = resolutionScale(device)
  const canRotate = device.platform !== 'iOS' || device.ios?.rotatable === true

  return (
    <>
      <BodySection device={device} body={body} color={color} onBodyChange={onBodyChange}
        onColorChange={onColorChange} camera={camera} onCameraChange={onCameraChange} />
      <PanelSection title={t('Layout')}>
        <BoxFields
          box={box}
          onBoxChange={onBoxChange}
          originalWidth={original.width}
          minWidth={original.width * minScale}
          maxWidth={original.width * maxScale}
          labels={{
            x: t('X position'), y: t('Y position'), width: t('Width'), height: t('Height')
            , scale: t('Scale')
          }}
          presets={[
            {label: t('Real size'), icon: <IconRuler2 />, width: screenInches(device) && original.width}
            , {label: t('Resolution'), icon: <IconDimensions />, width: resolution && original.width * resolution}
          ]}
        />
      </PanelSection>
      <PanelSection title={t('Controls')}>
        <div className={classes.controls}>
          {held ?
            <Button variant='destructive-outline' loading={pending} onClick={onStop}>{t('Stop Using')}</Button> :
            <Button loading={pending} disabled={!device.usable || isAutomated(device)} onClick={onUse}>
              {t('Use')}
            </Button>}
          {device.using && (
            <div className={classes.keys}>
              <DeviceNavKeys device={device} control={control} />
              {canRotate && [
                {label: t('Rotate Left'), by: 90, Icon: IconRotate}
                , {label: t('Rotate Right'), by: -90, Icon: IconRotateClockwise}
              ].map(({label, by, Icon}) => (
                <Tooltip key={by} label={label}>
                  <Button variant='ghost' size='icon-lg' aria-label={label} disabled={control.readOnly}
                    onClick={() => rotateBy(control, rotationOf(device), by)}>
                    <Icon />
                  </Button>
                </Tooltip>
              ))}
            </div>
          )}
        </div>
      </PanelSection>
      <PanelSection title={t('Information')}>
        <div className={classes.info}><InfoPane device={device} control={control} /></div>
      </PanelSection>
    </>
  )
}
