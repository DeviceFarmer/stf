import {useEffect} from 'react'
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
// causes, and when the tab becomes visible, which covers a deploy of the app unit alone.
export function useVersionCheck(): void {
  useEffect(() => {
    const check = createBuildCheck({
      running: runningBuild
      , fetchServed: () => fetchServedBuild()
      , onNewBuild: notifyVersionUpdate
    })
    let lastVisibleCheck = Date.now()
    function onVisibilityChange() {
      if (document.visibilityState === 'visible' &&
        Date.now() - lastVisibleCheck >= visibleCheckIntervalMs) {
        lastVisibleCheck = Date.now()
        check()
      }
    }
    const unsubscribe = onSocket('connect', () => {
      check()
    })
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])
}

// Route error element for the pages: a page or pane whose chunk the current deploy no longer has
// fails to load, and only a reload fixes it. Other errors keep the router's default handling.
export function PageLoadError() {
  const error = useRouteError()
  if (!isChunkLoadError(error)) {
    throw error
  }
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
