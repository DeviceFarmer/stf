import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {MemoryRouter} from 'react-router'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'
import DeviceControlPanel from './DeviceControlPanel'

vi.mock('@/core/devices/store', () => ({useUserDevices: () => ({devices: []})}))
vi.mock('../screen/DeviceScreen', () => ({DeviceScreen: () => <div data-testid='screen' />}))

const rotate = vi.fn()
const resizeTo = vi.fn(resize)
function resize(width: number, height: number) {
  vi.stubGlobal('outerWidth', width)
  vi.stubGlobal('outerHeight', height)
  window.dispatchEvent(new Event('resize'))
}
const size = () => `${window.outerWidth}x${window.outerHeight}`

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
  }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('resizeTo', resizeTo)
  resize(300, 600)
  resizeTo.mockClear()
  rotate.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function panel(rotation: number, standalone = true) {
  const device = {serial: 'phone', platform: 'Android', owner: null
    , display: {width: 1000, height: 2000, rotation}} as Device
  return <AuthProviders><MemoryRouter initialEntries={[standalone ? '/c/phone?standalone' : '/control/phone']}>
    <DeviceControlPanel device={device} control={{rotate} as unknown as Control} standalone />
  </MemoryRouter></AuthProviders>
}

it('turns the window with the phone and back, without shrinking it', () => {
  const {rerender} = render(panel(0))
  expect(resizeTo).not.toHaveBeenCalled()
  for (const [rotation, expected] of [[90, '600x300'], [270, '600x300'], [0, '300x600'], [180, '300x600']] as const) {
    rerender(panel(rotation))
    expect(size()).toBe(expected)
  }
  expect(resizeTo).toHaveBeenCalledTimes(2)
})

it('leaves the window alone until the phone has turned', async() => {
  render(panel(0))
  fireEvent.contextMenu(screen.getByTestId('screen'))
  fireEvent.click(await screen.findByText('Rotate Left'))
  expect(rotate).toHaveBeenCalledWith(90)
  expect(resizeTo).not.toHaveBeenCalled()
})

it.each([
  [0, 300, 900, '300x600'], [0, 700, 600, '300x600']
, [90, 900, 300, '600x300'], [90, 600, 700, '600x300']
])('keeps the shape of a phone at %d when the window becomes %dx%d', (rotation, width, height, expected) => {
  render(panel(rotation))
  resize(width, height)
  expect(size()).toBe(expected)
})

it('turns a window that opens in the other position than the phone', () => {
  resize(600, 300)
  render(panel(0))
  expect(size()).toBe('300x600')
})

it('never resizes a window that is not the standalone one', () => {
  const {rerender} = render(panel(0, false))
  rerender(panel(90, false))
  resize(700, 600)
  expect(resizeTo).not.toHaveBeenCalled()
})
