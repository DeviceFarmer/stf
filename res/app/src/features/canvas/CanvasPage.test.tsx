import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen, within} from '@testing-library/react'
import {createMemoryRouter} from 'react-router'
import {RouterProvider} from 'react-router/dom'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'

const logout = vi.hoisted(() => vi.fn())
const keyPress = vi.hoisted(() => vi.fn())
const inviteDevice = vi.hoisted(() => vi.fn((_device: unknown) => Promise.resolve()))
const devices = vi.hoisted(() => [
  {
    serial: 'one', enhancedName: 'Phone', channel: 'a', platform: 'Android', using: true, usable: true
    , present: true, status: 3, ready: true, display: {width: 1000, height: 2000, rotation: 0, inches: 6}
  }
  , {
    serial: 'two', enhancedName: 'Tablet', channel: 'b', platform: 'Android', using: false, usable: true
    , present: true, status: 3, ready: true, display: {width: 1600, height: 1000, rotation: 90}
  }
])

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
  useDevices: () => ({devices, loading: false})
}))
vi.mock('@/core/group', () => ({inviteDevice, kickDevice: vi.fn(), releaseDevice: vi.fn()}))
vi.mock('@/core/control', () => ({createControl: () => ({readOnly: false, keyPress})}))
vi.mock('../control/screen/DeviceScreen', () => ({
  DeviceScreen: ({device, paused, altPinches}: {
    device: {serial: string}
    paused: boolean
    altPinches: boolean
  }) => (
    <div>
      <p data-paused={paused} data-pinches={altPinches}>Screen of {device.serial}</p>
      <input aria-label={`Keyboard of ${device.serial}`} />
    </div>
  )
}))
vi.mock('../control/panes/info/InfoPane', () => ({
  default: ({device}: {device: {serial: string}}) => <p>About {device.serial}</p>
}))

import CanvasPage from './CanvasPage'
import {CanvasPageDialog} from './CanvasPageDialog'

beforeEach(() => {
  // jsdom has none, and Mantine scrolls to the chosen option
  Element.prototype.scrollIntoView = vi.fn()

  // And it knows no pointer that could be captured
  Element.prototype.setPointerCapture = vi.fn()
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  logout.mockReset()
  inviteDevice.mockClear()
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

/** Selects a frame with a whole click. The panel only opens once the button is up. */
function press(name: string) {
  const frame = screen.getByRole('group', {name})
  fireEvent.pointerDown(frame, {button: 0})
  fireEvent.pointerUp(window)
}

it('shows the top right pill only while the details panel is closed', () => {
  renderPage()
  press('Phone')
  expect(screen.queryByRole('toolbar', {name: 'Details'})).toBeNull()

  const details = screen.getByRole('complementary', {name: 'Details'})
  fireEvent.click(within(details).getByRole('button', {name: 'Close panel'}))
  expect(screen.queryByRole('complementary', {name: 'Details'})).toBeNull()
  expect(screen.getByRole('complementary', {name: 'Left panel'})).toBeTruthy()

  // The focus follows the button that was used
  const open = within(screen.getByRole('toolbar', {name: 'Details'})).getByRole('button', {name: 'Open panel'})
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

it('grays out a device that is gone, and lets one that is preparing be moved like any other', () => {
  const [phone, tablet] = devices as {state?: string, using: boolean, ready: boolean}[]
  const before = [{...phone!}, {...tablet!}]
  Object.assign(phone!, {state: 'preparing', using: false, ready: false})
  Object.assign(tablet!, {state: 'absent', present: false, enhancedStatePassive: 'Disconnected'})
  try {
    renderPage()
    const list = within(screen.getByRole('list', {name: 'Devices'}))
    const [first, second] = list.getAllByRole('listitem')
    expect([first!.dataset.pending, first!.dataset.inactive]).toEqual(['true', undefined])
    expect([second!.dataset.pending, second!.dataset.inactive]).toEqual([undefined, 'true'])
    expect(within(second!).getByRole('img', {name: 'Disconnected'})).toBeTruthy()
    expect(within(first!).queryByRole('img')).toBeNull()

    // Gray is not hidden: its frame is still there, and the eye still hides it
    expect(list.queryByRole('button', {name: 'Show'})).toBeNull()
    expect(screen.getByRole('group', {name: 'Tablet'}).querySelector('[data-preparing]')).toBeNull()

    const frame = screen.getByRole('group', {name: 'Phone'})
    const left = parseFloat(frame.style.left || frame.parentElement!.style.left)
    expect(frame.querySelector('[data-preparing]')).toBeTruthy()
    press('Phone')
    fireEvent.keyDown(frame, {key: 'ArrowRight'})
    expect(parseFloat(frame.style.left || frame.parentElement!.style.left)).toBe(left + 1)
  }
  finally {
    Object.assign(phone!, before[0])
    Object.assign(tablet!, before[1])
    delete phone!.state
    delete tablet!.state
    delete (tablet! as {enhancedStatePassive?: string}).enhancedStatePassive
  }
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

it('hides everything but the canvas with a key, and brings it back from the menu', async() => {
  renderPage()
  press('Phone')
  const bars = () => screen.queryAllByRole('toolbar', {name: 'Tools'}).length + screen.queryAllByRole('complementary').length
  expect(bars()).toBe(3)
  fireEvent.keyDown(document.body, {key: '\\', code: 'Backslash'})
  expect(bars()).toBe(0)
  expect(screen.getByRole('group', {name: 'Phone'}).dataset.selected).toBe('true')

  fireEvent.contextMenu(document.querySelector('[data-canvas]')!)
  fireEvent.click(await screen.findByRole('menuitem', {name: 'Show UI'}))
  expect(bars()).toBe(3)

  // Figma's own shortcut works too, but a device gets what is typed to it
  fireEvent.keyDown(document.body, {key: '\\', code: 'Backslash', ctrlKey: true})
  expect(bars()).toBe(0)
  fireEvent.keyDown(document.body, {key: '\\', code: 'Backslash', ctrlKey: true})
  fireEvent.keyDown(document.body, {key: 'u', code: 'KeyU'})
  fireEvent.keyDown(screen.getByLabelText('Keyboard of one'), {key: '\\', code: 'Backslash'})
  expect(bars()).toBe(3)
})

it('shows a live screen only for a device in use, and none for a hidden one', () => {
  renderPage()
  expect(screen.getByRole('group', {name: 'Phone'}).textContent).toContain('Screen of one')
  expect(screen.getByRole('group', {name: 'Tablet'}).textContent).not.toContain('Screen of')
  fireEvent.click(screen.getAllByRole('button', {name: 'Hide'})[0]!)
  expect(screen.queryByRole('group', {name: 'Phone'})).toBeNull()
})

it('shows the details of a frame selected on the canvas or in the list', () => {
  renderPage()
  const details = () => screen.queryByRole('complementary', {name: 'Details'})
  const list = screen.getByRole('list', {name: 'Devices'})
  expect(details()).toBeNull()

  // Not while the button is down, which may be the start of a drag
  fireEvent.pointerDown(screen.getByRole('group', {name: 'Phone'}), {button: 0})
  expect(details()).toBeNull()
  fireEvent.pointerUp(window)
  expect(details()!.textContent).toContain('About one')
  expect(within(list).getByRole('button', {name: /Phone/}).getAttribute('aria-pressed')).toBe('true')

  fireEvent.click(within(list).getByRole('button', {name: /Tablet/}))
  expect(details()!.textContent).toContain('About two')
  expect(screen.getByRole('group', {name: 'Tablet'}).dataset.selected).toBe('true')

  // With nothing selected there is no panel, and nothing to open one with
  fireEvent.keyDown(document.querySelector('[data-canvas]')!, {key: 'Escape'})
  expect(details()).toBeNull()
  const pill = screen.getByRole('toolbar', {name: 'Details'})
  expect(within(pill).queryByRole('button', {name: 'Open panel'})).toBeNull()
})

it('pauses and plays every screen', () => {
  renderPage()
  const paused = () => screen.getByText('Screen of one').closest('[data-paused="true"]')
  const button = screen.getByRole('button', {name: 'Streaming'})
  fireEvent.click(button)
  expect(paused()).not.toBeNull()
  fireEvent.click(screen.getByRole('button', {name: 'Paused'}))
  expect(screen.getByRole('button', {name: 'Streaming'})).toBeTruthy()
})

it('shows hidden devices again from the pill', () => {
  renderPage()
  const pill = within(screen.getByRole('toolbar', {name: 'Details'}))
  expect(pill.queryByRole('button', {name: 'Show all devices'})).toBeNull()
  fireEvent.click(screen.getAllByRole('button', {name: 'Hide'})[0]!)
  fireEvent.click(pill.getByRole('button', {name: 'Show all devices'}))
  expect(screen.getByRole('group', {name: 'Phone'})).toBeTruthy()
})

it('resizes the selected frame from the panel, and resets it', () => {
  renderPage()
  const frame = screen.getByRole('group', {name: 'Phone'})
  const {width} = frame.style
  press('Phone')
  const scale = screen.getByRole('textbox', {name: 'Scale'})
  fireEvent.change(scale, {target: {value: '200'}})
  fireEvent.keyDown(scale, {key: 'Enter'})
  expect(parseFloat(frame.style.width)).toBe(2 * parseFloat(width))
  fireEvent.click(screen.getByRole('button', {name: 'Real size'}))
  expect(frame.style.width).toBe(width)
})

it('takes a free device from the panel', async() => {
  renderPage()
  fireEvent.click(within(screen.getByRole('list', {name: 'Devices'})).getByRole('button', {name: /Tablet/}))
  fireEvent.click(screen.getByRole('button', {name: 'Use'}))
  await vi.waitFor(() => expect(inviteDevice.mock.calls[0]?.[0]).toMatchObject({serial: 'two'}))
})

it('shows a tab for each of several selected frames, and lays them out', () => {
  renderPage()
  const list = screen.getByRole('list', {name: 'Devices'})
  fireEvent.click(within(list).getByRole('button', {name: /Phone/}))
  const details = screen.getByRole('complementary', {name: 'Details'})
  fireEvent.click(within(list).getByRole('button', {name: /Tablet/}), {shiftKey: true})
  expect(details.textContent).toContain('2 selected')
  expect(details.textContent).toContain('About one')
  fireEvent.click(within(details).getByRole('tab', {name: 'Tablet'}))
  expect(details.textContent).toContain('About two')

  fireEvent.click(within(details).getByRole('radio', {name: 'Column'}))
  expect(within(details).getByRole<HTMLInputElement>('textbox', {name: 'X position'}).value).toBe('80')
})

it('wraps devices in a section, lists them under it and deletes only the section', async() => {
  renderPage()
  const canvas = document.querySelector<HTMLElement>('[data-canvas]')!
  const list = screen.getByRole('list', {name: 'Devices'})
  const rows = () => within(list).getAllByRole('listitem').map((row) => row.textContent)
  fireEvent.click(within(list).getByRole('button', {name: /Tablet/}))
  const details = screen.getByRole('complementary', {name: 'Details'})
  fireEvent.contextMenu(canvas)
  fireEvent.click(await screen.findByRole('menuitem', {name: 'Wrap in section'}))
  expect(rows()).toEqual(['Section 1', 'Tablettwo', 'Phoneone'])

  // Its contents move with it
  const x = within(details).getByRole<HTMLInputElement>('textbox', {name: 'X position'})
  const node = () => screen.getByRole('group', {name: 'Tablet'}).parentElement!
  const before = parseFloat(node().style.left)
  fireEvent.change(x, {target: {value: String(Number(x.value) + 100)}})
  fireEvent.keyDown(x, {key: 'Enter'})
  expect(parseFloat(node().style.left)).toBe(before + 100)

  fireEvent.keyDown(canvas, {key: 'Delete'})
  expect(rows()).toEqual(['Phoneone', 'Tablettwo'])
})

it('highlights the frame of the device under the pointer in the list', () => {
  renderPage()
  const row = within(screen.getByRole('list', {name: 'Devices'})).getByRole('button', {name: /Tablet/}).closest('li')!
  const highlighted = () => document.querySelector('[data-canvas] [data-highlighted]')?.getAttribute('aria-label')
  fireEvent.pointerEnter(row)
  expect(highlighted()).toBe('Tablet')
  fireEvent.pointerLeave(row)
  expect(highlighted()).toBeUndefined()

  // And the other way around
  const node = screen.getByRole('group', {name: 'Tablet'}).closest('.react-flow__node')!
  fireEvent.mouseEnter(node)
  expect(row.hasAttribute('data-highlighted')).toBe(true)
  fireEvent.mouseLeave(node)
  expect(row.hasAttribute('data-highlighted')).toBe(false)
})

it('puts a device in another body, and back', async() => {
  renderPage()
  fireEvent.click(within(screen.getByRole('list', {name: 'Devices'})).getByRole('button', {name: /Phone/}))
  const body = () => screen.getByRole('group', {name: 'Phone'}).querySelector('[data-body]')!.getAttribute('data-body')
  expect(body()).toBe('android')
  fireEvent.click(screen.getByLabelText('Device body', {selector: 'input'}))
  fireEvent.click(await screen.findByRole('option', {name: 'Generic iPad'}))
  expect(body()).toBe('ipad')
  fireEvent.click(screen.getByLabelText('Device body', {selector: 'input'}))
  fireEvent.click(await screen.findByRole('option', {name: 'Galaxy S25'}))
  expect(body()).toBe('galaxyS25')
  fireEvent.click(screen.getByRole('button', {name: 'Reset to auto'}))
  expect(body()).toBe('android')
})

it('draws a camera on a generic Android body only', async() => {
  renderPage()
  fireEvent.click(within(screen.getByRole('list', {name: 'Devices'})).getByRole('button', {name: /Phone/}))
  const camera = () => screen.getByRole('group', {name: 'Phone'}).querySelector('[data-camera]')
  expect(camera()).toBeNull()
  fireEvent.click(screen.getByLabelText('Camera', {selector: 'input'}))
  fireEvent.click(await screen.findByRole('option', {name: 'Pinhole'}))
  expect(camera()!.getAttribute('data-camera')).toBe('punch')
  expect(camera()!.getAttribute('data-position')).toBe('center')
  fireEvent.click(screen.getByLabelText('Position', {selector: 'input'}))
  fireEvent.click(await screen.findByRole('option', {name: 'Left'}))
  expect(camera()!.getAttribute('data-position')).toBe('left')
  fireEvent.click(screen.getByLabelText('Camera', {selector: 'input'}))
  fireEvent.click(await screen.findByRole('option', {name: 'Notch'}))
  expect(screen.queryByLabelText('Position', {selector: 'input'})).toBeNull()
  fireEvent.click(screen.getByLabelText('Device body', {selector: 'input'}))
  fireEvent.click(await screen.findByRole('option', {name: 'Galaxy S25'}))
  expect(camera()).toBeNull()
  expect(screen.queryByLabelText('Camera', {selector: 'input'})).toBeNull()
})

it('has the tools of a device next to it only while it is being used', () => {
  renderPage()
  press('Phone')
  const tools = () => screen.queryByRole('toolbar', {name: 'Controls'})
  const frame = screen.getByRole('group', {name: 'Phone'})
  expect(tools()).toBeNull()
  expect(frame.textContent).toContain(' × ')

  fireEvent.doubleClick(frame.querySelector('[data-frame-cover]')!)
  fireEvent.click(within(tools()!).getByRole('button', {name: 'Power'}))
  expect(keyPress).toHaveBeenCalledWith('power')
  expect(within(screen.getByRole('toolbar', {name: 'Navigation'})).getAllByRole('button')).toHaveLength(4)
  expect(frame.textContent).not.toContain(' × ')

  fireEvent.keyDown(within(tools()!).getByRole('button', {name: 'Power'}), {key: 'Escape'})
  expect(tools()).toBeNull()
})

const activeTool = () => within(screen.getByRole('toolbar', {name: 'Tools'}))
  .getByRole('button', {pressed: true}).getAttribute('aria-label')
const controls = () => screen.queryByRole('toolbar', {name: 'Controls'})

it('uses a device directly with the touch tool, and leaves that with Escape', () => {
  renderPage()
  fireEvent.keyDown(document.body, {key: 'u', code: 'KeyU'})
  expect(activeTool()).toBe('Touch')
  expect(controls()).toBeNull()
  fireEvent.pointerDown(screen.getByText('Screen of one'), {button: 0})
  fireEvent.pointerUp(window)
  expect(controls()).not.toBeNull()
  expect(screen.queryByRole('complementary', {name: 'Details'})).toBeNull()

  // Text for the device doesn't change the tool
  const keyboard = screen.getByLabelText('Keyboard of one')
  fireEvent.keyDown(keyboard, {key: 'v', code: 'KeyV'})
  expect(activeTool()).toBe('Touch')
  fireEvent.keyDown(keyboard, {key: 'Escape', code: 'Escape'})
  expect(activeTool()).toBe('Select')
  expect(controls()).toBeNull()

  fireEvent.keyDown(document.body, {key: 'u', code: 'KeyU'})
  fireEvent.keyDown(document.body, {key: 'v', code: 'KeyV'})
  expect(activeTool()).toBe('Select')
})

it('takes a free device that is pressed with the touch tool', async() => {
  renderPage()
  fireEvent.click(screen.getByRole('button', {name: 'Touch'}))
  fireEvent.pointerDown(screen.getByRole('group', {name: 'Tablet'}).querySelector('[data-frame-cover]')!, {button: 0})
  await vi.waitFor(() => expect(inviteDevice.mock.calls[0]?.[0]).toMatchObject({serial: 'two'}))
})

it('switches between selecting and touching while Alt is held', () => {
  renderPage()
  const alt = (held: boolean, target: Element = document.body) => (
    fireEvent[held ? 'keyDown' : 'keyUp'](target, {key: 'Alt', code: 'AltLeft'}))
  alt(true)
  expect(activeTool()).toBe('Touch')
  expect(screen.getByText('Screen of one').dataset.pinches).toBe('false')
  alt(false)
  expect(activeTool()).toBe('Select')
  expect(screen.getByText('Screen of one').dataset.pinches).toBe('true')

  // Lost to another window, or part of a shortcut
  alt(true)
  fireEvent.blur(window)
  expect(activeTool()).toBe('Select')
  alt(true)
  fireEvent.keyDown(document.body, {key: 'ArrowDown', altKey: true})
  expect(activeTool()).toBe('Select')

  // The other way around, and the keyboard goes back to the device
  fireEvent.click(screen.getByRole('button', {name: 'Touch'}))
  const keyboard = screen.getByLabelText('Keyboard of one')
  keyboard.focus()
  const onKeyDown = vi.fn()
  keyboard.addEventListener('keydown', onKeyDown)
  alt(true, keyboard)
  expect(activeTool()).toBe('Select')
  expect(onKeyDown).not.toHaveBeenCalled()
  keyboard.blur()
  alt(false)
  expect(activeTool()).toBe('Touch')
  expect(document.activeElement).toBe(keyboard)
})

it('keeps the tool until a drag is over', async() => {
  renderPage()
  fireEvent.keyDown(document.body, {key: 'Alt'})
  fireEvent.pointerDown(screen.getByText('Screen of one'), {button: 0, altKey: true})
  fireEvent.keyUp(document.body, {key: 'Alt'})
  expect(activeTool()).toBe('Touch')
  fireEvent.pointerUp(window)
  await vi.waitFor(() => expect(activeTool()).toBe('Select'))
  await vi.waitFor(() => expect(controls()).toBeNull())

  fireEvent.pointerDown(document.body, {button: 0})
  fireEvent.keyDown(document.body, {key: 'Alt'})
  expect(activeTool()).toBe('Select')
  fireEvent.keyUp(document.body, {key: 'Alt'})
  fireEvent.pointerUp(window)
})
