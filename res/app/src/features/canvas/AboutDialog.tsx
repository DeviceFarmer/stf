import {Anchor, Group, Stack, Text} from '@mantine/core'
import {Dialog} from '@/components/ui/dialog'
import {appState} from '@/core/app-state'
import {useTranslation} from '@/core/i18n'
import {StfLogo} from '@/ui/StfLogo'

export function AboutDialog({open, onOpenChange}: {open: boolean, onOpenChange: (open: boolean) => void}) {
  const {t} = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('About')} closeLabel={t('Close')}>
      <Group wrap='nowrap'>
        <StfLogo size={88} alt='' />
        <Stack gap={4}>
          <Text fw={600}>DeviceFarmer</Text>
          <Text size='sm' c='dimmed'>{t('Version')} {appState.config.stfVersion}</Text>
          <Anchor size='sm' href='https://github.com/DeviceFarmer/stf' target='_blank' rel='noreferrer'>
            github.com/DeviceFarmer/stf
          </Anchor>
        </Stack>
      </Group>
    </Dialog>
  )
}
