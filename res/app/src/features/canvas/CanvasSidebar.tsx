import {useState} from 'react'
import {Link, useLocation, useNavigate} from 'react-router'
import {Text, Tooltip, useMantineColorScheme, type MantineColorScheme} from '@mantine/core'
import {
  IconChevronDown
  , IconEye
  , IconEyeOff
  , IconLayoutBoard
  , IconLayoutGrid
  , IconPlugX
  , IconPlus
  , IconSection
  , IconSettings
} from '@tabler/icons-react'
import type {CanvasSection} from '@/components/composite/workspace/canvas'
import type {FrameBoxes} from '@/components/composite/workspace/frame-box'
import {LayerList, LayerTool, type LayerItem} from '@/components/composite/workspace/layer-list'
import {NavList, NavListItem} from '@/components/composite/workspace/nav-list'
import {PanelSection} from '@/components/composite/workspace/panel-section'
import {parentOf} from '@/components/composite/workspace/section-box'
import {SidePanelContent, SidePanelFooter, SidePanelHeader} from '@/components/composite/workspace/side-panel'
import {Avatar} from '@/components/ui/avatar'
import {Button} from '@/components/ui/button'
import {
  Menu
  , MenuContent
  , MenuItem
  , MenuRadioGroup
  , MenuRadioItem
  , MenuSeparator
  , MenuSub
  , MenuSubContent
  , MenuSubTrigger
  , MenuTrigger
} from '@/components/ui/menu'
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs'
import {appState} from '@/core/app-state'
import {useContactEmail} from '@/core/contact'
import {isUnreachable} from '@/core/devices/enhance'
import {useTranslation} from '@/core/i18n'
import {logout} from '@/core/logout'
import {currentUser} from '@/core/user'
import {DeviceImage} from '@/ui/DeviceImage'
import {StfLogo} from '@/ui/StfLogo'
import {useColorSchemeChange} from '@/ui/use-color-scheme-change'
import {AboutDialog} from './AboutDialog'
import {AddDeviceDialog} from './AddDeviceDialog'
import type {CanvasDevices} from './use-canvas-devices'

interface SidebarProps extends Omit<CanvasDevices, 'onShowAll'> {
  sections: CanvasSection[]
  frameBoxes: FrameBoxes
  selected: string[]
  onSelect: (serial: string, additive: boolean) => void
  highlighted: string | null
  onHover: (id: string | null) => void
}

/** The menu under the name of the app. */
export function CanvasMenu() {
  const {t} = useTranslation()
  const navigate = useNavigate()
  const contactEmail = useContactEmail()
  const {colorScheme, setColorScheme} = useMantineColorScheme()
  const changeColorScheme = useColorSchemeChange()
  const [aboutOpen, setAboutOpen] = useState(false)

  return (
    <>
      <Menu>
        <MenuTrigger>
          <Button variant='ghost' size='lg'><StfLogo size={28} alt='' />DeviceFarmer<IconChevronDown /></Button>
        </MenuTrigger>
        <MenuContent>
          <MenuSub>
            <MenuSubTrigger>{t('Change theme')}</MenuSubTrigger>
            <MenuSubContent>
              <MenuRadioGroup value={colorScheme}
                onValueChange={(value) => changeColorScheme(() => setColorScheme(value as MantineColorScheme))}>
                <MenuRadioItem value='light'>{t('Light')}</MenuRadioItem>
                <MenuRadioItem value='dark'>{t('Dark')}</MenuRadioItem>
                <MenuRadioItem value='auto'>{t('System')}</MenuRadioItem>
              </MenuRadioGroup>
            </MenuSubContent>
          </MenuSub>
          <MenuSeparator />
          <MenuItem onSelect={() => navigate('/help')}>{t('Help')}</MenuItem>
          {contactEmail && (
            <MenuItem onSelect={() => window.location.assign(`mailto:${contactEmail}`)}>
              {t('Contact Support')}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem disabled>{t('Version')} {appState.config.stfVersion}</MenuItem>
          <MenuItem onSelect={() => setAboutOpen(true)}>{t('About')}</MenuItem>
        </MenuContent>
      </Menu>
      <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
    </>
  )
}

function Pages() {
  const {t} = useTranslation()
  const {pathname} = useLocation()
  const groups = pathname.startsWith('/canvas/groups')
  const settings = pathname.startsWith('/canvas/settings')
  return (
    <PanelSection title={t('Pages')}>
      <NavList aria-label={t('Pages')}>
        <NavListItem icon={<IconLayoutBoard />} active={!groups && !settings}>
          <Link to='/canvas'>{t('All devices')}</Link>
        </NavListItem>
        <NavListItem icon={<IconLayoutGrid />} active={groups}>
          <Link to='/canvas/groups'>{t('Groups')}</Link>
        </NavListItem>
        <NavListItem icon={<IconSettings />} active={settings}>
          <Link to='/canvas/settings'>{t('Settings')}</Link>
        </NavListItem>
      </NavList>
    </PanelSection>
  )
}

function Devices({devices, hidden, sections, frameBoxes, selected, onSelect, highlighted, onHover, onReorder,
  onToggleHidden}: SidebarProps) {
  const {t} = useTranslation()
  const [addOpen, setAddOpen] = useState(false)
  const sectionBoxes = Object.fromEntries(sections.map(({id, box}) => [id, box]))

  /** The rows in a section, or in none, and under each section the rows in it. */
  function rowsIn(parent: string | undefined, depth: number): LayerItem[] {
    const isHere = (id: string) => parentOf(id, sectionBoxes, frameBoxes) === parent
    return [
      ...sections.filter(({id}) => isHere(id)).flatMap(({id, label}) => [
        {id, label, depth, icon: <IconSection />}
        , ...rowsIn(id, depth + 1)
      ])
      , ...devices.filter(({serial}) => isHere(serial)).map((device) => ({
        id: device.serial
        , label: device.enhancedName || device.serial
        , description: device.serial
        , depth
        , icon: <DeviceImage src={device.enhancedImage24} w={20} h={20} alt='' />
        , muted: hidden.includes(device.serial)
        , ...(isUnreachable(device) ? {
          inactive: true
          , badge: <IconPlugX role='img' aria-label={device.enhancedStatePassive} />
        } : {})
        , pending: device.state === 'preparing'
      }))
    ]
  }
  const add = (
    <Tooltip label={t('Connect a device')}>
      <Button variant='ghost' size='icon' aria-label={t('Connect a device')} onClick={() => setAddOpen(true)}>
        <IconPlus />
      </Button>
    </Tooltip>
  )

  return (
    <PanelSection title={t('Devices')} actions={add}>
      <LayerList aria-label={t('Devices')} items={rowsIn(undefined, 0)} selected={selected} onSelect={onSelect}
        highlighted={highlighted} onHover={onHover} onReorder={onReorder}
        tools={({id}) => !sectionBoxes[id] && (
          <LayerTool label={hidden.includes(id) ? t('Show') : t('Hide')} pinned={hidden.includes(id)}
            onClick={() => onToggleHidden(id)}>
            {hidden.includes(id) ? <IconEyeOff /> : <IconEye />}
          </LayerTool>
        )} />
      <AddDeviceDialog open={addOpen} onOpenChange={setAddOpen} />
    </PanelSection>
  )
}

export function CanvasSidebar(props: SidebarProps) {
  const {t} = useTranslation()
  const navigate = useNavigate()
  return (
    <>
      <SidePanelHeader>
        <Tabs value='canvas' onValueChange={() => navigate('/devices')}>
          <TabsList aria-label={t('View')}>
            <TabsTrigger value='canvas'>{t('Canvas')}</TabsTrigger>
            <TabsTrigger value='classic'>{t('Switch to classic')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </SidePanelHeader>
      <SidePanelContent>
        <Pages />
        <Devices {...props} />
      </SidePanelContent>
      <SidePanelFooter>
        <Menu side='top'>
          <MenuTrigger>
            <Button variant='ghost' size='lg'>
              <Avatar name={currentUser.name} />
              <Text span inherit truncate>{currentUser.name}</Text>
              <IconChevronDown />
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={logout}>{t('Logout')}</MenuItem>
          </MenuContent>
        </Menu>
      </SidePanelFooter>
    </>
  )
}
