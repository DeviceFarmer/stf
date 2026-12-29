import {MantineProvider} from '@mantine/core'
import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {enhanceDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {currentUser} from '@/core/user'
import {DeviceIconsView} from './DeviceIconsView'
import classes from './DeviceList.module.css'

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

function renderAdbCard(overrides: Partial<Device> = {}) {
  const device = enhanceDevice({
    serial: 'phone', platform: 'Android', present: true, status: 3, ready: true
    , owner: {email: 'tester@example.test', reservationId: 'reservation'}
    , ...overrides
  } as Device)
  const actions = {adminMode: false, open: vi.fn(), status: vi.fn(), stop: vi.fn()}
  render(<MantineProvider env='test'>
    <DeviceIconsView devices={[device]} actions={actions} activeAdbReservations={new Map([['phone', 'reservation']])} />
  </MantineProvider>)
  const meta = screen.getByRole('listitem').querySelector<HTMLElement>(`.${classes.tileMeta}`)!
  const adb = within(meta).getByText('ADB')
  expect(meta.lastElementChild?.contains(adb)).toBe(true)
  return meta
}

it('centers a lone ADB badge without an empty row or gap before it', () => {
  expect(renderAdbCard().childElementCount).toBe(1)
})

it('keeps a maintenance indicator even without OS and battery readings', () => {
  const maintenance = {email: 'admin@example.test', name: 'Admin', reason: 'Repair', since: 1}
  const meta = renderAdbCard({maintenance})
  expect(within(meta).getByRole('img', {name: /Repair/})).toBeTruthy()
})

function renderFullBatteryCard() {
  const privilege = currentUser.privilege
  currentUser.privilege = 'admin'
  try {
    const meta = renderAdbCard({
      version: '8.1.0', sdk: '27'
      , battery: {level: 100, scale: 100, health: 'good', source: 'usb', status: 'full', temp: 24, voltage: 4}
    })
    const os = within(meta).getByText('Android 8.1.0')
    const row = os.parentElement!
    const battery = within(row).getByText('100%')
    const wrench = within(row).getByRole('button', {name: 'Start maintenance'})
    return {meta, row, os, battery, wrench}
  }
  finally {
    currentUser.privilege = privilege
  }
}

it('keeps the OS, battery and wrench together and lets ADB wrap separately', () => {
  const {meta, row, os, battery, wrench} = renderFullBatteryCard()
  expect(row.parentElement).toBe(meta)
  expect(meta.style.getPropertyValue('--group-wrap')).toBe('wrap')
  expect(row.style.getPropertyValue('--group-wrap')).toBe('nowrap')
  expect(meta.childElementCount).toBe(2)
  expect(os.title).toBe('Android 8.1.0 (SDK 27)')
  expect(getComputedStyle(meta).containerType).toBe('inline-size')
  expect(getComputedStyle(meta).alignSelf).toBe('stretch')
  expect(getComputedStyle(os).textOverflow).toBe('ellipsis')
  expect(getComputedStyle(battery).flexShrink).toBe('0')
  expect(wrench.tabIndex).toBe(0)
})

it('allows room for Android 8.1.0, 100% and the wrench across narrow card widths', () => {
  const {meta, os, row, battery} = renderFullBatteryCard()
  // Supply the default Mantine spacing and scale without loading the entire theme.
  meta.style.setProperty('--mantine-spacing-sm', '12px')
  meta.style.setProperty('--mantine-scale', '1')
  row.style.gap = 'var(--group-gap)'
  const inset = 1 + 12 + parseFloat(getComputedStyle(meta).marginInlineStart)
  const gaps = 2 * parseFloat(getComputedStyle(row).gap) + parseFloat(getComputedStyle(battery).gap)
  const icons = Number(battery.querySelector('svg')!.getAttribute('width')) + 22 // sm ActionIcon
  const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules))
  const chip = rules.find((rule): rule is CSSStyleRule =>
    rule instanceof CSSStyleRule && rule.selectorText === `.${classes.chip}`)!
  // jsdom resolves clamp() but has no layout engine to supply container units.
  for (const width of [140, 150, 164, 165, 172, 180, 200]) {
    const available = width - 2 * inset
    os.style.cssText = chip.style.cssText.replace(/([\d.]+)cqi/g, (_, n) => `${Number(n) * available / 100}px`)
    const style = getComputedStyle(os)
    // Reserve 9.1em for the combined width of "Android 8.1.0" and "100%".
    const required = 9.1 * parseFloat(style.fontSize) + 4 * parseFloat(style.paddingLeft) + gaps + icons
    expect(required, `card width ${width}px`).toBeLessThanOrEqual(available)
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
