import {Menu, Tooltip} from '@mantine/core'
import {
  IconArrowBackUp
  , IconCamera
  , IconHome
  , IconLogout
  , IconPlayerRecordFilled
  , IconPlayerStopFilled
  , IconRotate
  , IconRotateClockwise
  , IconSquare
  , IconVolume
  , IconVolumeOff
} from '@tabler/icons-react'
import type {Control} from '@/core/control'
import {canReleaseWithoutWorker, isClaimedByYou} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {useStandalone} from '@/ui/modes'
import {rotateBy, rotationOf, saveScreenshot} from './device-commands'
import {useRecordingUnavailable} from './RecordButton'
import type {DeviceActions} from './use-device-actions'
import type {DeviceSound} from './use-device-audio'
import type {ScreenRecording} from './use-screen-recording'

// The browser needs the page a little longer to start the download of a recording.
const CLOSE_AFTER_SAVE_MS = 1000

function RecordItem({recording}: {recording: ScreenRecording}) {
  const {t} = useTranslation()
  const unavailable = useRecordingUnavailable(recording)
  if (recording.state !== 'idle') {
    return (
      <Menu.Item leftSection={<IconPlayerStopFilled size={16} color='var(--mantine-color-red-6)' />}
        onClick={recording.stop}>
        {t('Stop recording')}
      </Menu.Item>
    )
  }
  return (
    <Tooltip label={unavailable} disabled={unavailable === null} position='bottom' multiline maw={200}
      events={{hover: true, focus: true, touch: true}}>
      {/* Not `disabled`: a disabled item would not show why it is off. */}
      <Menu.Item
        {...(unavailable ? {'data-disabled': true, 'aria-disabled': true} : {})}
        closeMenuOnClick={!unavailable}
        leftSection={<IconPlayerRecordFilled size={16} color={unavailable ? undefined : 'var(--mantine-color-red-6)'} />}
        onClick={unavailable ? undefined : recording.start}
      >
        {t('Record screen')}
      </Menu.Item>
    </Tooltip>
  )
}

export function DeviceMenuItems({device, control, onStopUsing, rotationActions, recording, sound}: {
  device: Device
  control: Control
  onStopUsing: () => void
  rotationActions?: Pick<DeviceActions, 'rotateBy' | 'rotationDisabled'>
  recording?: ScreenRecording | undefined
  sound?: DeviceSound | undefined
}) {
  const {t} = useTranslation()
  const standalone = useStandalone()
  const ios = device.platform === 'iOS'
  const rotationDisabled = control.readOnly || rotationActions?.rotationDisabled === true
  const rotate = rotationActions?.rotateBy ??
    ((delta: number) => rotateBy(control, rotationOf(device), delta))

  function closeWindow() {
    if (recording && recording.state !== 'idle') {
      recording.stop()
      window.setTimeout(() => window.close(), CLOSE_AFTER_SAVE_MS)
    }
    else {
      window.close()
    }
  }

  return (
    <>
      {!ios && <Menu.Item disabled={control.readOnly}
        leftSection={<IconArrowBackUp size={16} />} onClick={() => control.back()}>
        {t('Back')}
      </Menu.Item>}
      <Menu.Item disabled={control.readOnly}
        leftSection={<IconHome size={16} />} onClick={() => control.home()}>
        {t('Home')}
      </Menu.Item>
      {!ios && <>
      <Menu.Item disabled={control.readOnly}
        leftSection={<IconSquare size={16} />} onClick={() => control.appSwitch()}>
        {t('Recents')}
      </Menu.Item>
      <Menu.Divider />
      <Menu.Item disabled={rotationDisabled}
        leftSection={<IconRotate size={16} />} onClick={() => rotate(90)}>
        {t('Rotate Left')}
      </Menu.Item>
      <Menu.Item
        disabled={rotationDisabled}
        leftSection={<IconRotateClockwise size={16} />}
        onClick={() => rotate(-90)}
      >
        {t('Rotate Right')}
      </Menu.Item>
      <Menu.Divider />
      </>}
      <Menu.Item disabled={control.readOnly}
        leftSection={<IconCamera size={16} />} onClick={() => saveScreenshot(control)}>
        {t('Save ScreenShot')}
      </Menu.Item>
      {recording && <RecordItem recording={recording} />}
      {sound?.available && (
        <Menu.Item
          leftSection={sound.state === 'muted' ? <IconVolume size={16} /> : <IconVolumeOff size={16} />}
          onClick={sound.toggle}
        >
          {sound.state === 'muted' ? t('Play sound') : t('Mute')}
        </Menu.Item>
      )}
      <Menu.Divider />
      <Menu.Item
        disabled={control.readOnly && !canReleaseWithoutWorker(device)}
        color='red'
        leftSection={<IconLogout size={16} />}
        // The window that opened this one releases a reservation, but not a device that is only kept
        onClick={() => (standalone && !isClaimedByYou(device) ? closeWindow() : onStopUsing())}
      >
        {t('Stop Using')}
      </Menu.Item>
    </>
  )
}
