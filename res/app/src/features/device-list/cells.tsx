import {memo, useState} from 'react'
import {Anchor, Group, TextInput} from '@mantine/core'
import {IconCheck, IconPencil, IconWorld, IconX} from '@tabler/icons-react'
import {Button, type ButtonProps} from '@/components/ui/button'
import {canStopAdbTunnel} from '@/core/devices/adb-tunnels'
import {statusNameAction} from '@/core/devices/enhance'
import {updateDeviceNote} from '@/core/devices/store'
import type {Device, DeviceBrowserApp} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {stateClass, stateColor} from '@/ui/device-state'
import {canStartUsing, canStopAutomation, canStopKept, controlHref, type DeviceActions} from './device-actions'
import classes from './DeviceList.module.css'
import {DeviceImage} from '@/ui/DeviceImage'

export function canShowPhoto(device: Device): boolean {
  return Boolean(device.name && device.image)
}

export const StatusButton = memo(function StatusButton({device, actions, adbActive = false}: {
  device: Device
  actions: DeviceActions
  adbActive?: boolean
}) {
  const [pending, setPending] = useState(false)
  const {t} = useTranslation()
  const stopAutomation = canStopAutomation(device)
  const release = canStopAdbTunnel(device, adbActive) || canStopKept(device)
  const actionable = Boolean(release || device.usable || device.state === 'automation') ||
    (actions.adminMode && device.state === 'busy' && Boolean(device.owner))
  const danger = release || stopAutomation
  const defaultLabel = stopAutomation ? t('Stop Automation') : statusNameAction(device.state)

  let variant: ButtonProps['variant'] = actionable ? 'outline' : 'ghost'
  if (danger) {
    variant = 'destructive-outline'
  }
  else if (device.using) {
    variant = 'default'
  }

  return (
    <Button
      variant={variant}
      className={`device-status ${stateClass(device.state)} ${actionable ? '' : classes.inert}`}
      loading={pending}
      onClick={(event) => {
        const result = actions.status(event, device, adbActive)
        if (result) {
          setPending(true)
          result.finally(() => setPending(false))
        }
      }}
    >
      {!danger && !device.using && (
        <span className={classes.stateDot} style={{background: `var(--mantine-color-${stateColor(device.state)}-6)`}} />
      )}
      {release ? t('Stop Using') : defaultLabel}
    </Button>
  )
})

export function NameLink({device, label, actions, userEmail}: {
  device: Device
  label: string
  actions: DeviceActions
  userEmail: string
}) {
  const mine = Boolean(device.using && device.owner?.email === userEmail)
  if (!mine && !device.adminAccess && device.state !== 'automation' && !canStartUsing(device)) {
    return <span className='device-product-name-unusable'>{label}</span>
  }
  return (
    <Anchor
      href={controlHref(device)}
      size='sm'
      className={mine ? 'device-product-name-using' : 'device-product-name-usable'}
      fw={mine ? 600 : undefined}
      onClick={(event) => actions.open(event, device)}
    >
      {label}
    </Anchor>
  )
}

export function ModelCell({device, label, onImage}: {
  device: Device
  label: string
  onImage: (device: Device) => void
}) {
  const zoomable = canShowPhoto(device)
  return (
    <Group gap={8} wrap='nowrap'>
      <span className='device-small-image'>
        <DeviceImage
          src={device.enhancedImage24}
          w={36} h={24}
          alt=''
          loading='lazy'
          className={`device-small-image-img ${classes.smallImage} ${zoomable ? classes.zoomable : ''}`}
          onClick={zoomable ? () => onImage(device) : undefined}
        />
      </span>
      <span>{label}</span>
    </Group>
  )
}

const BUNDLED_BROWSER_ICONS = new Set([
  'chrome'
, 'chromium'
, 'firefox'
, 'edge'
, 'opera'
, 'brave'
, 'vivaldi'
, 'samsung'
, 'duckduckgo'
, 'yandex'
])

export function BrowserIcons({apps}: {apps: DeviceBrowserApp[]}) {
  const sorted = apps.slice().sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
  return (
    <span className={`device-browser-list ${classes.browsers}`}>
      {sorted.map((app) => (
        app.type && BUNDLED_BROWSER_ICONS.has(app.type) ? (
          <img
            key={app.id}
            src={`/static/app/browsers/icon/${app.type}.svg`}
            width={18}
            height={18}
            title={app.developer ? `${app.name} (${app.developer})` : app.name}
            alt={app.name}
          />
        ) : (
          <IconWorld
            key={app.id}
            size={18}
            title={app.developer ? `${app.name} (${app.developer})` : app.name}
            aria-label={app.name}
          />
        )
      ))}
    </span>
  )
}

export function ExternalLink({label, href}: {label: string, href?: string | undefined}) {
  if (!href) {
    return <>{label}</>
  }
  return (
    <Anchor href={href} target='_blank' rel='noreferrer' size='sm'>
      {label}
    </Anchor>
  )
}

export function NoteCell({device}: {device: Device}) {
  const {t} = useTranslation()
  const [draft, setDraft] = useState<string | null>(null)

  function save(note: string) {
    updateDeviceNote(device.serial, note)
    setDraft(null)
  }

  if (draft !== null) {
    return (
      <Group gap={4} wrap='nowrap'>
        <TextInput
          size='xs'
          autoFocus
          value={draft}
          aria-label={t('Notes')}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              save(draft)
            }
            else if (event.key === 'Escape') {
              setDraft(null)
            }
          }}
        />
        <Button variant='secondary' size='icon' onClick={() => save(draft)} aria-label={t('Save')}>
          <IconCheck size={14} />
        </Button>
        <Button variant='ghost' size='icon' onClick={() => setDraft(null)} aria-label={t('Cancel')}>
          <IconX size={14} />
        </Button>
      </Group>
    )
  }

  return (
    <Group gap={6} wrap='nowrap' className={`device-note ${classes.note}`}>
      <span>{device.notes || ''}</span>
      <Button
        variant='ghost'
        size='icon'
        className={`device-note-edit ${classes.noteEdit}`}
        onClick={() => setDraft(device.notes || '')}
        aria-label={t('Notes')}
      >
        <IconPencil size={12} />
      </Button>
    </Group>
  )
}
