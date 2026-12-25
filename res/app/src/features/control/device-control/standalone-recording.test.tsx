import {act, cleanup, fireEvent, render, screen} from '@testing-library/react'
import {useEffect, useImperativeHandle, type Ref} from 'react'
import {MemoryRouter} from 'react-router'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'
import type {RecordingCallbacks} from '../screen/screen-recorder'
import type {AndroidScreenCodec, RecordableScreen} from '../screen/screen-stream'
import DeviceControlPanel from './DeviceControlPanel'

const {saveAs, stream} = vi.hoisted(() => ({
  saveAs: vi.fn()
  , stream: {callbacks: null as RecordingCallbacks | null}
}))
vi.mock('file-saver', () => ({saveAs}))
vi.mock('@/core/devices/store', () => ({useUserDevices: () => ({devices: []})}))
vi.mock('../screen/DeviceScreen', () => ({
  DeviceScreen({onAndroidCodecChange, recordingRef}: {
    onAndroidCodecChange: (codec: AndroidScreenCodec) => void
    recordingRef: Ref<RecordableScreen>
  }) {
    useEffect(() => onAndroidCodecChange('h264'), [onAndroidCodecChange])
    useImperativeHandle(recordingRef, () => ({
      startRecording: (callbacks) => {
        stream.callbacks = callbacks
        return true
      }
      , stopRecording: () => {
        stream.callbacks!.onPart(new Blob(['video']), 1)
        stream.callbacks!.onEnd('user', 1)
      }
    }), [])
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
  saveAs.mockReset()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPanel(standalone: boolean, platform = 'Android') {
  const device = {serial: 'phone', platform, owner: null, display: {rotation: 0}} as Device
  render(<AuthProviders><MemoryRouter initialEntries={[standalone ? '/c/phone?standalone' : '/control/phone']}>
    <DeviceControlPanel device={device} control={{} as Control} standalone={standalone} />
  </MemoryRouter></AuthProviders>)
}
const openMenu = () => fireEvent.contextMenu(screen.getByTestId('screen'))
const indicator = () => screen.queryByRole('button', {name: /^Stop recording/})
const leave = () => {
  const event = new Event('beforeunload', {cancelable: true})
  window.dispatchEvent(event)
  return event.defaultPrevented ? 'asked' : 'left'
}

it('records from the menu of the standalone window, and shows it with a button that stops it', async() => {
  renderPanel(true)
  expect(indicator()).toBeNull()
  openMenu()
  fireEvent.click(await screen.findByText('Record screen'))
  act(() => stream.callbacks!.onStart())
  expect(indicator()!.textContent).toBe('0:00')
  // A click on it is not a touch on the device.
  expect(screen.getByTestId('screen').contains(indicator())).toBe(false)

  fireEvent.click(indicator()!)
  expect(saveAs).toHaveBeenCalledOnce()
  expect(indicator()).toBeNull()
})

it('asks before the standalone window closes only while it is recording', async() => {
  renderPanel(true)
  expect(leave()).toBe('left')
  openMenu()
  fireEvent.click(await screen.findByText('Record screen'))
  expect(leave()).toBe('asked')
  act(() => stream.callbacks!.onEnd('interrupted', 1))
  expect(leave()).toBe('left')
})

it.each([
  ['the control page, which has a button', false, 'Android']
  , ['an iPhone', true, 'iOS']
])('has no recording item in the menu of %s', async(_name, standalone, platform) => {
  renderPanel(standalone, platform)
  openMenu()
  await screen.findByText('Save ScreenShot')
  expect(screen.queryByText('Record screen')).toBeNull()
})
