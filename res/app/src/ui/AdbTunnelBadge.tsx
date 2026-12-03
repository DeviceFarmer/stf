import {Badge} from '@mantine/core'
import {isAdbTunnelVisible} from '@/core/devices/adb-tunnels'
import type {Device} from '@/core/devices/types'

export function AdbTunnelBadge({device, active}: {device: Device, active: boolean}) {
  if (!isAdbTunnelVisible(device, active)) {
    return null
  }
  return <Badge color='teal' variant='light' size='xs' style={{flexShrink: 0}}>ADB</Badge>
}
