import {Tooltip} from '@mantine/core'
import {
  IconCamera
  , IconDots
  , IconLock
  , IconLockOpen
  , IconPlayerRecordFilled
  , IconRotate
  , IconRotateClockwise
  , IconVolume
  , IconVolumeOff
  , IconX
} from '@tabler/icons-react'
import {FrameToolbar} from '@/components/composite/workspace/frame-toolbar'
import {ToolbarButton, ToolbarSeparator} from '@/components/composite/workspace/toolbar'
import type {ButtonProps} from '@/components/ui/button'
import {Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger} from '@/components/ui/menu'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {notifyFailure} from '@/ui/notify'
import {DeviceNavKeys} from '../control/device-control/DeviceNavKeys'
import {rotateBy, rotationOf, saveScreenshot} from '../control/device-control/device-commands'
import {formatTime, useRecordingUnavailable} from '../control/device-control/RecordButton'
import type {DeviceSound} from '../control/device-control/use-device-audio'
import type {ScreenRecording} from '../control/device-control/use-screen-recording'
import {keyGroups} from '../control/panes/advanced/special-keys'
import classes from './DeviceTools.module.css'

// The other special keys are in the menu
const directKeys = ['power', 'volume_up', 'volume_down', 'mute']
const specialKeys = keyGroups.flatMap(({keys}) => keys)
const menuGroups = keyGroups
  .map(({title, keys}) => ({title, keys: keys.filter(({key}) => !directKeys.includes(key))}))
  .filter(({keys}) => keys.length)

function Tool({label, ...props}: Omit<ButtonProps, 'aria-label'> & {label: string}) {
  return (
    <Tooltip label={label} position='right' multiline maw={260}>
      <ToolbarButton aria-label={label} {...props} />
    </Tooltip>
  )
}

function RecordTool({recording}: {recording: ScreenRecording}) {
  const {t} = useTranslation()
  const {state, seconds, start, stop} = recording
  const unavailable = useRecordingUnavailable(recording)
  if (state !== 'idle') {
    return (
      <Tool label={t('Stop recording and save the video')} variant='destructive' className={classes.time!} onClick={stop}>
        {state === 'starting' ? '…' : formatTime(seconds)}
      </Tool>
    )
  }
  return (
    // Not `disabled`, which would not show why
    <Tool label={unavailable ?? t('Record screen')} aria-disabled={unavailable !== null}
      onClick={() => unavailable === null && start()}>
      <IconPlayerRecordFilled className={classes.record} />
    </Tool>
  )
}

function LockTool({device, control}: {device: Device, control: Control}) {
  const {t} = useTranslation()
  const locked = device.ios?.locked === true
  const label = locked ? t('Unlock screen') : t('Lock screen')
  const Icon = locked ? IconLockOpen : IconLock

  function toggle() {
    const request = locked ? control.unlock() : control.lock()
    request.catch((error) => notifyFailure(error, label))
  }

  return <Tool label={label} disabled={control.readOnly} onClick={toggle}><Icon /></Tool>
}

function MoreKeys({control}: {control: Control}) {
  const {t} = useTranslation()
  return (
    <Menu>
      <MenuTrigger>
        <ToolbarButton aria-label={t('Special Keys')} title={t('Special Keys')} disabled={control.readOnly}>
          <IconDots />
        </ToolbarButton>
      </MenuTrigger>
      <MenuContent>
        {menuGroups.map(({title, keys}) => (
          <div key={title}>
            <MenuLabel>{t(title)}</MenuLabel>
            {keys.map(({key, label, icon: Icon, text}) => (
              <MenuItem key={key} icon={Icon ? <Icon size={16} /> : text} onSelect={() => control.keyPress(key)}>
                {t(label)}
              </MenuItem>
            ))}
          </div>
        ))}
      </MenuContent>
    </Menu>
  )
}

export interface DeviceToolsProps {
  device: Device
  control: Control
  recording: ScreenRecording
  sound: DeviceSound
  onStop: () => void
}

/** The toolbars around a device while it is being used: its navigation keys, and what else the classic view has. */
export function DeviceTools({device, control, recording, sound, onStop}: DeviceToolsProps) {
  const {t} = useTranslation()
  const ios = device.platform === 'iOS'
  const canRotate = !ios || device.ios?.rotatable === true
  return (
    <>
      <FrameToolbar side='bottom' aria-label={t('Navigation')} className={classes.keys!}>
        <DeviceNavKeys device={device} control={control} />
      </FrameToolbar>
      <FrameToolbar side='right' aria-label={t('Controls')}>
        {ios ? <LockTool device={device} control={control} /> : (
          directKeys.map((name) => specialKeys.find(({key}) => key === name)!).map(({key, label, icon: Icon}) => (
            <Tool key={key} label={t(label)} disabled={control.readOnly} onClick={() => control.keyPress(key)}>
              {Icon && <Icon />}
            </Tool>
          )))}
        <ToolbarSeparator />
        {canRotate && [
          {label: t('Rotate Left'), by: 90, Icon: IconRotate}
          , {label: t('Rotate Right'), by: -90, Icon: IconRotateClockwise}
        ].map(({label, by, Icon}) => (
          <Tool key={by} label={label} disabled={control.readOnly}
            onClick={() => rotateBy(control, rotationOf(device), by)}>
            <Icon />
          </Tool>
        ))}
        <Tool label={t('Save ScreenShot')} disabled={control.readOnly} onClick={() => saveScreenshot(control)}>
          <IconCamera />
        </Tool>
        {!ios && <RecordTool recording={recording} />}
        {sound.available && (
          <Tool
            label={sound.state === 'muted' ?
              t('Play the sound of the device here. Its own speaker is silent meanwhile.') : t('Mute')}
            aria-pressed={sound.state !== 'muted'}
            onClick={sound.toggle}
          >
            {sound.state === 'muted' ? <IconVolumeOff /> : <IconVolume />}
          </Tool>
        )}
        {!ios && <MoreKeys control={control} />}
        <ToolbarSeparator />
        <Tool label={t('Stop Using')} className={classes.stop!} onClick={onStop}><IconX /></Tool>
      </FrameToolbar>
    </>
  )
}
