import {act, cleanup, renderHook, waitFor} from '@testing-library/react'
import type {ReactNode} from 'react'
import {MemoryRouter, useLocation} from 'react-router'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {ApiError} from '@/core/api'
import {appState} from '@/core/app-state'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'

const mocks = vi.hoisted(() => ({kick: vi.fn(), release: vi.fn(), confirm: vi.fn(), notify: vi.fn()
  , user: {email: 'admin@example.test', privilege: 'admin'}, groupDevices: [] as Device[]}))
vi.mock('@/core/group', () => ({kickDevice: mocks.kick, releaseDevice: mocks.release}))
vi.mock('@/core/user', () => ({currentUser: mocks.user}))
vi.mock('@/core/devices/store', () => ({useUserDevices: () => ({devices: mocks.groupDevices})}))
vi.mock('@/core/devices/adb-tunnels', () => ({canStopAdbTunnel: () => false
  , matchesAdbReservation: () => false, useActiveAdbTunnels: () => new Map()}))
vi.mock('@/ui/modals', () => ({openConfirm: mocks.confirm}))
vi.mock('@/ui/modes', () => ({useStandalone: () => false}))
vi.mock('@/ui/notify', () => ({notifyFailure: mocks.notify}))
import {useDeviceActions} from './use-device-actions'

function phone(overrides: Partial<Device> = {}): Device {
  return {serial: 'phone', channel: 'channel', present: true, status: 3, ready: true, usable: false
    , state: 'busy', owner: {email: 'other@example.test', name: 'Other', reservationId: 'r'}
    , using: false, adminAccess: true, ...overrides} as Device
}

const control = {readOnly: false} as unknown as Control

function setup(device: Device, readOnly = false) {
  const wrapper = ({children}: {children: ReactNode}) =>
    <MemoryRouter initialEntries={['/control/phone']}>{children}</MemoryRouter>
  return renderHook(() => ({
    actions: useDeviceActions(device, {...control, readOnly}), location: useLocation()
  }), {wrapper})
}

beforeEach(() => {
  mocks.kick.mockReset().mockResolvedValue(undefined)
  mocks.release.mockReset().mockResolvedValue(undefined)
  mocks.confirm.mockReset().mockResolvedValue(true)
  mocks.notify.mockReset()
  mocks.groupDevices = []
})
afterEach(cleanup)

describe('Stop Using on the control page', () => {
  it('asks an administrator before releasing another user\'s device from them', async() => {
    const device = phone()
    const {result} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(mocks.release).toHaveBeenCalledWith(expect.objectContaining({
      serial: 'phone', channel: 'channel', owner: expect.objectContaining({reservationId: 'r'})
    })))
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Other is using this device. Release it from them?'
    }))
    expect(mocks.kick).not.toHaveBeenCalled()
    await waitFor(() => expect(result.current.location.pathname).toBe('/devices'))
  })

  it('releases the user\'s own device through the API while its worker restarts', async() => {
    const {user} = appState
    appState.user = mocks.user as typeof appState.user
    const device = phone({status: 4, adminAccess: false, owner: {email: mocks.user.email, name: 'Me', reservationId: 'r'}})
    const waiting = setup(device, true)
    act(() => waiting.result.current.actions.stopUsing(device))
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(device)
    expect(mocks.kick).not.toHaveBeenCalled()
    expect(waiting.result.current.location.pathname).toBe('/devices')

    const online = phone({...device, status: 3, using: true})
    const {result} = setup(online)
    act(() => result.current.actions.stopUsing(online))
    expect(mocks.release).toHaveBeenCalledTimes(1)
    expect(mocks.kick).toHaveBeenCalledExactlyOnceWith(online)
    appState.user = user
  })

  it('moves on to another device the administrator holds after releasing the owner', async() => {
    mocks.groupDevices = [phone({serial: 'mine', owner: {email: mocks.user.email}, using: true
      , adminAccess: false})]
    const device = phone()
    const {result} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(result.current.location.pathname).toBe('/control/mine'))
  })

  // The list is read after the dialog and the request; a device someone else holds by then would
  // be asked for by opening it
  it('goes to the device list when the other listed device is no longer held by the administrator', async() => {
    let answer!: (value: boolean) => void
    mocks.confirm.mockReturnValue(new Promise<boolean>((resolve) => {
      answer = resolve
    }))
    mocks.groupDevices = [phone({serial: 'mine', owner: {email: mocks.user.email}, using: true
      , adminAccess: false})]
    const device = phone()
    const {result, rerender} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalled())
    mocks.groupDevices = [phone({serial: 'mine', owner: {email: 'bob@example.test'}, using: false})]
    rerender()
    await act(async() => answer(true))
    await waitFor(() => expect(result.current.location.pathname).toBe('/devices'))
  })

  it('says the device cannot be released when the API refuses it as not held or not ready', async() => {
    mocks.release.mockRejectedValue(new ApiError(403, 'Forbidden', {description: 'not in use'}))
    const device = phone()
    const {result} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(mocks.notify).toHaveBeenCalled())
    expect(String(mocks.notify.mock.calls[0]![0])).toContain('can\'t be released right now')
    expect(mocks.kick).not.toHaveBeenCalled()
  })

  it('refuses rather than kicks unfenced when a reservation has no worker channel', async() => {
    const device = phone({channel: ''})
    const {result} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(mocks.notify).toHaveBeenCalled())
    expect(String(mocks.notify.mock.calls[0]![0])).toContain('can\'t be released right now')
    expect(mocks.kick).not.toHaveBeenCalled()
    expect(mocks.release).not.toHaveBeenCalled()
  })

  it('stays and says so when the device changed hands while confirming', async() => {
    mocks.release.mockRejectedValue(
      new ApiError(409, 'Conflict', {description: 'Device reservation changed'}))
    const device = phone()
    const {result} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(mocks.notify).toHaveBeenCalled())
    expect(String(mocks.notify.mock.calls[0]![0])).toContain('changed hands')
    expect(mocks.kick).not.toHaveBeenCalled()
    expect(result.current.location.pathname).toBe('/control/phone')
  })

  it('leaves the owner alone when the administrator cancels', async() => {
    mocks.confirm.mockResolvedValue(false)
    const device = phone()
    const {result} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalled())
    expect(mocks.kick).not.toHaveBeenCalled()
    expect(mocks.release).not.toHaveBeenCalled()
    expect(result.current.location.pathname).toBe('/control/phone')
  })

  it('releases the user\'s own device without asking', async() => {
    const device = phone({owner: {email: mocks.user.email, reservationId: 'r'}, using: true
      , adminAccess: false, usable: true, state: 'using'})
    const {result} = setup(device)
    act(() => result.current.actions.stopUsing(device))
    await waitFor(() => expect(mocks.kick).toHaveBeenCalledWith(device))
    expect(mocks.confirm).not.toHaveBeenCalled()
  })
})
