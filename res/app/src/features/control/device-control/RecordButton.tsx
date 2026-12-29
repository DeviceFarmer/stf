import {ActionIcon, Button, Tooltip} from '@mantine/core'
import {IconPlayerRecordFilled, IconPlayerStopFilled} from '@tabler/icons-react'
import {useTranslation} from '@/core/i18n'
import type {ScreenRecording} from './use-screen-recording'

function formatTime(seconds: number): string {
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

  if (state !== 'idle') {
    const time = state === 'recording' ? formatTime(seconds) : '…'
    return (
      <Tooltip label={t('Stop recording and save the video')} position='bottom'>
        <Button
          size={size}
          fz='xs'
          px={6}
          color='red'
          variant='filled'
          leftSection={<IconPlayerStopFilled size={14} />}
          styles={{section: {marginInlineEnd: 4}, label: {fontVariantNumeric: 'tabular-nums'}}}
          aria-label={`${t('Stop recording')} (${time})`}
          onClick={stop}
        >
          {time}
        </Button>
      </Tooltip>
    )
  }

  const available = unavailable === null
  return (
    <Tooltip label={unavailable ?? t('Record screen')} position='bottom' multiline maw={260}
      events={{hover: true, focus: true, touch: true}}>
      {/* Not `disabled`: a disabled button would not show why it is off. */}
      <ActionIcon
        size='md'
        variant='default'
        {...(available ? {} : {'data-disabled': true, 'aria-disabled': true})}
        aria-label={t('Record screen')}
        onClick={available ? start : undefined}
      >
        <IconPlayerRecordFilled size={16} color={available ? 'var(--mantine-color-red-6)' : undefined} />
      </ActionIcon>
    </Tooltip>
  )
}
