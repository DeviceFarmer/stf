import {MantineProvider} from '@mantine/core'
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {enhanceDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {currentUser} from '@/core/user'
import {DeviceIconsView} from './DeviceIconsView'

const expiresAt = '2026-10-22T16:07:26Z'
const recovery = 'The WebDriverAgent profile has expired. Rebuild and reinstall WDA.'

function setup(ready: boolean) {
  const device = enhanceDevice({
    serial: 'phone', platform: 'iOS', present: true, status: 3, ready, owner: null
    , ios: {reason: 'wda_profile_expired', wda: {profile: 'expired', expiresAt}}
  } as Device)
  const actions = {adminMode: false, open: vi.fn(), status: vi.fn(), stop: vi.fn()}
  render(<MantineProvider env='test'>
    <DeviceIconsView devices={[device]} actions={actions} activeAdbReservations={new Map()} />
  </MantineProvider>)
  return {actions, badge: screen.getByRole('button', {name: 'WDA expired'})}
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('WDA diagnostics on device cards', () => {
  it('exposes expiry and recovery even when the iPhone cannot be opened', () => {
    const {badge} = setup(false)
    expect(screen.queryByRole('link')).toBeNull()
    expect(badge).toBeInstanceOf(HTMLButtonElement)
    expect(badge.tabIndex).toBe(0)
    const localExpiry = new Date(expiresAt).toLocaleString()
    const description = `${recovery} ${localExpiry}`
    expect(screen.getByRole('button', {name: 'WDA expired', description})).toBe(badge)
    expect(badge.getAttribute('title')).toBe(description)

    act(() => badge.focus())
    expect(document.activeElement).toBe(badge)
    fireEvent.click(badge)
    expect(badge.getAttribute('aria-expanded')).toBe('true')
    const details = within(screen.getByRole('dialog', {name: 'WDA expired'}))
    expect(details.getByText(recovery)).toBeTruthy()
    expect(details.getByText(localExpiry).getAttribute('datetime')).toBe(expiresAt)

    fireEvent.keyDown(badge, {key: 'Escape'})
    expect(badge.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(badge)
  })

  it('opens independently of the device link and dismisses on click or outside touch', () => {
    const {actions, badge} = setup(true)
    expect(screen.getByRole('link').contains(badge)).toBe(false)
    fireEvent.click(badge)
    expect(badge.getAttribute('aria-expanded')).toBe('true')
    expect(actions.open).not.toHaveBeenCalled()
    fireEvent.click(badge)
    expect(badge.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(badge)
    expect(badge.getAttribute('aria-expanded')).toBe('true')
    fireEvent.touchStart(document.body)
    expect(badge.getAttribute('aria-expanded')).toBe('false')
  })
})

it('keeps maintenance with the OS and full battery while the ADB badge can wrap separately', () => {
  const device = enhanceDevice({
    serial: 'phone', platform: 'Android', version: '16', present: true, status: 3, ready: true
    , battery: {level: 100, scale: 100}
    , owner: {email: 'tester@example.test', reservationId: 'reservation'}
  } as Device)
  const actions = {adminMode: false, open: vi.fn(), status: vi.fn(), stop: vi.fn()}
  const privilege = currentUser.privilege
  currentUser.privilege = 'admin'
  try {
    render(<MantineProvider env='test'>
      <DeviceIconsView devices={[device]} actions={actions} activeAdbReservations={new Map([['phone', 'reservation']])} />
    </MantineProvider>)
    const row = screen.getByText('Android 16').parentElement!
    expect(row.style.getPropertyValue('--group-wrap')).toBe('nowrap')
    expect(within(row).getByText('100%')).toBeTruthy()
    expect(within(row).getByRole('button', {name: 'Start maintenance'})).toBeTruthy()
    expect(row.contains(screen.getByText('ADB'))).toBe(false)
  }
  finally {
    currentUser.privilege = privilege
  }
})

it('offers Stop Using on the card of a device that is kept for this user', () => {
  const kept = enhanceDevice({serial: 'phone', present: true, status: 3, ready: false, owner: null
    , claimed: true, claimedByYou: true, claimExpiresAt: Date.now() + 60000} as Device)
  const actions = {adminMode: false, open: vi.fn(), status: vi.fn(), stop: vi.fn()}
  render(<MantineProvider env='test'>
    <DeviceIconsView devices={[kept]} actions={actions} activeAdbReservations={new Map()} />
  </MantineProvider>)
  fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
  expect(actions.status).toHaveBeenCalledWith(expect.anything(), kept, false)
})
