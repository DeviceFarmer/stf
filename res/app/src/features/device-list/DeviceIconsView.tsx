import {memo, useMemo, useState, type MouseEvent} from 'react'
import {Group, Loader, Text} from '@mantine/core'
import {IconBattery2, IconUser} from '@tabler/icons-react'
import {createControl} from '@/core/control'
import {hasControlAccess} from '@/core/devices/enhance'
import {matchesAdbReservation} from '@/core/devices/adb-tunnels'
import type {Device} from '@/core/devices/types'
import {controlHref, type DeviceActions} from './device-actions'
import {StatusButton} from './cells'
import {DeviceContextMenu} from './DeviceContextMenu'
import {AdbTunnelBadge} from '@/ui/AdbTunnelBadge'
import {isAdmin, MaintenanceBadge} from '@/ui/MaintenanceBadge'
import {DeviceImage} from '@/ui/DeviceImage'
import {IosHealthBadge} from '@/ui/IosDeviceHealth'
import classes from './DeviceList.module.css'

function TileMeta({device, adbActive}: {device: Device, adbActive: boolean}) {
  const os = device.version && (device.platform ? `${device.platform} ${device.version}` : device.version)
  const battery = device.ios?.battery?.level ??
    (device.battery ? Math.floor(device.battery.level / device.battery.scale * 100) : null)
  const editable = isAdmin()
  const showDetails = os || battery !== null || device.maintenance || editable
  return (
    <Group gap={4} justify='center' wrap='wrap' className={classes.tileMeta}>
      {showDetails && (
        <Group gap={2} wrap='nowrap' miw={0}>
          {os && (
            <span className={classes.chip} title={device.sdk ? `${os} (SDK ${device.sdk})` : os}>
              {os}
            </span>
          )}
          {battery !== null && (
            <span className={`${classes.chip} ${classes.battery}`}>
              <IconBattery2 size={12} />
              {battery}%
            </span>
          )}
          <MaintenanceBadge device={device} editable={editable} />
        </Group>
      )}
      <AdbTunnelBadge device={device} active={adbActive} />
    </Group>
  )
}

const DeviceTile = memo(function DeviceTile({device, actions, adbActive}: {
  device: Device
  actions: DeviceActions
  adbActive: boolean
}) {
  const [pending, setPending] = useState(false)
  const control = useMemo(
    () => (hasControlAccess(device) ? createControl(device, device.channel) : null), [device])

  function open(event: MouseEvent) {
    const result = actions.open(event, device)
    if (result) {
      setPending(true)
      result.finally(() => setPending(false))
    }
  }

  const content = (
    <>
      <div className={`device-photo-small ${classes.photo}`}>
        <DeviceImage src={device.enhancedImage120} alt='' loading='lazy' />
      </div>
      <div className={`device-name ${device.state === 'available' ? 'state-available' : ''} ${classes.name}`}>
        {device.enhancedName}
      </div>
      <Text size='xs' c='dimmed' truncate className={classes.model}>
        {device.enhancedModel}
      </Text>
      <TileMeta device={device} adbActive={adbActive} />
    </>
  )

  const tileClasses = [
    classes.tile
    , (device.usable || device.adminAccess || device.state === 'automation') ? '' :
      `device-is-busy ${classes.unusable}`
    , device.using ? classes.using : ''
  ].join(' ')

  const tile = (
    <li className={tileClasses} title={device.provider?.name} aria-busy={pending}>
      <div className={classes.tileBody}>
        {(device.usable || device.adminAccess || device.state === 'automation') ?
          <a href={controlHref(device)} className={classes.tileLink} onClick={open}>
            {content}
          </a> :
          <div className={classes.tileLink}>{content}</div>}
        <IosHealthBadge device={device} />
      </div>
      <div className={classes.tileFooter}>
        <StatusButton device={device} actions={actions} adbActive={adbActive} />
        {device.owner && (
          <Group gap={4} wrap='nowrap' className={classes.owner}>
            <IconUser size={12} />
            <Text size='xs' truncate>{device.owner.name || device.owner.email}</Text>
          </Group>
        )}
      </div>
      {pending && (
        <div className={classes.pending}>
          <Loader size='sm' />
        </div>
      )}
    </li>
  )

  if (!control) {
    return tile
  }

  return (
    <DeviceContextMenu device={device} control={control} onStopUsing={() => actions.stop(device, adbActive)}>
      {tile}
    </DeviceContextMenu>
  )
})

export function DeviceIconsView({devices, actions, activeAdbReservations}: {
  devices: Device[]
  actions: DeviceActions
  activeAdbReservations: ReadonlyMap<string, string>
}) {
  return (
    <ul className={`devices-icon-view ${classes.grid}`}>
      {devices.map((device) => (
        <DeviceTile key={device.serial} device={device} actions={actions}
          adbActive={matchesAdbReservation(device, activeAdbReservations)} />
      ))}
    </ul>
  )
}
