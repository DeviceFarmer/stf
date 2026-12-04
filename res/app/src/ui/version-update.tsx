import {Component, useEffect, type ReactNode} from 'react'
import {Button, Center, Group, Stack, Text} from '@mantine/core'
import {notifications} from '@mantine/notifications'
import {IconRefresh} from '@tabler/icons-react'
import {useRouteError} from 'react-router'
import {createBuildCheck, fetchServedBuild, isChunkLoadError, runningBuild} from '@/core/build-version'
import {translate} from '@/core/i18n'
import {onSocket} from '@/core/socket'

const notificationId = 'stf-version-update'
// A tab coming back to the foreground checks at most this often
const visibleCheckIntervalMs = 60_000
// A visible tab also checks this often: the app unit can be deployed without a websocket
// reconnect, and a check right after a reconnect can still reach the old or a restarting app unit
const periodicCheckIntervalMs = 5 * 60_000

function reload() {
  // Keeps the current route, so a user on a control page comes back to the same device
  window.location.reload()
}

function ReloadButton() {
  return (
    <Button size='xs' variant='filled' leftSection={<IconRefresh size={14} />} onClick={reload}>
      {translate('Reload')}
    </Button>
  )
}

export function notifyVersionUpdate(): void {
  notifications.hide(notificationId)
  notifications.show({
    id: notificationId
    , color: 'blue'
    , autoClose: false
    , title: translate('Version Update')
    , message: (
      <Stack gap='xs' align='flex-start'>
        <Text size='sm'>{translate('A new version of STF is available')}</Text>
        <ReloadButton />
      </Stack>
    )
  })
}

// Checks the deployed UI build when the websocket (re)connects, which a deploy of the whole stack
// causes, when the tab comes back to the foreground, and periodically while it is visible.
export function useVersionCheck(): void {
  useEffect(() => {
    const check = createBuildCheck({
      running: runningBuild
      , fetchServed: () => fetchServedBuild()
      , onNewBuild: notifyVersionUpdate
    })
    let lastCheck = Date.now()
    function checkNow() {
      lastCheck = Date.now()
      check()
    }
    function checkIfVisible(minimumIntervalMs: number) {
      if (document.visibilityState === 'visible' && Date.now() - lastCheck >= minimumIntervalMs) {
        checkNow()
      }
    }
    function onVisibilityChange() {
      checkIfVisible(visibleCheckIntervalMs)
    }
    const unsubscribe = onSocket('connect', checkNow)
    const timer = setInterval(() => checkIfVisible(periodicCheckIntervalMs), periodicCheckIntervalMs)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      unsubscribe()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])
}

function ReloadPrompt() {
  return (
    <Center className='fill-height'>
      <Stack align='center'>
        <Text>{translate('A new version of STF is available')}</Text>
        <Group justify='center'>
          <ReloadButton />
        </Group>
      </Stack>
    </Center>
  )
}

// Route error element for the pages: a page whose chunk the current deploy no longer has fails to
// load, and only a reload fixes it. Other errors keep the router's default handling.
export function PageLoadError() {
  const error = useRouteError()
  if (!isChunkLoadError(error)) {
    throw error
  }
  return <ReloadPrompt />
}

// The same for a part of a page (a control pane), so the rest of it, such as the device screen of
// a running session, stays up. Other errors propagate unchanged.
export class ChunkLoadBoundary extends Component<{children: ReactNode}, {error: unknown}> {
  state = {error: null as unknown}

  static getDerivedStateFromError(error: unknown) {
    return {error}
  }

  render() {
    const {error} = this.state
    if (error === null) {
      return this.props.children
    }
    if (!isChunkLoadError(error)) {
      // A boundary does not catch its own render, so this reaches the next one up
      throw error
    }
    return <ReloadPrompt />
  }
}
