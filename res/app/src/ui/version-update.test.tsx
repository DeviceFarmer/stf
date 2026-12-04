import {MantineProvider} from '@mantine/core'
import {Notifications, notifications} from '@mantine/notifications'
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react'
import {createMemoryRouter, RouterProvider} from 'react-router'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'

type Handler = () => void
const socketHandlers = vi.hoisted(() => new Map<string, Handler>())
const build = vi.hoisted(() => ({served: 'new' as string | undefined, calls: 0}))

vi.mock('@/core/socket', () => ({
  onSocket: (event: string, handler: () => void) => {
    socketHandlers.set(event, handler)
    return () => socketHandlers.delete(event)
  }
}))
vi.mock('@/core/build-version', async(importOriginal) => ({
  ...await importOriginal<typeof import('@/core/build-version')>()
  , runningBuild: 'old'
  , fetchServedBuild: async() => {
    build.calls++
    return build.served
  }
}))

import {ChunkLoadBoundary, PageLoadError, useVersionCheck} from './version-update'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false
    , addEventListener: vi.fn()
    , removeEventListener: vi.fn()
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  notifications.clean()
  cleanup()
  socketHandlers.clear()
  build.served = 'new'
  build.calls = 0
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function Checker() {
  useVersionCheck()
  return null
}

function renderChecker() {
  render(<MantineProvider><Notifications /><Checker /></MantineProvider>)
}

async function flush() {
  await act(async() => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

it('offers a reload once after a reconnect finds a new build, keeping the route', async() => {
  const reload = vi.fn()
  vi.spyOn(window, 'location', 'get').mockReturnValue({...window.location, reload})
  renderChecker()
  socketHandlers.get('connect')!()
  await flush()
  expect(await screen.findByText('A new version of STF is available')).toBeTruthy()
  socketHandlers.get('connect')!()
  await flush()
  expect(screen.getAllByText('A new version of STF is available')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', {name: 'Reload'}))
  expect(reload).toHaveBeenCalledTimes(1)
})

it('stays quiet while the deployed build is the running one', async() => {
  build.served = 'old'
  renderChecker()
  socketHandlers.get('connect')!()
  await flush()
  expect(build.calls).toBe(1)
  expect(screen.queryByText('A new version of STF is available')).toBeNull()
})

it('checks a tab coming back to the foreground at most once a minute', async() => {
  vi.useFakeTimers({toFake: ['Date']})
  build.served = 'old'
  renderChecker()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.setSystemTime(Date.now() + 30_000)
  document.dispatchEvent(new Event('visibilitychange'))
  expect(build.calls).toBe(0)
  vi.setSystemTime(Date.now() + 31_000)
  document.dispatchEvent(new Event('visibilitychange'))
  document.dispatchEvent(new Event('visibilitychange'))
  expect(build.calls).toBe(1)
})

it('checks a visible tab every five minutes, so a missed or failed check is caught later', async() => {
  vi.useFakeTimers({toFake: ['Date', 'setInterval', 'clearInterval']})
  build.served = undefined
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  renderChecker()
  socketHandlers.get('connect')!()
  expect(build.calls).toBe(1)
  build.served = 'new'
  visibility.mockReturnValue('hidden')
  await act(async() => {
    await vi.advanceTimersByTimeAsync(5 * 60_000)
  })
  expect(build.calls).toBe(1)
  visibility.mockReturnValue('visible')
  await act(async() => {
    await vi.advanceTimersByTimeAsync(5 * 60_000)
  })
  expect(build.calls).toBe(2)
  vi.useRealTimers()
  expect(await screen.findByText('A new version of STF is available')).toBeTruthy()
})

function renderPage(fail: () => never) {
  function Broken(): null {
    fail()
  }
  const router = createMemoryRouter([
    {
      path: '/'
      , errorElement: <p>root boundary</p>
      , children: [{errorElement: <PageLoadError />, children: [{index: true, element: <Broken />}]}]
    }
  ])
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  render(<MantineProvider><RouterProvider router={router} /></MantineProvider>)
}

it('turns a missing page chunk into a reload prompt', () => {
  renderPage(() => {
    throw Object.assign(new Error('Loading chunk 15 failed.'), {name: 'ChunkLoadError'})
  })
  expect(screen.getByText('A new version of STF is available')).toBeTruthy()
  expect(screen.getByRole('button', {name: 'Reload'})).toBeTruthy()
})

it('leaves other page errors to the outer boundary', () => {
  renderPage(() => {
    throw new Error('boom')
  })
  expect(screen.getByText('root boundary')).toBeTruthy()
  expect(screen.queryByText('A new version of STF is available')).toBeNull()
})

function renderPane(fail: () => never) {
  function Broken(): null {
    fail()
  }
  const router = createMemoryRouter([{
    path: '/'
    , errorElement: <p>page boundary</p>
    , element: (
      <div>
        <p>device screen</p>
        <ChunkLoadBoundary><Broken /></ChunkLoadBoundary>
      </div>
    )
  }])
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  render(<MantineProvider><RouterProvider router={router} /></MantineProvider>)
}

it('keeps the rest of the page when only a pane chunk is missing', () => {
  renderPane(() => {
    throw Object.assign(new Error('Loading chunk 15 failed.'), {name: 'ChunkLoadError'})
  })
  expect(screen.getByText('device screen')).toBeTruthy()
  expect(screen.getByRole('button', {name: 'Reload'})).toBeTruthy()
})

it('passes other pane errors up unchanged', () => {
  renderPane(() => {
    throw new Error('boom')
  })
  expect(screen.getByText('page boundary')).toBeTruthy()
  expect(screen.queryByText('device screen')).toBeNull()
})
