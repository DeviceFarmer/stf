import {ActionIcon, Stack, Text, Tooltip} from '@mantine/core'
import {IconSettings} from '@tabler/icons-react'
import {useTranslation} from '@/core/i18n'
import {WidgetCard} from '@/ui/WidgetCard'
import type {PaneProps} from '../../types'
import {keyGroups} from './special-keys'

export function AdvancedInputCard({control}: Pick<PaneProps, 'control'>) {
  const {t} = useTranslation()
  return (
    <WidgetCard title={t('Advanced Input')} icon={IconSettings} color='pink' className='stf-advanced-input'>
      <Stack gap='md'>
        {keyGroups.map((group) => (
          <div key={group.title}>
            <Text size='xs' fw={600} c='dimmed' tt='uppercase' mb={6}>{t(group.title)}</Text>
            <ActionIcon.Group>
              {group.keys.map(({key, label, icon: Icon, text, color}) => (
                <Tooltip key={key} label={t(label)}>
                  <ActionIcon
                    variant='default'
                    size='lg'
                    {...(color ? {c: `${color}.6`} : {})}
                    onClick={() => control.keyPress(key)}
                    aria-label={t(label)}
                    data-key={key}
                  >
                    {Icon ? <Icon size={16} /> : <Text span fw={700} size='sm'>{text}</Text>}
                  </ActionIcon>
                </Tooltip>
              ))}
            </ActionIcon.Group>
          </div>
        ))}
      </Stack>
    </WidgetCard>
  )
}
