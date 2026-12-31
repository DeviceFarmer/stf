import {useState} from 'react'
import {Group, Stack, Text, Textarea} from '@mantine/core'
import {modals} from '@mantine/modals'
import {IconTool} from '@tabler/icons-react'
import {Button} from '@/components/ui/button'
import {devicesApi} from '@/core/devices-api'
import type {Device} from '@/core/devices/types'
import {translate} from '@/core/i18n'
import {ModalTitle, openConfirm} from './modals'

// The API refuses longer reasons; longer notes belong in the device notes
export const maxMaintenanceReason = 500

function ReasonForm({onSubmit, onCancel}: {
  onSubmit: (reason: string) => void
  onCancel: () => void
}) {
  const [reason, setReason] = useState('')
  const trimmed = reason.trim()
  return (
    <form onSubmit={(event) => {
      event.preventDefault()
      if (trimmed) {
        onSubmit(trimmed)
      }
    }}>
      <Stack>
        <Text size='sm'>
          {translate('Nobody but an administrator can use the device until maintenance ends. Whoever uses it now keeps it until they stop.')}
        </Text>
        <Textarea
          label={translate('Reason')}
          className='device-maintenance-reason'
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
          maxLength={maxMaintenanceReason}
          rows={3}
          data-autofocus
          required
        />
        <Group justify='flex-end'>
          <Button variant='outline' onClick={onCancel}>{translate('Cancel')}</Button>
          <Button type='submit' variant='destructive' disabled={!trimmed}>
            {translate('Start maintenance')}
          </Button>
        </Group>
      </Stack>
    </form>
  )
}

/** Asks for a reason; resolves to it, or to null when cancelled. */
export function askMaintenanceReason(device: Device): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false
    const settle = (value: string | null) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    const id = modals.open({
      title: <ModalTitle icon={IconTool} color='red'
        title={translate('Maintenance for {{device}}', {device: device.enhancedName || device.serial})} />
      , centered: true
      , onClose: () => settle(null)
      , children: (
        <ReasonForm
          onSubmit={(reason) => {
            settle(reason)
            modals.close(id)
          }}
          onCancel={() => modals.close(id)}
        />
      )
    })
  })
}

/** Starts maintenance after asking why, or ends it after confirming. Resolves once done. */
export async function toggleMaintenance(device: Device): Promise<void> {
  if (device.maintenance) {
    const confirmed = await openConfirm({
      title: translate('End maintenance')
      , message: translate('Let everyone use {{device}} again?', {device: device.enhancedName || device.serial})
      , confirmLabel: translate('End maintenance')
    })
    if (confirmed) {
      await devicesApi.endMaintenance(device.serial)
    }
    return
  }
  const reason = await askMaintenanceReason(device)
  if (reason) {
    await devicesApi.startMaintenance(device.serial, reason)
  }
}
