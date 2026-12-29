import {act, cleanup, fireEvent, render, screen} from '@testing-library/react'
import {useEffect} from 'react'
import {MemoryRouter} from 'react-router'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'
import DeviceControlPanel from './DeviceControlPanel'

type Callbacks = Parameters<typeof import('../screen/device-audio').startDeviceAudio>[1]

const {audio, stop, notifyFailure} = vi.hoisted(() => ({
  audio: {offered: true, url: '', callbacks: null as unknown}
  , stop: vi.fn()
  , notifyFailure: vi.fn()
}))
vi.mock('@/ui/notify', () => ({notifyFailure}))
vi.mock('@/core/devices/store', () => ({useUserDevices: () => ({devices: []})}))
vi.mock('../screen/device-audio', () => ({
  startDeviceAudio: (url: string, callbacks: unknown) => {
    Object.assign(audio, {url, callbacks})
    return {stop}
  }
}))
vi.mock('../screen/DeviceScreen', () => ({
  DeviceScreen({onAndroidAudioChange}: {onAndroidAudioChange: (available: boolean) => void}) {
    useEffect(() => onAndroidAudioChange(audio.offered), [onAndroidAudioChange])
    return <div data-testid='screen' />
  }
}))

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
  }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  stop.mockReset()
  audio.offered = true
  audio.callbacks = null
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function panel(device: Partial<Device> = {}, standalone = false) {
  const full = {
    serial: 'phone', platform: 'Android', owner: null, present: true, status: 3, ready: true, using: true
    , display: {rotation: 0, url: 'ws://screen'}, ...device
  } as Device
  return <AuthProviders><MemoryRouter initialEntries={[standalone ? '/c/phone?standalone' : '/control/phone']}>
    <DeviceControlPanel device={full} control={{} as Control} standalone={standalone} />
  </MemoryRouter></AuthProviders>
}
const button = () => screen.queryByRole('button', {name: 'Sound'})
const pressed = () => button()!.getAttribute('aria-pressed')

it('is muted until it is turned on, and stops when it is turned off', () => {
  render(panel())
  expect(pressed()).toBe('false')
  expect(audio.callbacks).toBeNull()
  fireEvent.click(button()!)
  expect(audio.url).toBe('ws://screen')
  expect(button()!.dataset.sound).toBe('starting')
  act(() => (audio.callbacks as Callbacks).onPlaying())
  expect(button()!.dataset.sound).toBe('playing')
  fireEvent.click(button()!)
  expect(stop).toHaveBeenCalledOnce()
  expect(pressed()).toBe('false')
})

it('is absent when the device does not offer it', () => {
  audio.offered = false
  render(panel())
  expect(button()).toBeNull()
})

it('goes back to muted, with a message, when it fails', () => {
  render(panel())
  fireEvent.click(button()!)
  act(() => (audio.callbacks as Callbacks).onEnd(true))
  expect(pressed()).toBe('false')
  expect(notifyFailure).toHaveBeenCalledOnce()
})

it('stops when the viewer may no longer see the device, and when the page is left', () => {
  const {rerender, unmount} = render(panel())
  fireEvent.click(button()!)
  rerender(panel({using: false}))
  expect(stop).toHaveBeenCalledOnce()
  expect(button()).toBeNull()

  rerender(panel())
  expect(pressed()).toBe('false')
  fireEvent.click(button()!)
  unmount()
  expect(stop).toHaveBeenCalledTimes(2)
})

it('is in the menu of the standalone window', async() => {
  render(panel({}, true))
  expect(button()).toBeNull()
  fireEvent.contextMenu(screen.getByTestId('screen'))
  fireEvent.click(await screen.findByText('Play sound'))
  expect(audio.callbacks).not.toBeNull()
})
