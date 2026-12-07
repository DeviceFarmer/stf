import {MantineProvider} from '@mantine/core'
import {ModalsProvider} from '@mantine/modals'
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Device} from '@/core/devices/types'
import {MaintenanceBadge} from './MaintenanceBadge'

const api = vi.hoisted(() => ({
  startMaintenance: vi.fn(() => Promise.resolve({}))
  , endMaintenance: vi.fn(() => Promise.resolve({}))
}))
vi.mock('@/core/devices-api', () => ({devicesApi: api}))

const maintenance = {email: 'admin@example.com', name: 'Admin', reason: 'Stuck dialog', since: 1}
const device = {serial: 'phone', enhancedName: 'Pixel'} as Device

function mount(phone: Device, editable = false) {
  return render(
    <MantineProvider>
      <ModalsProvider>
        <MaintenanceBadge device={phone} editable={editable} />
      </ModalsProvider>
    </MantineProvider>
  )
}

describe('MaintenanceBadge', () => {
  beforeEach(() => {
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
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows nothing to a user for a device that is not in maintenance', () => {
    const {container} = mount(device)
    expect(container.querySelector('.device-maintenance-badge')).toBeNull()
  })

  it('tells who flagged the device and why', () => {
    mount({...device, maintenance})
    const badge = screen.getByRole('img')
    expect(badge.getAttribute('aria-label')).toContain('Stuck dialog')
    expect(badge.getAttribute('aria-label')).toContain('Admin')
  })

  it('asks an administrator why before flagging, and sends the trimmed reason', async() => {
    mount(device, true)
    fireEvent.click(screen.getByRole('button', {name: 'Start maintenance'}))
    const dialog = await screen.findByRole('dialog')
    const reason = within(dialog).getByRole('textbox', {name: /Reason/})
    const submit = within(dialog).getByRole('button', {name: 'Start maintenance'})
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(reason, {target: {value: '  Stuck dialog '}})
    await act(async() => {
      fireEvent.click(submit)
    })
    await waitFor(() => expect(api.startMaintenance).toHaveBeenCalledWith('phone', 'Stuck dialog'))
  })

  it('does not flag when the administrator cancels', async() => {
    mount(device, true)
    fireEvent.click(screen.getByRole('button', {name: 'Start maintenance'}))
    const dialog = await screen.findByRole('dialog')
    await act(async() => {
      fireEvent.click(within(dialog).getByRole('button', {name: 'Cancel'}))
    })
    expect(api.startMaintenance).not.toHaveBeenCalled()
  })

  it('ends maintenance after the administrator confirms', async() => {
    mount({...device, maintenance}, true)
    fireEvent.click(screen.getByRole('button', {name: 'End maintenance'}))
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', {name: 'End maintenance'})
    await act(async() => {
      fireEvent.click(confirm)
    })
    await waitFor(() => expect(api.endMaintenance).toHaveBeenCalledWith('phone'))
  })
})
