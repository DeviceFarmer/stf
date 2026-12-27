import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {NavLink, Outlet, useLocation, useNavigate, useOutletContext} from 'react-router'
import {
  ActionIcon
  , Alert
  , AppShell
  , Badge
  , Box
  , Burger
  , Group
  , SegmentedControl
  , Stack
  , Text
  , Tooltip
  , UnstyledButton
} from '@mantine/core'
import {useDisclosure, useReducedMotion, useWindowEvent} from '@mantine/hooks'
import {notifications} from '@mantine/notifications'
import {
  IconDeviceMobile
  , IconHelpCircle
  , IconLayoutGrid
  , IconLogout
  , IconMail
  , IconSettings
  , IconSitemap
} from '@tabler/icons-react'
import {alertLevelColors, type AlertMessage} from '@/core/alert-message'
import {appState, isAdmin} from '@/core/app-state'
import {useContactEmail} from '@/core/contact'
import {gettext, languageSettingKey, setLanguage, useTranslation} from '@/core/i18n'
import {getSocket, onSocket, useSocketEvent} from '@/core/socket'
import {useSetting, useSettingsStore} from '@/core/settings'
import {acceptAdbKey} from '@/core/user'
import {usersApi} from '@/core/users-api'
import {ColorSchemeToggle} from './ColorSchemeToggle'
import {basicMode, useAdminMode, usePlatform, useStandalone} from './modes'
import {closeSocketDisconnected, openAddAdbKey, openSocketDisconnected} from './modals'
import {notifyFailure} from './notify'
import {queryClient} from './Providers'
import {StfLogo} from './StfLogo'
import {animateContentFade} from './use-content-fade'
import {useVersionCheck} from './version-update'
import classes from './AppLayout.module.css'

const headerHeight = 56
const alertStripHeight = 36

type SectionReady = (name: string | undefined) => (() => void) | undefined

export function SectionContent({name, children}: {name: string | undefined, children: ReactNode}) {
  const onReady = useOutletContext<SectionReady | null>()
  useLayoutEffect(() => onReady?.(name), [name, onReady])
  return children
}

const konami = [
  'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown'
  , 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'Enter'
]

const typingTags = new Set(['INPUT', 'SELECT', 'TEXTAREA'])

function isTypingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || typingTags.has(target.tagName))
}

function useLanguageSync() {
  const selected = useSettingsStore((state) => state.settings[languageSettingKey]) as
    string | undefined
  useEffect(() => {
    setLanguage(selected)
  }, [selected])
}

function useKonamiAdminToggle() {
  const [adminMode, setAdminMode] = useAdminMode()
  const {t} = useTranslation()
  const position = useRef(0)

  useWindowEvent('keydown', (event) => {
    if (isTypingTarget(event.target)) {
      return
    }
    position.current = event.key === konami[position.current] ? position.current + 1 : Number(event.key === konami[0])
    if (position.current === konami.length) {
      position.current = 0
      const next = !adminMode
      setAdminMode(next)
      notifications.show({
        message: next ?
          t('Admin mode has been enabled.') :
          t('Admin mode has been disabled.')
      })
    }
  })
}

function useSocketState() {
  const {t} = useTranslation()

  useEffect(() => {
    let hasFailedOnce = false
    let hasConnected = false
    function lost(message: string) {
      hasFailedOnce = true
      openSocketDisconnected(message)
    }
    const unsubscribers = [
      onSocket('connect', () => {
        hasConnected = true
        if (hasFailedOnce) {
          queryClient.invalidateQueries()
          closeSocketDisconnected()
          notifications.show({
            color: 'green'
            , title: 'WebSocket'
            , message: t('Connected successfully.')
            , autoClose: 2000
          })
        }
      })
      , onSocket('disconnect', (reason?: string) => {
        if (reason === 'io server disconnect') {
          getSocket().connect()
        }
        lost(gettext('Socket connection was lost'))
      })
      , onSocket('connect_error', (err?: Error) => {
        // Only a reconnect that is refused for lack of a valid session sends the
        // user back to sign in; a failure on first load keeps the old behaviour.
        if (hasConnected &&
          (err?.message === 'Missing authorization token' || err?.message === 'Invalid user')) {
          window.location.href = '/'
          return
        }
        lost(gettext('Error'))
      })
      , onSocket('error', () => lost(gettext('Error')))
    ]
    function unbind() {
      unsubscribers.forEach((unsubscribe) => unsubscribe())
    }
    function onBeforeUnload(event: BeforeUnloadEvent) {
      // The user is asked first and may stay.
      if (!event.defaultPrevented) {
        unbind()
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      unbind()
    }
  }, [t])
}

function useAlertMessage(): AlertMessage | null {
  const adminAlert = useSettingsStore((state) => state.settings.alertMessage) as
    AlertMessage | undefined
  const [userAlert, setUserAlert] = useState<AlertMessage | null>(null)

  useEffect(() => {
    if (!isAdmin()) {
      usersApi.getUsersAlertMessage()
        .then((response) => setUserAlert(response.alertMessage))
        .catch(() => undefined)
    }
  }, [])

  useSocketEvent('user.menu.users.updated', (message: {user: any}) => {
    if (message.user?.privilege === 'admin') {
      setUserAlert(message.user.settings?.alertMessage || null)
    }
  })

  return isAdmin() ? adminAlert || userAlert : userAlert
}

function logout() {
  for (const part of document.cookie.split(';')) {
    const name = part.split('=')[0]!.trim()
    if (name) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
    }
  }
  window.location.href = '/'
  setTimeout(() => getSocket().disconnect(), 100)
}

function NavItem({to, icon, label, accessKey}: {
  to: string
  icon: React.ReactNode
  label: string
  accessKey?: string | undefined
}) {
  return (
    <NavLink
      to={to}
      accessKey={accessKey}
      className={({isActive}) => `${classes.link} ${isActive ? classes.active : ''}`}
    >
      {icon}
      <span>{label}</span>
    </NavLink>
  )
}

export function AppLayout() {
  const {t} = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const standalone = useStandalone()
  const [lastUsedDevice] = useSetting<string | undefined>('lastUsedDevice', undefined)
  const [platform, setPlatform] = usePlatform()
  const contactEmail = useContactEmail()
  const [opened, {toggle, close}] = useDisclosure(false)
  const alertMessage = useAlertMessage()
  const hideMenu = basicMode || standalone
  const isControlRoute = location.pathname.startsWith('/control')
  const mainRef = useRef<HTMLElement>(null)
  const previousSection = useRef<string | undefined>(undefined)
  const reducedMotion = useReducedMotion(undefined, {getInitialValueInEffect: false})
  const onSectionReady = useCallback<SectionReady>((name) => {
    const previous = previousSection.current
    previousSection.current = name
    if (!previous || !name || previous === name || reducedMotion) {
      return
    }
    const animation = animateContentFade(mainRef.current)
    return () => animation?.cancel()
  }, [reducedMotion])

  useLanguageSync()
  useKonamiAdminToggle()
  useSocketState()
  useVersionCheck()

  useSocketEvent('user.keys.adb.confirm', (data: {serial?: string, fingerprint: string, title: string}) => {
    // The whole payload goes back, so the server can fail this device's pending connection on conflict
    openAddAdbKey(data).then((accepted) => {
      if (accepted) {
        acceptAdbKey(data)
      }
    })
  })

  useSocketEvent('user.keys.adb.conflict', (data: {fingerprint: string, title?: string | null}) => {
    const key = data.title ? `${data.title} (${data.fingerprint})` : data.fingerprint
    notifyFailure(
      t('ADB key {{key}} is already registered to another account.', {key})
      , t('ADB Keys')
      , {id: `adb-key-conflict:${data.fingerprint}`, autoClose: false}
    )
  })

  useEffect(() => {
    close()
  }, [location.pathname, close])

  const links = [
    lastUsedDevice ? {
      to: `/control/${lastUsedDevice}`
      , icon: <IconDeviceMobile size={18} />
      , label: t('Control')
    } : null
    , {to: '/devices', icon: <IconSitemap size={18} />, label: t('Devices'), accessKey: '1'}
    , {to: '/groups', icon: <IconLayoutGrid size={18} />, label: t('Groups')}
    , {to: '/settings', icon: <IconSettings size={18} />, label: t('Settings')}
  ].filter(Boolean) as Array<{to: string, icon: React.ReactNode, label: string, accessKey?: string}>

  if (hideMenu) {
    return (
      <Box className='fill-height'>
        <Outlet />
      </Box>
    )
  }

  const alertActive = alertMessage?.activation === 'True'
  const alertColor = alertLevelColors[alertMessage?.level || ''] || 'blue'

  return (
    <AppShell
      header={{height: alertActive ? {base: headerHeight + alertStripHeight, md: headerHeight} : headerHeight}}
      navbar={{width: 260, breakpoint: 'sm', collapsed: {desktop: true, mobile: !opened}}}
      padding={0}
      className='fill-height'
    >
      <AppShell.Header className='stf-menu'>
        <Group h={headerHeight} px='md' justify='space-between' wrap='nowrap'>
          <Group gap='lg' wrap='nowrap' className={classes.navigation}>
            <Burger opened={opened} onClick={toggle} hiddenFrom='sm' size='sm' />
            <UnstyledButton onClick={() => navigate('/devices')} className={classes.logo}>
              <StfLogo size={28} alt='' />
              <Text component='span' fw={700} size='lg' truncate>DeviceFarmer</Text>
            </UnstyledButton>
            <Group gap={4} visibleFrom='sm' wrap='nowrap'>
              {links.map((link) => <NavItem key={link.to} {...link} />)}
            </Group>
          </Group>

          {alertActive && (
            <Alert
              visibleFrom='md'
              className={`stf-alert-banner ${classes.banner}`}
              color={alertColor}
              variant='light'
              p={6}
            >
              <Text size='sm' fw={500} ta='center'>{t(alertMessage.data)}</Text>
            </Alert>
          )}

          <Group gap='xs' wrap='nowrap'>
            {isControlRoute && (
              <SegmentedControl
                size='xs'
                className='stf-nav-web-native-button'
                value={platform}
                onChange={setPlatform}
                data={[
                  {value: 'web', label: t('Web')}
                  , {value: 'native', label: t('Native')}
                ]}
                visibleFrom='sm'
              />
            )}
            {contactEmail && (
              <Tooltip label={t('Contact Support')}>
                <ActionIcon
                  variant='subtle'
                  color='gray'
                  size='lg'
                  component='a'
                  href={`mailto:${contactEmail}`}
                  aria-label={t('Contact Support')}
                >
                  <IconMail size={18} />
                </ActionIcon>
              </Tooltip>
            )}
            <Tooltip label={t('Help')}>
              <ActionIcon
                variant='subtle'
                color='gray'
                size='lg'
                onClick={() => navigate('/help')}
                aria-label={t('Help')}
                accessKey='6'
              >
                <IconHelpCircle size={18} />
              </ActionIcon>
            </Tooltip>
            <ColorSchemeToggle />
            <Tooltip label={t('Logout')}>
              <ActionIcon
                variant='subtle'
                color='gray'
                size='lg'
                onClick={logout}
                aria-label={t('Logout')}
                className='stf-logout'
              >
                <IconLogout size={18} />
              </ActionIcon>
            </Tooltip>
            <Badge variant='light' color='gray' tt='none' className='version-text' visibleFrom='xs'>
              v{appState.config.stfVersion}
            </Badge>
          </Group>
        </Group>
        {alertActive && (
          <Alert
            hiddenFrom='md'
            radius={0}
            className={`stf-alert-strip ${classes.strip}`}
            color={alertColor}
            variant='light'
            px='md'
            py={0}
          >
            <Text size='xs' fw={500} ta='center' lineClamp={2}>{t(alertMessage.data)}</Text>
          </Alert>
        )}
      </AppShell.Header>

      <AppShell.Navbar p='md'>
        <Stack gap={4}>
          {links.map((link) => <NavItem key={link.to} {...link} accessKey={undefined} />)}
        </Stack>
      </AppShell.Navbar>

      <AppShell.Main ref={mainRef} className={classes.main}>
        <Outlet context={onSectionReady} />
      </AppShell.Main>
    </AppShell>
  )
}
