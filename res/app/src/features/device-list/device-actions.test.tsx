import {cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react'
import {MemoryRouter, useLocation} from 'react-router'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {ApiError} from '@/core/api'
import {appState} from '@/core/app-state'
import {canViewDevice, enhanceDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'

const actions = vi.hoisted(() => ({invite: vi.fn(), kick: vi.fn(), release: vi.fn(), confirm: vi.fn()
  , notify: vi.fn(), standalone: vi.fn(), adminMode: false, user: {privilege: 'user'}}))
vi.mock('@/core/group', () => ({inviteDevice: actions.invite, kickDevice: actions.kick, releaseDevice: actions.release}))
vi.mock('@/core/user', () => ({currentUser: actions.user}))
vi.mock('@/ui/modals', () => ({openConfirm: actions.confirm}))
vi.mock('@/ui/modes', () => ({useAdminMode: () => [actions.adminMode]}))
vi.mock('@/ui/notify', () => ({notifyFailure: actions.notify}))
vi.mock('./standalone', () => ({openStandalone: actions.standalone}))
import {controlHref, useDeviceActions} from './device-actions'
import {StatusButton} from './cells'

function phone(overrides: Partial<Device> = {}): Device {
  return enhanceDevice({serial: 'phone', channel: 'channel', present: true, status: 3, ready: true
    , usage: 'automation', owner: {email: 'runner@example.test', reservationId: 'reservation'}, ...overrides} as Device)
}

function Fixture({device, adbActive}: {device: Device, adbActive: boolean}) {
  const controls = useDeviceActions()
  const location = useLocation()
  return <>
    <a href={controlHref(device)} onClick={(event) => controls.open(event, device)}>Device</a>
    <StatusButton device={device} actions={controls} adbActive={adbActive} />
    <output>{location.pathname}{location.search}</output>
  </>
}

function setup(device = phone(), adbActive = false) {
  render(<AuthProviders><MemoryRouter initialEntries={['/devices']}>
    <Fixture device={device} adbActive={adbActive} />
  </MemoryRouter></AuthProviders>)
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()})
  actions.user.privilege = 'user'
  actions.adminMode = false
  actions.confirm.mockReset().mockResolvedValue(true)
  actions.release.mockReset().mockResolvedValue(undefined)
  actions.notify.mockReset()
  actions.invite.mockReset().mockResolvedValue(undefined)
  actions.kick.mockReset().mockResolvedValue(undefined)
  actions.standalone.mockReset()
})
afterEach(cleanup)

describe('automation viewer entry points', () => {
  it('puts persistent watch intent in card and name hrefs', () => {
    setup()
    expect(screen.getByRole('link').getAttribute('href')).toBe('#/control/phone?mode=watch')
  })
  it.each(['Device', 'Automated'])('opens %s in watch mode without an ownership request', async(label) => {
    setup()
    fireEvent.click(screen.getByText(label))
    expect(screen.getByRole('status').textContent).toBe('/control/phone?mode=watch')
    expect(actions.invite).not.toHaveBeenCalled()
    expect(actions.kick).not.toHaveBeenCalled()
  })
  it.each([{ctrlKey: true}, {metaKey: true}, {button: 1}])(
    'preserves the watch href for native new-tab clicks: %j', (modifier) => {
      setup()
      fireEvent.click(screen.getByRole('link'), modifier)
      expect(screen.getByRole('status').textContent).toBe('/devices')
      expect(screen.getByRole('link').getAttribute('href')).toBe('#/control/phone?mode=watch')
      expect(actions.invite).not.toHaveBeenCalled()
    }
  )
  it.each(['Device', 'Automated'])('opens %s as a standalone viewer with Shift', (label) => {
    const device = phone()
    setup(device)
    fireEvent.click(screen.getByText(label), {shiftKey: true})
    expect(actions.standalone).toHaveBeenCalledWith(device)
    expect(actions.invite).not.toHaveBeenCalled()
    expect(actions.kick).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('/devices')
  })
  it('retains the manual href and acquire-before-navigation behavior for available devices', async() => {
    setup(phone({owner: null, usage: null}))
    expect(screen.getByRole('link').getAttribute('href')).toBe('#/control/phone')
    fireEvent.click(screen.getByRole('link'))
    expect(actions.invite).toHaveBeenCalledOnce()
    expect(await screen.findByText('/control/phone')).toBeTruthy()
  })
})

describe('administrator Stop Automation action', () => {
  it.each([false, true])('shows a confirmed release action for an actual administrator (admin mode: %s)', async(adminMode) => {
    actions.user.privilege = 'admin'
    actions.adminMode = adminMode
    const device = phone()
    setup(device)
    fireEvent.click(screen.getByRole('button', {name: 'Stop Automation'}))
    await waitFor(() => expect(actions.release).toHaveBeenCalledWith(device))
    expect(actions.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Release this STF reservation? The external automation session must be stopped separately.'
      , danger: true
    }))
    expect(screen.getByRole('status').textContent).toBe('/devices')
    expect(actions.invite).not.toHaveBeenCalled()
    expect(actions.kick).not.toHaveBeenCalled()
  })
  it('does not expose the release action to a non-admin even when local admin mode is enabled', () => {
    actions.adminMode = true
    setup()
    expect(screen.queryByRole('button', {name: 'Stop Automation'})).toBeNull()
    fireEvent.click(screen.getByRole('button', {name: 'Automated'}))
    expect(screen.getByRole('status').textContent).toBe('/control/phone?mode=watch')
    expect(actions.confirm).not.toHaveBeenCalled()
    expect(actions.release).not.toHaveBeenCalled()
  })
  it('keeps leased automation view-only instead of offering an unsafe release', () => {
    actions.user.privilege = 'admin'
    setup(phone({automationLeaseId: 'coordinator-lease'}))
    expect(screen.queryByRole('button', {name: 'Stop Automation'})).toBeNull()
    fireEvent.click(screen.getByRole('button', {name: 'Automated'}))
    expect(screen.getByRole('status').textContent).toBe('/control/phone?mode=watch')
    expect(actions.confirm).not.toHaveBeenCalled()
    expect(actions.release).not.toHaveBeenCalled()
  })
  it('keeps name links and Shift-click as watch entry points for administrators', () => {
    actions.user.privilege = 'admin'
    const device = phone()
    setup(device)
    fireEvent.click(screen.getByText('Device'))
    expect(screen.getByRole('status').textContent).toBe('/control/phone?mode=watch')
    fireEvent.click(screen.getByRole('button', {name: 'Stop Automation'}), {shiftKey: true})
    expect(actions.standalone).toHaveBeenCalledWith(device)
    expect(actions.confirm).not.toHaveBeenCalled()
    expect(actions.release).not.toHaveBeenCalled()
  })
  it('leaves the reservation unchanged when confirmation is cancelled', async() => {
    actions.user.privilege = 'admin'
    actions.confirm.mockResolvedValueOnce(false)
    setup()
    const button = screen.getByRole('button', {name: 'Stop Automation'})
    fireEvent.click(button)
    await waitFor(() => expect(button.hasAttribute('data-loading')).toBe(false))
    expect(actions.release).not.toHaveBeenCalled()
    expect(actions.kick).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe('/devices')
  })
  it('captures the reservation before confirmation and retains a changed-reservation API rejection', async() => {
    actions.user.privilege = 'admin'
    let confirm!: (value: boolean) => void
    actions.confirm.mockReturnValueOnce(new Promise<boolean>(resolve => {
      confirm = resolve
    }))
    const error = new Error('Device session changed')
    actions.release.mockRejectedValueOnce(error)
    const device = phone()
    setup(device)
    fireEvent.click(screen.getByRole('button', {name: 'Stop Automation'}))
    device.owner!.reservationId = 'replacement'
    confirm(true)
    await waitFor(() => expect(actions.notify).toHaveBeenCalledWith(error, 'Error'))
    expect(actions.release).toHaveBeenCalledWith(expect.objectContaining({
      owner: expect.objectContaining({reservationId: 'reservation'})
    }))
    expect(actions.kick).not.toHaveBeenCalled()
    expect(actions.invite).not.toHaveBeenCalled()
  })
  it('preserves the disconnected status for an absent device retaining old automation ownership', () => {
    actions.user.privilege = 'admin'
    setup(phone({present: false}))
    expect(screen.getByRole('button', {name: 'Disconnected'})).toBeTruthy()
    expect(screen.queryByRole('button', {name: 'Stop Automation'})).toBeNull()
  })
  it('retains Stop Using and the ordinary manual release path outside automation', async() => {
    actions.user.privilege = 'admin'
    const device = phone({usage: null, using: true})
    setup(device)
    fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
    await waitFor(() => expect(actions.kick).toHaveBeenCalledWith(device, false))
    expect(actions.confirm).not.toHaveBeenCalled()
    expect(actions.release).not.toHaveBeenCalled()
  })
})

describe('ADB device ownership', () => {
  it('lets the ADB reservation owner open ordinary control without another invite', () => {
    const device = phone({usage: 'adb', using: true})
    setup(device, true)
    expect(canViewDevice(device)).toBe(true)
    expect(screen.getByRole('link').getAttribute('href')).toBe('#/control/phone')
    expect(screen.getByRole('button', {name: 'Stop Using'})).toBeTruthy()
    fireEvent.click(screen.getByRole('link'))
    expect(actions.invite).not.toHaveBeenCalled()
  })

  it('keeps another user’s ADB reservation busy and prevents a viewer from releasing it', () => {
    actions.adminMode = true
    const device = phone({usage: 'adb', using: false})
    setup(device, true)
    expect(canViewDevice(device)).toBe(false)
    expect(screen.queryByRole('button', {name: 'Stop Using'})).toBeNull()
    fireEvent.click(screen.getByRole('button', {name: 'Busy'}))
    expect(actions.release).not.toHaveBeenCalled()
    expect(actions.kick).not.toHaveBeenCalled()
  })

  it.each([false, true])('lets an administrator release an active ADB reservation (admin mode: %s)', async(adminMode) => {
    actions.adminMode = adminMode
    actions.user.privilege = 'admin'
    const device = phone({usage: 'adb', using: false})
    setup(device, true)
    fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
    await waitFor(() => expect(actions.release).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'channel', owner: expect.objectContaining({reservationId: 'reservation'})
    })))
    expect(actions.confirm).not.toHaveBeenCalled()
    expect(actions.kick).not.toHaveBeenCalled()
  })
})

describe('device kept while its worker restarts', () => {
  const claim = {owner: null, usage: null, claimed: true, claimedByYou: true, claimExpiresAt: Date.now() + 60000}
  const held = {usage: null, status: 4, owner: {email: 'me@example.test', reservationId: 'reservation'}} as Partial<Device>
  const user = appState.user
  beforeEach(() => {
    appState.user = {...user, email: 'me@example.test'}
  })
  afterEach(() => {
    appState.user = user
  })

  it.each([
    ['kept for this user', {...claim, ready: false}]
    , ['kept while it is absent', {...claim, present: false}]
    , ['held without a worker', held]
  ] as [string, Partial<Device>][])('gives up a device %s', async(_name, overrides) => {
    const device = phone(overrides)
    setup(device)
    fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
    await waitFor(() => expect(actions.release).toHaveBeenCalledExactlyOnceWith(device))
    expect(actions.kick).not.toHaveBeenCalled()
    expect(actions.invite).not.toHaveBeenCalled()
  })

  it('lets this user take a kept device that is ready', async() => {
    const device = phone(claim)
    setup(device)
    fireEvent.click(screen.getByRole('button', {name: 'Use'}))
    await waitFor(() => expect(actions.invite).toHaveBeenCalledExactlyOnceWith(device))
    expect(actions.release).not.toHaveBeenCalled()
  })

  it.each([
    ['kept for somebody else', {...claim, status: 4, claimedByYou: false}]
    , ['not kept anymore', {...claim, status: 4, claimExpiresAt: Date.now() - 1}]
    , ['held by somebody else', {...held, owner: {email: 'other@example.test', reservationId: 'r'}}]
  ] as [string, Partial<Device>][])('offers nothing for a device %s', (_name, overrides) => {
    setup(phone(overrides))
    expect(screen.queryByRole('button', {name: 'Stop Using'})).toBeNull()
    fireEvent.click(screen.getByRole('button', {name: 'Connected'}))
    expect(actions.release).not.toHaveBeenCalled()
  })
})

describe('administrator kick', () => {
  // A device kept for its previous user is Busy but has no owner, so there is nothing to kick
  it('does not force-kick a device that is only kept for someone', () => {
    actions.user.privilege = 'admin'
    actions.adminMode = true
    setup(phone({owner: null, usage: null, claimed: true, claimedByYou: false
      , claimExpiresAt: Date.now() + 60000}))
    fireEvent.click(screen.getByText('Busy'))
    expect(actions.kick).not.toHaveBeenCalled()
  })

  it('releases the reservation another user holds after confirmation', async() => {
    actions.user.privilege = 'admin'
    actions.adminMode = true
    setup(phone({owner: {email: 'other@example.test', name: 'Other', reservationId: 'r'}, usage: null
      , using: false, adminAccess: true}))
    fireEvent.click(screen.getByText('Busy'))
    await waitFor(() => expect(actions.release).toHaveBeenCalledWith(expect.objectContaining({
      serial: 'phone', channel: 'channel', owner: expect.objectContaining({reservationId: 'r'})
    })))
    expect(actions.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Other is using this device. Release it from them?', danger: true
    }))
    expect(actions.kick).not.toHaveBeenCalled()
  })

  // group.kick goes by serial, so the release is fenced by the reservation the dialog named
  it('releases the reservation the dialog named even if the device changes hands meanwhile', async() => {
    actions.user.privilege = 'admin'
    actions.adminMode = true
    const device = phone({owner: {email: 'alice@example.test', name: 'Alice', reservationId: 'alice'}
      , usage: null, using: false, adminAccess: true})
    let answer!: (value: boolean) => void
    actions.confirm.mockReturnValue(new Promise<boolean>((resolve) => {
      answer = resolve
    }))
    actions.release.mockRejectedValue(
      new ApiError(409, 'Conflict', {description: 'Device reservation changed'}))
    setup(device)
    fireEvent.click(screen.getByText('Busy'))
    await waitFor(() => expect(actions.confirm).toHaveBeenCalled())
    // Bob takes the device while the dialog is open
    device.owner = {email: 'bob@example.test', name: 'Bob', reservationId: 'bob'}
    answer(true)
    await waitFor(() => expect(actions.notify).toHaveBeenCalled())
    expect(actions.release).toHaveBeenCalledWith(expect.objectContaining({
      owner: expect.objectContaining({email: 'alice@example.test', reservationId: 'alice'})
    }))
    expect(actions.kick).not.toHaveBeenCalled()
    expect(String(actions.notify.mock.calls[0]![0])).toContain('changed hands')
  })

  it('force-kicks an owner recorded without a reservation', async() => {
    actions.user.privilege = 'admin'
    actions.adminMode = true
    setup(phone({owner: {email: 'other@example.test'}, usage: null, using: false, adminAccess: true}))
    fireEvent.click(screen.getByText('Busy'))
    await waitFor(() =>
      expect(actions.kick).toHaveBeenCalledWith(expect.objectContaining({serial: 'phone'}), true))
    expect(actions.release).not.toHaveBeenCalled()
  })

  it('leaves the owner alone when the kick is not confirmed', async() => {
    actions.user.privilege = 'admin'
    actions.adminMode = true
    actions.confirm.mockResolvedValue(false)
    setup(phone({owner: {email: 'other@example.test', reservationId: 'r'}, usage: null
      , using: false, adminAccess: true}))
    fireEvent.click(screen.getByText('Busy'))
    await waitFor(() => expect(actions.confirm).toHaveBeenCalled())
    expect(actions.kick).not.toHaveBeenCalled()
    expect(actions.release).not.toHaveBeenCalled()
  })
})

describe('administrator access to another user\'s device', () => {
  function held() {
    return phone({owner: {email: 'other@example.test', reservationId: 'r'}, usage: null
      , using: false, adminAccess: true})
  }

  it('shows it as Busy, not as Using, yet lets the administrator view and control it', () => {
    actions.user.privilege = 'admin'
    const device = held()
    expect(device.state).toBe('busy')
    expect(device.using).toBe(false)
    expect(device.usable).toBe(false)
    expect(canViewDevice(device)).toBe(true)
    setup(device)
    expect(screen.getByRole('button', {name: 'Busy'})).toBeTruthy()
    expect(screen.queryByRole('button', {name: 'Stop Using'})).toBeNull()
    expect(screen.getByRole('link').getAttribute('href')).toBe('#/control/phone')
    fireEvent.click(screen.getByRole('link'))
    expect(actions.invite).not.toHaveBeenCalled()
  })

  it('does not kick the owner outside admin mode', () => {
    actions.user.privilege = 'admin'
    setup(held())
    fireEvent.click(screen.getByRole('button', {name: 'Busy'}))
    expect(actions.confirm).not.toHaveBeenCalled()
    expect(actions.kick).not.toHaveBeenCalled()
  })

  it('gives a regular user no access to someone else\'s device', () => {
    const device = phone({owner: {email: 'other@example.test', reservationId: 'r'}, usage: null
      , using: false, adminAccess: false})
    expect(device.state).toBe('busy')
    expect(canViewDevice(device)).toBe(false)
  })
})
