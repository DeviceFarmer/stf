import {act, cleanup, fireEvent, render, screen} from '@testing-library/react'
import {MemoryRouter, useLocation} from 'react-router'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {enhanceDevice} from '@/core/devices/enhance'
import type {Device} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'
import {DeviceIconsView} from './DeviceIconsView'
import {useDeviceActions} from './device-actions'

const {socket, emit, notify} = await vi.hoisted(async() => {
  const {EventEmitter} = await import('eventemitter3')
  return {socket: Object.assign(new EventEmitter(), {connected: true, sendBuffer: []}), emit: vi.fn(), notify: vi.fn()}
})
vi.mock('@/core/socket', () => ({getSocket: () => socket, emit, onSocket: vi.fn()}))
vi.mock('@/ui/notify', () => ({notifyFailure: notify}))
vi.mock('@/ui/modes', () => ({useAdminMode: () => [false]}))

const phone = enhanceDevice({serial: 'phone/1', channel: 'channel', platform: 'Android'
  , present: true, status: 3, ready: true, owner: null} as Device)

function Fixture({device}: {device: Device}) {
  const location = useLocation()
  return <>
    <DeviceIconsView devices={[device]} actions={useDeviceActions()} activeAdbReservations={new Map()} />
    <output>{location.pathname}</output>
  </>
}

function setup(device = phone) {
  render(<AuthProviders><MemoryRouter initialEntries={['/devices']}>
    <Fixture device={device} />
  </MemoryRouter></AuthProviders>)
}

function advance(ms: number) {
  return act(async() => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  socket.connected = true
  emit.mockReset()
  notify.mockReset()
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: true, json: async() => ({device: phone})}))
})

afterEach(() => {
  cleanup()
  socket.removeAllListeners()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('device group request deadlines', () => {
  it('clears the card spinner, unsubscribes and ignores a late reservation reply', async() => {
    setup()
    fireEvent.click(screen.getByRole('link'))
    const channel = emit.mock.calls[0]![2]
    expect(screen.getByRole('listitem').getAttribute('aria-busy')).toBe('true')
    await advance(15000)
    expect(screen.getByRole('listitem').getAttribute('aria-busy')).toBe('false')
    expect(fetch).toHaveBeenCalledWith('/api/v1/devices/phone%2F1', expect.objectContaining({cache: 'no-store'}))
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('unreserved')}), 'Error')
    expect(emit).toHaveBeenCalledWith('tx.cleanup', channel)
    expect(socket.listenerCount('tx.done')).toBe(0)
    await act(async() => {
      socket.emit('tx.done', channel, {seq: 0, success: true})
    })
    expect(screen.getByRole('status').textContent).toBe('/devices')
    expect(emit).toHaveBeenCalledTimes(2)
  })

  it.each([
    {platform: 'Android', action: 'invite', elapsed: 15000, success: true}
    , {platform: 'iOS', action: 'invite', elapsed: 70000, success: true}
    , {platform: 'Android', action: 'kick', elapsed: 20000, success: true}
    , {platform: 'iOS', action: 'kick', elapsed: 60000, success: false}
  ])('expires a late $platform $action reply before the suspended timer runs', async({platform, action, elapsed, success}) => {
    const owner = {email: 'viewer@example.test', reservationId: 'old'}
    if (action === 'kick') {
      setup(enhanceDevice({...phone, platform, using: true, owner}))
      fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
    }
    else {
      setup({...phone, platform})
      fireEvent.click(screen.getByRole('link'))
    }
    const channel = emit.mock.calls[0]![2]
    vi.setSystemTime(Date.now() + elapsed)
    await act(async() => {
      socket.emit('tx.done', channel, {seq: 0, success, body: JSON.stringify({owner})})
    })
    expect(screen.getByRole('status').textContent).toBe('/devices')
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('unreserved')}), 'Error')
    expect(emit.mock.calls.map(call => call[0])).toEqual([`group.${action}`, 'tx.cleanup'])
    await advance(60000)
    expect(fetch).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledOnce()
  })

  it('does not repeat a timed-out release or adopt another reservation', async() => {
    const held = enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}})
    setup(held)
    const next = {...held, owner: {...held.owner!, reservationId: 'new'}}
    vi.mocked(fetch).mockResolvedValueOnce({ok: true, json: async() => ({device: next})} as Response)
    const button = screen.getByRole('button', {name: 'Stop Using'})
    fireEvent.click(button)
    expect(button.hasAttribute('data-loading')).toBe(true)
    await advance(15000)
    expect(button.hasAttribute('data-loading')).toBe(false)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('You have a reservation')}), 'Error')
    expect(held.owner?.reservationId).toBe('old')
    expect(emit.mock.calls.map(call => call[0])).toEqual(['group.kick', 'tx.cleanup'])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('keeps the original reservation and provider when Stop Using waits for reconnect', async() => {
    socket.connected = false
    const held = enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}})
    setup(held)
    fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
    held.owner!.reservationId = 'new'
    held.channel = 'other'
    socket.connected = true
    socket.emit('connect')
    expect(emit).toHaveBeenCalledWith('group.kick', 'channel', expect.any(String),
      expect.objectContaining({reservationId: 'old'}))
    await act(async() => {
      socket.emit('tx.done', emit.mock.calls[0]![2], {seq: 0, success: true})
    })
  })

  it('never defers a legacy release without a reservation ID', async() => {
    socket.connected = false
    setup(enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test'}}))
    fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
    await advance(1000)
    socket.connected = true
    socket.emit('connect')
    expect(emit.mock.calls.some(call => call[0] === 'group.kick')).toBe(false)
    expect(notify).toHaveBeenCalledOnce()
  })

  it('checks the deadline if reconnect runs before a suspended timeout callback', async() => {
    socket.connected = false
    setup()
    fireEvent.click(screen.getByRole('link'))
    vi.setSystemTime(Date.now() + 20000)
    socket.connected = true
    socket.emit('connect')
    await advance(15000)
    expect(emit.mock.calls.map(call => call[0])).toEqual(['tx.cleanup'])
  })

  it.each([
    {claimed: true, claimedByYou: false, claimExpiresAt: Number.MAX_SAFE_INTEGER}
    , {claimed: true, claimedByYou: true, claimExpiresAt: Number.MAX_SAFE_INTEGER}
    , {maintenance: {email: 'admin@example.test', name: 'Admin', reason: 'Repair', since: 1}}
    , {present: false}
    , {ready: false}
    , {status: 1}
  ])('does not report an ownerless but unavailable device as unreserved: %j', async(change) => {
    const current = {...phone, ...change}
    vi.mocked(fetch).mockResolvedValueOnce({ok: true, json: async() => ({device: current})} as Response)
    setup()
    fireEvent.click(screen.getByRole('link'))
    await advance(15000)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('timed out')
    }), 'Error')
    expect(notify.mock.calls[0]![0].message).not.toContain('unreserved')
  })

  it('bounds the ownership check and never sends an expired invite on reconnect', async() => {
    socket.connected = false
    vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('Aborted')))
    }))
    setup()
    fireEvent.click(screen.getByRole('link'))
    await advance(18000)
    socket.connected = true
    socket.emit('connect')
    expect(screen.getByRole('listitem').getAttribute('aria-busy')).toBe('false')
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('check the reservation')}), 'Error')
    expect(emit.mock.calls.map(call => call[0])).toEqual(['tx.cleanup'])
  })

  it('allows time for a slow iPhone to wake and cancels the deadline on success', async() => {
    setup({...phone, platform: 'iOS'})
    fireEvent.click(screen.getByRole('link'))
    await advance(40000)
    await act(async() => {
      socket.emit('tx.done', emit.mock.calls[0]![2], {seq: 0, success: true})
    })
    await advance(30000)
    expect(screen.getByRole('status').textContent).toContain('/control/')
    expect(fetch).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })
})
