import {useState} from 'react'
import {ActionIcon, ThemeIcon, Tooltip} from '@mantine/core'
import {IconTool} from '@tabler/icons-react'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {currentUser} from '@/core/user'
import {toggleMaintenance} from './maintenance'
import {notifyFailure} from './notify'

// Administrators get the toggle without admin mode: flagging takes the device from nobody
export function isAdmin(): boolean {
  return currentUser.privilege === 'admin'
}

/**
 * Who flagged the device for maintenance and why, also while someone still holds it. With
 * `editable`, for administrators, it is a button that starts or ends maintenance, and it shows
 * on every device.
 */
export function MaintenanceBadge({device, editable = false}: {device: Device, editable?: boolean}) {
  const {t} = useTranslation()
  const [pending, setPending] = useState(false)
  const maintenance = device.maintenance
  if (!maintenance && !editable) {
    return null
  }
  const label = maintenance ? t('Maintenance: {{reason}} ({{name}}, {{since}})', {
    reason: maintenance.reason
    , name: maintenance.name || maintenance.email
    , since: new Date(maintenance.since).toLocaleString()
  }) : t('Start maintenance')

  if (editable) {
    return (
      <Tooltip label={maintenance ? `${label} · ${t('Click to end maintenance')}` : label}
        multiline maw={320} withArrow openDelay={maintenance ? 0 : 500}>
        <ActionIcon
          color={maintenance ? 'red' : 'gray'}
          variant={maintenance ? 'light' : 'subtle'}
          size='sm'
          radius='xl'
          className={maintenance ? 'device-maintenance-badge device-maintenance-end' :
            'device-maintenance-start'}
          style={{flexShrink: 0}}
          loading={pending}
          aria-label={maintenance ? t('End maintenance') : label}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setPending(true)
            toggleMaintenance(device)
              .catch((error: unknown) => notifyFailure(error, t('Error')))
              .finally(() => setPending(false))
          }}
        >
          <IconTool size={12} />
        </ActionIcon>
      </Tooltip>
    )
  }

  return (
    <Tooltip label={label} multiline maw={320} withArrow>
      <ThemeIcon
        color='red'
        variant='light'
        size='sm'
        radius='xl'
        className='device-maintenance-badge'
        style={{flexShrink: 0}}
        role='img'
        aria-label={label}
      >
        <IconTool size={12} />
      </ThemeIcon>
    </Tooltip>
  )
}
