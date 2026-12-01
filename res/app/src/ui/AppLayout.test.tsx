import {MantineProvider} from '@mantine/core'
import {ModalsProvider} from '@mantine/modals'
import {Notifications, notifications} from '@mantine/notifications'
import {act, cleanup, render, screen} from '@testing-library/react'
import {MemoryRouter} from 'react-router'
import {afterEach, expect, it, vi} from 'vitest'

type SocketHandler = (payload: any) => void
const socketHandlers = vi.hoisted(() => new Map<string, SocketHandler>())

vi.mock('@/core/app-state', () => ({
  appState: {
    config: {websocketUrl: '', stfVersion: '3.10.0'}
    , user: {email: 'bob@example.test', name: 'Bob', privilege: 'user', settings: {}}
  }
  , isAdmin: () => false
}))
vi.mock('@/core/contact', () => ({useContactEmail: () => null}))
vi.mock('@/core/users-api', () => ({
  usersApi: {getUsersAlertMessage: () => Promise.resolve({alertMessage: null})}
}))
vi.mock('@/core/socket', () => ({
  onSocket: () => () => undefined
  , getSocket: () => ({connect: vi.fn(), disconnect: vi.fn()})
  , useSocketEvent: (event: string, handler: (payload: any) => void) => {
    socketHandlers.set(event, handler)
  }
}))

import {AppLayout} from './AppLayout'

afterEach(() => {
  notifications.clean()
  cleanup()
  socketHandlers.clear()
  vi.unstubAllGlobals()
})

function renderLayout() {
  vi.stubGlobal('matchMedia', () => ({
    matches: false
    , addEventListener: vi.fn()
    , removeEventListener: vi.fn()
  }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  render(
    <MantineProvider>
      <ModalsProvider>
        <Notifications />
        <MemoryRouter initialEntries={['/control/emulator-5554']}>
          <AppLayout />
        </MemoryRouter>
      </ModalsProvider>
    </MantineProvider>
  )
}

it('notifies once per open fingerprint when an ADB key belongs to another account', async() => {
  renderLayout()
  const onConflict = socketHandlers.get('user.keys.adb.conflict')
  expect(onConflict).toBeTypeOf('function')

  act(() => {
    onConflict!({fingerprint: '8e:4f:1d', title: 'alice@host', serial: 'emulator-5554'})
    onConflict!({fingerprint: '8e:4f:1d', title: 'alice@host', serial: 'emulator-5554'})
  })

  const matches = await screen.findAllByText(
    'ADB key alice@host (8e:4f:1d) is already registered to another account.'
  )
  expect(matches).toHaveLength(1)
  expect(screen.getByText('ADB Keys')).toBeTruthy()
})

it('formats the conflict notification cleanly when the ADB key has no comment', async() => {
  renderLayout()
  const onConflict = socketHandlers.get('user.keys.adb.conflict')

  act(() => {
    onConflict!({fingerprint: 'aa:bb:cc'})
  })

  expect(await screen.findByText(
    'ADB key aa:bb:cc is already registered to another account.'
  )).toBeTruthy()
})
