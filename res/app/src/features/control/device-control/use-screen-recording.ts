import {useCallback, useEffect, useRef, useState} from 'react'
import {notifications} from '@mantine/notifications'
import {saveAs} from 'file-saver'
import {translate} from '@/core/i18n'
import {MAX_RECORDING_BYTES, type RecordingEnd} from '../screen/screen-recorder'
import type {AndroidScreenCodec, RecordableScreen} from '../screen/screen-stream'

export type RecordingState = 'idle' | 'starting' | 'recording'

function fileName(serial: string, startedAt: Date, part: number): string {
  const local = new Date(startedAt.getTime() - startedAt.getTimezoneOffset() * 60000)
  const stamp = local.toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-')
  return `${serial.replace(/[^\w.-]/g, '_')}_${stamp}${part > 1 ? `_part${part}` : ''}.mp4`
}

function notifyEnd(reason: RecordingEnd, parts: number) {
  if (reason === 'user' && parts) {
    return
  }
  const saved = reason === 'limit' ?
    `${translate('The recording was saved because it reached the size limit.')} (${MAX_RECORDING_BYTES / 1024 / 1024} MB)` :
    translate('The screen stopped, for example because this tab was in the background. The recording up to then was saved.')
  notifications.show({
    color: 'yellow'
    , title: translate('Recording stopped')
    , message: parts ? saved : translate('Nothing was recorded.')
    // The user may be in another tab now.
    , autoClose: reason === 'user'
  })
}

/** Records the H.264 screen of the device in the browser and saves it as MP4 files. */
export function useScreenRecording(serial: string) {
  const screenRef = useRef<RecordableScreen>(null)
  const [codec, setCodec] = useState<AndroidScreenCodec>(null)
  const [state, setState] = useState<RecordingState>('idle')
  const [seconds, setSeconds] = useState(0)

  const start = useCallback(() => {
    const startedAt = new Date()
    const started = screenRef.current?.startRecording({
      onStart: () => setState('recording')
      , onPart: (file, part) => saveAs(file, fileName(serial, startedAt, part))
      , onEnd: (reason, parts) => {
        setState('idle')
        notifyEnd(reason, parts)
      }
    })
    if (started) {
      setSeconds(0)
      setState('starting')
    }
  }, [serial])

  const stop = useCallback(() => screenRef.current?.stopRecording(), [])

  useEffect(() => {
    if (state !== 'recording') {
      return undefined
    }
    const startedAt = performance.now()
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - startedAt) / 1000)), 250)
    return () => clearInterval(timer)
  }, [state])

  return {codec, setCodec, screenRef, state, seconds, start, stop}
}

export type ScreenRecording = ReturnType<typeof useScreenRecording>
