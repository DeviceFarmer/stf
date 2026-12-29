import {MantineProvider, Menu} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'

vi.mock('@/ui/modes', () => ({useStandalone: () => true}))
import {DeviceMenuItems} from './DeviceMenuItems'
import type {ScreenRecording} from './use-screen-recording'

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each([
  ['closes the standalone window of a device in use', {}, false]
  , ['releases a device that is only kept for this user, as the opener would not'
    , {claimedByYou: true, claimExpiresAt: Date.now() + 60000}, true]
])('%s', (_name, overrides, releases) => {
  const close = vi.spyOn(window, 'close').mockImplementation(() => undefined)
  const stop = vi.fn()
  render(<MantineProvider><Menu opened transitionProps={{duration: 0}}><Menu.Dropdown>
    <DeviceMenuItems device={{serial: 'phone', owner: null, ...overrides} as Device}
      control={{readOnly: releases} as Control} onStopUsing={stop} />
  </Menu.Dropdown></Menu></MantineProvider>)
  fireEvent.click(screen.getByText('Stop Using'))
  expect(stop).toHaveBeenCalledTimes(releases ? 1 : 0)
  expect(close).toHaveBeenCalledTimes(releases ? 0 : 1)
})

function renderMenu(recording?: Partial<ScreenRecording>, control: Partial<Control> = {}) {
  render(<MantineProvider><Menu opened transitionProps={{duration: 0}}><Menu.Dropdown>
    <DeviceMenuItems device={{serial: 'phone', owner: null} as Device} control={control as Control}
      onStopUsing={() => {}} recording={recording as ScreenRecording | undefined} />
  </Menu.Dropdown></Menu></MantineProvider>)
}

it('has no recording item without a recording, as in the device list', () => {
  renderMenu()
  expect(screen.queryByText('Record screen')).toBeNull()
})

it('starts a recording, also in a view-only window', () => {
  const start = vi.fn()
  renderMenu({codec: 'h264', state: 'idle', start}, {readOnly: true})
  fireEvent.click(screen.getByRole('menuitem', {name: 'Record screen'}))
  expect(start).toHaveBeenCalledOnce()
})

it.each([
  ['jpeg' as const, 'Recording needs the H.264 screen. This screen is streamed as JPEG.']
  , [null, 'Recording is available once the screen is shown.']
])('says why it cannot record while the codec is %s', async(codec, reason) => {
  const start = vi.fn()
  renderMenu({codec, state: 'idle', start})
  const item = screen.getByRole('menuitem', {name: 'Record screen'})
  expect(item.getAttribute('aria-disabled')).toBe('true')
  fireEvent.mouseEnter(item)
  expect((await screen.findByRole('tooltip')).textContent).toBe(reason)
  fireEvent.click(item)
  expect(start).not.toHaveBeenCalled()
})

it.each(['starting' as const, 'recording' as const])('stops a recording that is %s', (state) => {
  const stop = vi.fn()
  renderMenu({codec: 'h264', state, stop})
  expect(screen.queryByText('Record screen')).toBeNull()
  fireEvent.click(screen.getByText('Stop recording'))
  expect(stop).toHaveBeenCalledOnce()
})

it('saves the recording before Stop Using closes the window', () => {
  vi.useFakeTimers()
  const close = vi.spyOn(window, 'close').mockImplementation(() => undefined)
  const stop = vi.fn()
  renderMenu({codec: 'h264', state: 'recording', stop})
  fireEvent.click(screen.getByText('Stop Using'))
  expect(stop).toHaveBeenCalledOnce()
  expect(close).not.toHaveBeenCalled()
  vi.runAllTimers()
  expect(close).toHaveBeenCalledOnce()
})

it('downloads a screenshot without leaving the page', async() => {
  const clicked: HTMLAnchorElement[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function(this: HTMLAnchorElement) {
    clicked.push(this)
  })
  renderMenu(undefined, {screenshot: () => Promise.resolve({body: {href: '/s/image/1/shot.jpg'}})} as never)
  fireEvent.click(screen.getByText('Save ScreenShot'))
  await vi.waitFor(() => expect(clicked).toHaveLength(1))
  expect(clicked[0]!.getAttribute('href')).toBe('/s/image/1/shot.jpg?download')
  expect(clicked[0]!.hasAttribute('download')).toBe(true)
})
