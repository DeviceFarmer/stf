import {List, Stack, Text} from '@mantine/core'
import {Dialog} from '@/components/ui/dialog'
import {useTranslation} from '@/core/i18n'

/** Devices are not added by hand: a provider finds them. This tells the user what that takes. */
export function AddDeviceDialog({open, onOpenChange}: {open: boolean, onOpenChange: (open: boolean) => void}) {
  const {t} = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('Connect a device')} closeLabel={t('Close')}>
      <Stack gap='sm'>
        <List type='ordered' size='sm' spacing='xs'>
          <List.Item>{t('On an Android device, turn on USB debugging in the developer options.')}</List.Item>
          <List.Item>{t('Connect the device by USB to a computer that runs an STF provider.')}</List.Item>
          <List.Item>{t('Unlock the device and accept the prompt to trust the computer.')}</List.Item>
        </List>
        <Text size='sm' c='dimmed'>{t('The device then shows up in the list on its own.')}</Text>
      </Stack>
    </Dialog>
  )
}
