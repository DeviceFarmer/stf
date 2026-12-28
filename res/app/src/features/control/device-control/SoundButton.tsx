import {ActionIcon, Tooltip} from '@mantine/core'
import {IconVolume, IconVolumeOff} from '@tabler/icons-react'
import {useTranslation} from '@/core/i18n'
import type {DeviceSound} from './use-device-audio'

const variants = {muted: 'default', starting: 'light', playing: 'filled'}

export function SoundButton({sound}: {sound: DeviceSound}) {
  const {t} = useTranslation()
  const on = sound.state !== 'muted'
  if (!sound.available) {
    return null
  }
  return (
    <Tooltip label={on ? t('Mute') : t('Play the sound of the device here. Its own speaker is silent meanwhile.')}
      position='bottom' multiline maw={260}>
      <ActionIcon
        size='md'
        variant={variants[sound.state]}
        aria-label={t('Sound')}
        aria-pressed={on}
        data-sound={sound.state}
        onClick={sound.toggle}
      >
        {on ? <IconVolume size={16} /> : <IconVolumeOff size={16} />}
      </ActionIcon>
    </Tooltip>
  )
}
