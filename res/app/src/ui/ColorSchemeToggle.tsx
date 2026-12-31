import {Tooltip, useComputedColorScheme, useMantineColorScheme} from '@mantine/core'
import {IconMoon, IconSun} from '@tabler/icons-react'
import {Button} from '@/components/ui/button'
import {useTranslation} from '@/core/i18n'
import {useColorSchemeChange} from './use-color-scheme-change'

export function ColorSchemeToggle() {
  const {t} = useTranslation()
  const {setColorScheme} = useMantineColorScheme()
  const colorScheme = useComputedColorScheme('light')
  const changeColorScheme = useColorSchemeChange()
  const label = colorScheme === 'dark' ? t('Light') : t('Dark')

  function toggle() {
    changeColorScheme(() => {
      // A queued transition may run after another click has already changed the scheme.
      const current = document.documentElement.dataset.mantineColorScheme ?? colorScheme
      setColorScheme(current === 'dark' ? 'light' : 'dark')
    })
  }

  return (
    <Tooltip label={label}>
      <Button
        variant='ghost'
        size='icon-lg'
        onClick={toggle}
        aria-label={label}
        className='stf-color-scheme'
      >
        {colorScheme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
      </Button>
    </Tooltip>
  )
}
