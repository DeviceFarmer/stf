import {ActionIcon, Button, Tooltip} from '@mantine/core'
import {IconPlayerRecordFilled, IconPlayerStopFilled} from '@tabler/icons-react'
import {useTranslation} from '@/core/i18n'
import type {ScreenRecording} from './use-screen-recording'

function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function RecordButton({recording}: {recording: ScreenRecording}) {
  const {t} = useTranslation()
  const {codec, state, seconds, start, stop} = recording

  if (state !== 'idle') {
    const time = state === 'recording' ? formatTime(seconds) : '…'
    return (
      <Tooltip label={t('Stop recording and save the video')} position='bottom'>
        <Button
          size='compact-md'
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

  const available = codec === 'h264'
  const unavailable = codec === 'jpeg' ?
    t('Recording needs the H.264 screen. This screen is streamed as JPEG.') :
    t('Recording is available once the screen is shown.')
  return (
    <Tooltip label={available ? t('Record screen') : unavailable} position='bottom' multiline maw={260}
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
