import {act, cleanup, fireEvent, render, waitFor} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {AuthProviders} from '@/ui/AuthProviders'
import type {Control} from '@/core/control'
import {DeviceSettingsCard} from './DeviceSettingsCard'

vi.mock('@/core/i18n', () => ({
  useTranslation: () => ({t: (text: string) => text})
, gettext: (text: string) => text
, translate: (text: string) => text
}))

vi.mock('@/ui/notify', () => ({
  notifyFailure: vi.fn()
}))

beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false
  , addEventListener: vi.fn()
  , removeEventListener: vi.fn()
  }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

interface Deferred {
  resolve: () => void
  reject: (error: Error) => void
}

// A device whose ringer changes the test settles by hand
function device() {
  const changes: Deferred[] = []
  let mode = 'NORMAL'
  const control = {
    getWifiStatus: vi.fn().mockResolvedValue({lastData: 'wifi_enabled'})
  , getBluetoothStatus: vi.fn().mockResolvedValue({lastData: 'bluetooth_enabled'})
  , getRingerMode: vi.fn(() => Promise.resolve({body: mode}))
  , setRingerMode: vi.fn(() => new Promise<void>((resolve, reject) => {
      changes.push({resolve, reject})
    }))
  } as unknown as Control
  return {
    control
  , changes
  , setMode(next: string) {
      mode = next
    }
  }
}

function shownMode(container: HTMLElement) {
  return (container.querySelector('.stf-ringer-mode input:checked') as HTMLInputElement | null)?.value
}

function choose(container: HTMLElement, mode: string) {
  fireEvent.click(container.querySelector(`.stf-ringer-mode input[value="${mode}"]`)!)
}

async function renderCard(control: Control) {
  const view = render(
    <AuthProviders>
      <DeviceSettingsCard control={control} />
    </AuthProviders>
  )
  await waitFor(() => expect(shownMode(view.container)).toBe('NORMAL'))
  return view
}

describe('DeviceSettingsCard manner mode', () => {
  it('shows the mode the device is left in when the newest change fails', async() => {
    const {control, changes} = device()
    const {container} = await renderCard(control)

    choose(container, 'VIBRATE')
    expect(shownMode(container)).toBe('VIBRATE')
    await act(async() => changes[0]!.reject(new Error('Unable to set ringer mode')))

    await waitFor(() => expect(shownMode(container)).toBe('NORMAL'))
  })

  it('keeps showing a later change that is still on its way when an earlier one fails', async() => {
    const {control, changes, setMode} = device()
    const {container} = await renderCard(control)

    choose(container, 'VIBRATE')
    choose(container, 'SILENT')
    // The device has made neither change yet
    await act(async() => changes[0]!.reject(new Error('Unable to set ringer mode')))
    expect(shownMode(container)).toBe('SILENT')
    // Only the read when the card opened
    expect(control.getRingerMode).toHaveBeenCalledTimes(1)

    setMode('SILENT')
    await act(async() => changes[1]!.resolve())
    expect(shownMode(container)).toBe('SILENT')
  })

  it('does not let a read after a failure overwrite a change made meanwhile', async() => {
    const {control, changes} = device()
    const {container} = await renderCard(control)
    let answerRead: (value: {body: string}) => void = () => undefined
    vi.mocked(control.getRingerMode).mockImplementationOnce(() => new Promise<{body: string}>((resolve) => {
      answerRead = resolve
    }) as unknown as ReturnType<Control['getRingerMode']>)

    choose(container, 'VIBRATE')
    await act(async() => changes[0]!.reject(new Error('Unable to set ringer mode')))
    // The read back is under way when the user picks another mode
    choose(container, 'SILENT')
    await act(async() => answerRead({body: 'NORMAL'}))

    expect(shownMode(container)).toBe('SILENT')
  })
})
