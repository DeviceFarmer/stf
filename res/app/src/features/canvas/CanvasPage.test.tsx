import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react'
import {createMemoryRouter} from 'react-router'
import {RouterProvider} from 'react-router/dom'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'

const logout = vi.hoisted(() => vi.fn())

vi.mock('@/core/app-state', () => ({
  appState: {
    config: {websocketUrl: '', stfVersion: '3.10.0'}
    , user: {email: 'bob@example.test', name: 'Bob', privilege: 'user', settings: {}}
  }
  , isAdmin: () => false
}))
vi.mock('@/core/contact', () => ({useContactEmail: () => 'help@example.test'}))
vi.mock('@/core/logout', () => ({logout}))
vi.mock('@/core/devices/store', () => ({
  useDevices: () => ({
    devices: [{serial: 'one', enhancedName: 'Phone'}, {serial: 'two', enhancedName: 'Tablet'}]
    , loading: false
  })
}))

import CanvasPage from './CanvasPage'
import {CanvasPageDialog} from './CanvasPageDialog'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  logout.mockReset()
  vi.unstubAllGlobals()
})

function renderPage() {
  const router = createMemoryRouter([
    {
      path: '/canvas'
      , element: <CanvasPage />
      , children: [{path: 'groups', element: <CanvasPageDialog title='Groups'>The groups</CanvasPageDialog>}]
    }
    , {path: '/devices', element: <p>Classic</p>}
  ], {initialEntries: ['/canvas']})
  render(<MantineProvider env='test'><RouterProvider router={router} /></MantineProvider>)
  return router
}

it('shows the top right pill only while the details panel is closed', () => {
  renderPage()
  expect(screen.queryByRole('toolbar', {name: 'Details'})).toBeNull()

  const details = screen.getByRole('complementary', {name: 'Details'})
  fireEvent.click(within(details).getByRole('button', {name: 'Close panel'}))
  expect(screen.queryByRole('complementary', {name: 'Details'})).toBeNull()
  expect(screen.getByRole('complementary', {name: 'Left panel'})).toBeTruthy()

  // The focus follows the button that was used
  const open = within(screen.getByRole('toolbar', {name: 'Details'})).getByRole('button')
  expect(document.activeElement).toBe(open)
  fireEvent.click(open)
  expect(screen.queryByRole('toolbar', {name: 'Details'})).toBeNull()
  expect(screen.getByRole('complementary', {name: 'Details'})).toBeTruthy()
})

it('starts with the panels closed on a narrow window', () => {
  vi.stubGlobal('innerWidth', 400)
  renderPage()
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.getAllByRole('toolbar')).toHaveLength(3)
})

it('opens a classic page over the canvas, and closing it leads back', async() => {
  const router = renderPage()
  fireEvent.click(screen.getByRole('link', {name: 'Groups'}))
  const dialog = await screen.findByRole('dialog', {name: 'Groups'})
  expect(dialog.textContent).toContain('The groups')
  fireEvent.click(within(dialog).getByRole('button', {name: 'Close'}))
  await vi.waitFor(() => expect(router.state.location.pathname).toBe('/canvas'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('leads to the classic view', async() => {
  renderPage()
  fireEvent.click(screen.getByRole('tab', {name: 'Switch to classic'}))
  expect(await screen.findByText('Classic')).toBeTruthy()
})

it('hides, shows and moves devices', () => {
  renderPage()
  const list = screen.getByRole('list', {name: 'Devices'})
  fireEvent.click(within(list).getAllByRole('button', {name: 'Hide'})[0]!)
  fireEvent.click(within(list).getByRole('button', {name: 'Show'}))
  expect(within(list).getAllByRole('button', {name: 'Hide'})).toHaveLength(2)

  fireEvent.keyDown(within(list).getByRole('button', {name: /Phone/}), {key: 'ArrowDown', altKey: true})
  expect(within(list).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['Tablettwo', 'Phoneone'])
})

it('logs out from the menu of the user', async() => {
  renderPage()
  fireEvent.click(screen.getByRole('button', {name: 'Bob'}))
  fireEvent.click(await screen.findByRole('menuitem', {name: 'Logout'}))
  expect(logout).toHaveBeenCalledOnce()
})

it('shows every device again from the menu of the canvas', async() => {
  renderPage()
  fireEvent.click(screen.getAllByRole('button', {name: 'Hide'})[0]!)
  fireEvent.contextMenu(document.querySelector('[data-canvas]')!)
  fireEvent.click(await screen.findByRole('menuitem', {name: 'Show all devices'}))
  expect(screen.getAllByRole('button', {name: 'Hide'})).toHaveLength(2)
})

it('hides and shows the dot grid from the menu of the canvas', async() => {
  renderPage()
  const canvas = document.querySelector<HTMLElement>('[data-canvas]')!
  fireEvent.contextMenu(canvas)
  fireEvent.click(await screen.findByRole('menuitem', {name: 'Hide dot grid'}))
  expect(canvas.dataset.dotGrid).toBeUndefined()
  fireEvent.contextMenu(canvas)
  fireEvent.click(await screen.findByRole('menuitem', {name: 'Show dot grid'}))
  expect(canvas.dataset.dotGrid).toBe('true')
})
