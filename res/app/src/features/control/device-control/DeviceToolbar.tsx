import {ActionIcon, Divider, Group, Menu, Text, Tooltip, UnstyledButton} from '@mantine/core'
import type {ReactNode} from 'react'
import {
  IconChevronDown
  , IconDeviceMobile
  , IconDeviceMobileRotated
  , IconEye
  , IconEyeOff
  , IconRotate
  , IconRotateClockwise
  , IconX
} from '@tabler/icons-react'
import type {Device} from '@/core/devices/types'
import {canStopAdbTunnel, matchesAdbReservation} from '@/core/devices/adb-tunnels'
import {canReleaseWithoutWorker, isAutomated} from '@/core/devices/enhance'
import {useTranslation} from '@/core/i18n'
import type {DeviceActions} from './use-device-actions'
import classes from './DeviceControlPanel.module.css'
import {AdbTunnelBadge} from '@/ui/AdbTunnelBadge'
import {DeviceImage} from '@/ui/DeviceImage'

function DeviceNameMenu({device, actions}: {device: Device, actions: DeviceActions}) {
  const {activeAdbReservations, groupDevices} = actions
  const hasGroup = groupDevices.length > 0

  return (
    <Menu position='bottom-start' width={280} shadow='md' disabled={!hasGroup} withinPortal>
      <Menu.Target>
        <UnstyledButton className={`${classes.deviceName} stf-vnc-device-name unselectable`} title={device.enhancedName}>
          <DeviceImage w={36} h={24} className={classes.deviceImage} src={device.enhancedImage24} alt='' />
          <Text size='sm' fw={600} truncate className='device-name-text'>{device.enhancedName}</Text>
          <AdbTunnelBadge device={device} active={matchesAdbReservation(device, activeAdbReservations)} />
          {hasGroup && <IconChevronDown size={14} className='caret' />}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        {groupDevices.map((groupDevice) => (
          <Menu.Item
            key={groupDevice.serial}
            className='device-name-menu-element'
            leftSection={<DeviceImage w={36} h={24} className={classes.menuDeviceImage}
              src={groupDevice.enhancedImage24} alt='' />}
            rightSection={(
              <ActionIcon
                component='span'
                size='sm'
                variant='subtle'
                color='gray'
                disabled={isAutomated(groupDevice)}
                className={`${classes.kickDevice} kick-device`}
                onClick={(event) => {
                  event.stopPropagation()
                  actions.stopUsing(groupDevice)
                }}
              >
                <IconX size={14} />
              </ActionIcon>
            )}
            onClick={() => actions.controlDevice(groupDevice)}
          >
            <Text
              size='sm'
              fw={groupDevice.serial === device.serial ? 700 : 400}
              className={groupDevice.serial === device.serial ? 'current-device' : undefined}
              truncate
            >
              {groupDevice.enhancedName}
            </Text>
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  )
}

export function DeviceToolbar({
  device, actions, showScreen, onToggleScreen, readOnly = false, postureButtons, recordButton, soundButton
}: {
  device: Device
  actions: DeviceActions
  readOnly?: boolean
  showScreen: boolean
  onToggleScreen: () => void
  postureButtons?: ReactNode
  recordButton?: ReactNode
  soundButton?: ReactNode
}) {
  const {t} = useTranslation()
  const rotationSuffix = actions.rotation === null ? '' :
    ` (${t('Current rotation:')} ${actions.rotation}°)`
  const rotationDisabled = readOnly || actions.rotationDisabled
  const canRotate = device.platform !== 'iOS' || device.ios?.rotatable
  const stopAdb = canStopAdbTunnel(device, matchesAdbReservation(device, actions.activeAdbReservations))

  return (
    <div className={`${classes.toolbar} stf-vnc-navbar`}>
      <div className={classes.deviceTools} role='group' aria-label={t('Control')} tabIndex={0}>
        <DeviceNameMenu device={device} actions={actions} />
        {canRotate && <>
        <ActionIcon.Group>
          <Tooltip label={`${t('Portrait')}${rotationSuffix}`} position='bottom'>
            <ActionIcon
              size='md'
              variant={actions.currentRotation === 'portrait' ? 'filled' : 'default'}
              disabled={rotationDisabled}
              aria-label={t('Portrait')}
              aria-pressed={actions.currentRotation === 'portrait'}
              onClick={() => actions.tryToRotate('portrait')}
            >
              <IconDeviceMobile size={16} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={`${t('Landscape')}${rotationSuffix}`} position='bottom'>
            <ActionIcon
              size='md'
              variant={actions.currentRotation === 'landscape' ? 'filled' : 'default'}
              disabled={rotationDisabled}
              aria-label={t('Landscape')}
              aria-pressed={actions.currentRotation === 'landscape'}
              onClick={() => actions.tryToRotate('landscape')}
            >
              <IconDeviceMobileRotated size={16} />
            </ActionIcon>
          </Tooltip>
        </ActionIcon.Group>
        <ActionIcon.Group>
          <Tooltip label={t('Rotate Left')} position='bottom'>
            <ActionIcon
              size='md'
              variant='default'
              disabled={rotationDisabled}
              aria-label={t('Rotate Left')}
              onClick={() => actions.rotateBy(90)}
            >
              <IconRotate size={16} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label={t('Rotate Right')} position='bottom'>
            <ActionIcon
              size='md'
              variant='default'
              disabled={rotationDisabled}
              aria-label={t('Rotate Right')}
              onClick={() => actions.rotateBy(-90)}
            >
              <IconRotateClockwise size={16} />
            </ActionIcon>
          </Tooltip>
        </ActionIcon.Group>
        {postureButtons}
        </>}
        {soundButton}
      </div>
      <Group gap={6} wrap='nowrap' className={`${classes.rightButtons} stf-vnc-right-buttons`}>
        {recordButton}
        {canRotate && <Divider orientation='vertical' />}
        <Tooltip label={showScreen ? t('Hide Screen') : t('Show Screen')} position='bottom'>
          <ActionIcon
            size='md'
            variant={showScreen ? 'light' : 'filled'}
            color='cyan'
            aria-label={showScreen ? t('Hide Screen') : t('Show Screen')}
            aria-pressed={!showScreen}
            onClick={onToggleScreen}
          >
            {showScreen ? <IconEye size={16} /> : <IconEyeOff size={16} />}
          </ActionIcon>
        </Tooltip>
        <Tooltip label={t('Stop Using')} position='bottom'>
          <ActionIcon
            size='md'
            variant='light'
            color='red'
            className='stop-using btn-danger-outline'
            disabled={readOnly && !stopAdb && !canReleaseWithoutWorker(device)}
            aria-label={t('Stop Using')}
            onClick={(event) => {
              event.stopPropagation()
              actions.stopUsing(device)
            }}
          >
            <IconX size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
    </div>
  )
}
