import {Badge, Tooltip} from '@mantine/core'
import {isAdbTunnelVisible} from '@/core/devices/adb-tunnels'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'

export function AdbTunnelBadge({device, active}: {device: Device, active: boolean}) {
  const {t} = useTranslation()
  if (!isAdbTunnelVisible(device, active)) {
    return null
  }
  return (
    <Tooltip label={t('An stc ADB tunnel is open to this device')}>
      <Badge color='teal' variant='light' size='xs' style={{flexShrink: 0}}>ADB</Badge>
    </Tooltip>
  )
}
