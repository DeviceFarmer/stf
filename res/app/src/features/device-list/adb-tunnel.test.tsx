import {act, cleanup, fireEvent, render, screen, within} from '@testing-library/react'
import {MantineProvider} from '@mantine/core'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {appState} from '@/core/app-state'
import {useActiveAdbTunnels} from '@/core/devices/adb-tunnels'
import {enhanceDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import type {DeviceActions} from './device-actions'
import {DeviceIconsView} from './DeviceIconsView'

const actions: DeviceActions = {
  adminMode: false
  , open: vi.fn()
  , status: vi.fn()
  , stop: vi.fn()
}

function phone(serial: string, overrides: Partial<Device> = {}): Device {
  return enhanceDevice({
    serial, channel: serial, name: `Phone ${serial}`, platform: 'Android', present: true, ready: true, status: 3
    , owner: {email: 'user@example.test', reservationId: `reservation-${serial}`}
    , group: {id: 'shared', name: 'Shared', owner: {email: 'admin@example.test'}}
    , ...overrides
  } as Device)
}

function DeviceCards({devices}: {devices: Device[]}) {
  const activeAdbReservations = useActiveAdbTunnels()
  return (
    <MantineProvider env='test'>
      <DeviceIconsView devices={devices} actions={actions} activeAdbReservations={activeAdbReservations} />
    </MantineProvider>
  )
}

function adbBadge(serial: string) {
  return within(screen.getByText(`Phone ${serial}`).closest('li')!).queryByText('ADB')
}

async function advance(ms = 0) {
  await act(async() => vi.advanceTimersByTimeAsync(ms))
}

function setHidden(hidden: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
  fireEvent(document, new Event('visibilitychange'))
}

describe('device card ADB tunnel badge', () => {
  beforeEach(() => {
    appState.config.adbTunnelStatusEnabled = true
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
      matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
    }))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete appState.config.adbTunnelStatusEnabled
  })

  it('polls once for all cards and shows the badge only while the tunnel is active', async() => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({devices: []}))
      .mockResolvedValueOnce(Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
      .mockResolvedValueOnce(Response.json({devices: []}))
    vi.stubGlobal('fetch', request)
    render(<DeviceCards devices={[phone('tunnel'), phone('bridge', {remoteConnect: true})]} />)

    await advance()
    expect(request).toHaveBeenCalledExactlyOnceWith('/app/api/v1/adb-tunnel/active', expect.objectContaining({
      credentials: 'same-origin', cache: 'no-store', redirect: 'error'
    }))
    expect(adbBadge('tunnel')).toBeNull()
    expect(adbBadge('bridge')).toBeNull()

    await advance(2000)
    expect(request).toHaveBeenCalledTimes(2)
    expect(adbBadge('tunnel')).not.toBeNull()
    expect(adbBadge('bridge')).toBeNull()
    expect(within(screen.getByText('Phone tunnel').closest('li')!).getByRole('button', {name: 'Busy'}))
      .toBeTruthy()

    await advance(2000)
    expect(adbBadge('tunnel')).toBeNull()
  })

  it('explains the badge on hover', async() => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]})))
    render(<DeviceCards devices={[phone('tunnel')]} />)
    await advance()
    fireEvent.mouseEnter(adbBadge('tunnel')!.closest('.mantine-Badge-root')!)
    await advance()
    expect(screen.getByText('An stc ADB tunnel is open to this device')).toBeTruthy()
  })

  it('clears a stale badge on a failed poll and hides it as soon as the device is released', async() => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
      .mockResolvedValueOnce(new Response(null, {status: 503}))
      .mockResolvedValueOnce(Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
    vi.stubGlobal('fetch', request)
    const {rerender} = render(<DeviceCards devices={[phone('tunnel')]} />)

    await advance()
    expect(adbBadge('tunnel')).not.toBeNull()
    await advance(2000)
    expect(adbBadge('tunnel')).toBeNull()
    await advance(2000)
    expect(adbBadge('tunnel')).not.toBeNull()

    rerender(<DeviceCards devices={[phone('tunnel', {status: 1})]} />)
    expect(adbBadge('tunnel')).toBeNull()
    rerender(<DeviceCards devices={[phone('tunnel', {owner: null})]} />)
    expect(adbBadge('tunnel')).toBeNull()
  })

  it('hides a stale badge when the current reservation changes before the next poll', async() => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
      .mockResolvedValueOnce(Response.json({devices: [{serial: 'tunnel', reservationId: 'replacement'}]}))
    vi.stubGlobal('fetch', request)
    const {rerender} = render(<DeviceCards devices={[phone('tunnel')]} />)

    await advance()
    expect(adbBadge('tunnel')).not.toBeNull()
    const owner = {email: 'user@example.test', reservationId: 'replacement'}
    rerender(<DeviceCards devices={[phone('tunnel', {owner})]} />)
    expect(adbBadge('tunnel')).toBeNull()

    await advance(2000)
    expect(adbBadge('tunnel')).not.toBeNull()
  })

  it('aborts an outstanding poll when the device list unmounts', async() => {
    const request = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')), {once: true})
    }))
    vi.stubGlobal('fetch', request)
    const {unmount} = render(<DeviceCards devices={[phone('tunnel')]} />)

    const signal = request.mock.calls[0]?.[1]?.signal
    expect(signal?.aborted).toBe(false)
    unmount()
    expect(signal?.aborted).toBe(true)
    await advance(10000)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('shares one poller between components and stops it with the last one', async() => {
    const request = vi.fn<typeof fetch>().mockImplementation(async() =>
      Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
    vi.stubGlobal('fetch', request)
    const first = render(<DeviceCards devices={[phone('other')]} />)
    const second = render(<DeviceCards devices={[phone('tunnel')]} />)

    await advance()
    expect(request).toHaveBeenCalledTimes(1)
    expect(adbBadge('tunnel')).not.toBeNull()
    first.unmount()
    await advance(2000)
    expect(request).toHaveBeenCalledTimes(2)
    second.unmount()
    await advance(10000)
    expect(request).toHaveBeenCalledTimes(2)

    request.mockImplementation(() => new Promise(() => {}))
    render(<DeviceCards devices={[phone('tunnel')]} />)
    await advance()
    expect(request).toHaveBeenCalledTimes(3)
    expect(adbBadge('tunnel')).toBeNull()
  })

  it('pauses while the page is hidden and refreshes when it is shown again', async() => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
      .mockResolvedValueOnce(Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
      .mockImplementation(async() => Response.json({devices: []}))
    vi.stubGlobal('fetch', request)
    render(<DeviceCards devices={[phone('tunnel')]} />)
    await advance()
    expect(adbBadge('tunnel')).not.toBeNull()

    setHidden(true)
    await advance(10000)
    expect(request).toHaveBeenCalledTimes(1)

    // What was known before may be long outdated
    setHidden(false)
    expect(adbBadge('tunnel')).toBeNull()
    await advance()
    expect(request).toHaveBeenCalledTimes(2)
    expect(adbBadge('tunnel')).not.toBeNull()
    await advance(2000)
    expect(request).toHaveBeenCalledTimes(3)
    expect(adbBadge('tunnel')).toBeNull()
  })

  it('does not poll before the page is first shown', async() => {
    const request = vi.fn<typeof fetch>().mockImplementation(async() => Response.json({devices: []}))
    vi.stubGlobal('fetch', request)
    setHidden(true)
    render(<DeviceCards devices={[phone('tunnel')]} />)
    await advance(10000)
    expect(request).not.toHaveBeenCalled()

    setHidden(false)
    await advance()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('drops a request the page was hidden during and keeps a single poll', async() => {
    let answer: (response: Response) => void = () => {}
    const request = vi.fn<typeof fetch>()
      .mockImplementationOnce(() => new Promise(resolve => {
        answer = resolve
      }))
      .mockImplementation(async() => Response.json({devices: []}))
    vi.stubGlobal('fetch', request)
    render(<DeviceCards devices={[phone('tunnel')]} />)
    setHidden(true)
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    setHidden(false)
    // Another event without a change does not start a second poll
    setHidden(false)
    await advance()
    expect(request).toHaveBeenCalledTimes(2)

    answer(Response.json({devices: [{serial: 'tunnel', reservationId: 'reservation-tunnel'}]}))
    await advance()
    expect(adbBadge('tunnel')).toBeNull()
    await advance(2000)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('skips polling on farms without a configured gateway status endpoint', async() => {
    delete appState.config.adbTunnelStatusEnabled
    const request = vi.fn()
    vi.stubGlobal('fetch', request)
    render(<DeviceCards devices={[phone('tunnel')]} />)

    await advance(3000)
    expect(request).not.toHaveBeenCalled()
    expect(adbBadge('tunnel')).toBeNull()
  })
})
