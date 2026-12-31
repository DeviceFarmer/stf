import {Button, Tooltip} from '@mantine/core'
import {IconPlayerRecordFilled, IconPlayerStopFilled} from '@tabler/icons-react'
import {useTranslation} from '@/core/i18n'
import type {ScreenRecording} from './use-screen-recording'

export function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Why the screen cannot be recorded now, or null if it can. */
export function useRecordingUnavailable({codec}: ScreenRecording): string | null {
  const {t} = useTranslation()
  if (codec === 'h264') {
    return null
  }
  return codec === 'jpeg' ?
    t('Recording needs the H.264 screen. This screen is streamed as JPEG.') :
    t('Recording is available once the screen is shown.')
}

export function RecordButton({recording, size = 'compact-md'}: {
  recording: ScreenRecording
  size?: 'compact-xs' | 'compact-md'
}) {
  const {t} = useTranslation()
  const {state, seconds, start, stop} = recording
  const unavailable = useRecordingUnavailable(recording)

  const active = state !== 'idle'
  const disabled = !active && unavailable !== null
  const onClick = active ? stop : start
  const time = state === 'starting' ? '…' : formatTime(active ? seconds : 0)
  const label = active ? t('Stop recording and save the video') : unavailable ?? t('Record screen')
  return (
    <Tooltip label={label} position='bottom' multiline maw={260}
      events={{hover: true, focus: true, touch: true}}>
      {/* Reserve the timer in the toolbar. The standalone recording overlay stays compact. */}
      <Button
        size={size}
        w={size === 'compact-md' ? 80 : 'auto'}
        fz='xs'
        px={6}
        color='red'
        variant={active ? 'filled' : 'default'}
        leftSection={active ? <IconPlayerStopFilled size={14} /> :
          <IconPlayerRecordFilled size={14} color={disabled ? undefined : 'var(--mantine-color-red-6)'} />}
        styles={{section: {marginInlineEnd: 4}, label: {fontVariantNumeric: 'tabular-nums'}}}
        {...(disabled ? {'data-disabled': true, 'aria-disabled': true} : {})}
        aria-label={active ? `${t('Stop recording')} (${time})` : t('Record screen')}
        onClick={disabled ? undefined : onClick}
      >
        {time}
      </Button>
    </Tooltip>
  )
}
