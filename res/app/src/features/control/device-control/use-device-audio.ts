import {useCallback, useEffect, useRef, useState} from 'react'
import {canViewDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {translate} from '@/core/i18n'
import {notifyFailure} from '@/ui/notify'
import {startDeviceAudio, type DeviceAudio} from '../screen/device-audio'

export type DeviceSoundState = 'muted' | 'starting' | 'playing'

/** The media sound of an Android device in this browser. It is muted until the user turns it on. */
export function useDeviceAudio(device: Device) {
  const audioRef = useRef<DeviceAudio | null>(null)
  // The device unit says over the screen socket whether it offers sound.
  const [offered, setOffered] = useState(false)
  const [state, setState] = useState<DeviceSoundState>('muted')
  const url = device.display?.url
  const available = offered && !!url && canViewDevice(device)

  const mute = useCallback(() => {
    audioRef.current?.stop()
    audioRef.current = null
    setState('muted')
  }, [])

  const toggle = useCallback(() => {
    if (audioRef.current || !url) {
      mute()
      return
    }
    setState('starting')
    try {
      audioRef.current = startDeviceAudio(url, {
        onPlaying: () => setState('playing')
        , onEnd: failed => {
          audioRef.current = null
          setState('muted')
          if (failed) {
            notifyFailure(new Error(translate('The sound of the device could not be played.')), translate('Sound'))
          }
        }
      })
    }
    catch (error) {
      setState('muted')
      notifyFailure(error, translate('Sound'))
    }
  }, [url, mute])

  useEffect(() => {
    if (!available) {
      mute()
    }
  }, [available, mute])
  useEffect(() => mute, [url, mute])

  return {available, setOffered, state, toggle}
}

export type DeviceSound = ReturnType<typeof useDeviceAudio>
