import type {ComponentType} from 'react'
import type {MantineColor} from '@mantine/core'
import {
  IconCamera
  , IconPlayerPlay
  , IconPlayerSkipBack
  , IconPlayerSkipForward
  , IconPlayerStop
  , IconPlayerTrackNext
  , IconPlayerTrackPrev
  , IconPower
  , IconSearch
  , IconVolume
  , IconVolume2
  , IconVolume3
} from '@tabler/icons-react'
import {gettext} from '@/core/i18n'

export interface SpecialKey {
  key: string
  label: string
  icon?: ComponentType<{size?: number}>
  text?: string
  color?: MantineColor
}

export const keyGroups: Array<{title: string, keys: SpecialKey[]}> = [
  {
    title: gettext('Special Keys')
    , keys: [
      {key: 'power', label: gettext('Power'), icon: IconPower, color: 'red'}
      , {key: 'camera', label: gettext('Camera'), icon: IconCamera}
      , {key: 'switch_charset', label: gettext('Switch Charset'), text: 'Aa', color: 'cyan'}
      , {key: 'search', label: gettext('Search'), icon: IconSearch}
    ]
  }
  , {
    title: gettext('Volume')
    , keys: [
      {key: 'mute', label: gettext('Mute'), icon: IconVolume3}
      , {key: 'volume_down', label: gettext('Volume Down'), icon: IconVolume2}
      , {key: 'volume_up', label: gettext('Volume Up'), icon: IconVolume}
    ]
  }
  , {
    title: gettext('Media')
    , keys: [
      {key: 'media_rewind', label: gettext('Rewind'), icon: IconPlayerTrackPrev}
      , {key: 'media_previous', label: gettext('Previous'), icon: IconPlayerSkipBack}
      , {key: 'media_play_pause', label: gettext('Play/Pause'), icon: IconPlayerPlay}
      , {key: 'media_stop', label: gettext('Stop'), icon: IconPlayerStop}
      , {key: 'media_next', label: gettext('Next'), icon: IconPlayerSkipForward}
      , {key: 'media_fast_forward', label: gettext('Fast Forward'), icon: IconPlayerTrackNext}
    ]
  }
]
