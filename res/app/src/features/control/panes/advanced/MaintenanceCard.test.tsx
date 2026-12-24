import {ModalsProvider} from '@mantine/modals'
import {cleanup, fireEvent, render, waitFor} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import {AuthProviders} from '@/ui/AuthProviders'
import {MaintenanceCard} from './MaintenanceCard'

vi.mock('@/core/i18n', () => ({
  useTranslation: () => ({t: (text: string) => text})
, gettext: (text: string) => text
, translate: (text: string) => text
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

describe('MaintenanceCard', () => {
  it.each([
    ['192.0.2.1:5555', '.stf-restart-device', 'reboot', /over the network/]
  , ['192.0.2.1:5555', '.stf-restart-keep-device', 'rebootAndKeep', /over the network/]
  , ['emulator-5554', '.stf-restart-device', 'reboot', /unavailable for a moment/]
  , ['emulator-5554', '.stf-restart-keep-device', 'rebootAndKeep', /unavailable for a moment/]
  ] as const)('tells the user of %s what %s can do', async(serial, button, action, message) => {
    const control = {target: {serial}, [action]: vi.fn().mockResolvedValue({})} as unknown as Control
    const view = render(
      <AuthProviders>
        <ModalsProvider>
          <MaintenanceCard control={control} />
        </ModalsProvider>
      </AuthProviders>
    )
    fireEvent.click(view.container.querySelector(button)!)
    await view.findByText(message)
    expect(control[action]).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', {name: 'OK'}))
    await waitFor(() => expect(control[action]).toHaveBeenCalledOnce())
  })
})
