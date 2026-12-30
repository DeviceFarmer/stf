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
    await advance(70000)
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
    {platform: 'Android', action: 'invite', success: true}
    , {platform: 'iOS', action: 'invite', success: true}
    , {platform: 'Android', action: 'kick', success: true}
    , {platform: 'iOS', action: 'kick', success: true}
    , {platform: 'Android', action: 'invite', success: false}
  ])('honors a $platform $action reply before the suspended timer runs (success=$success)', async({platform, action, success}) => {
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
    vi.setSystemTime(Date.now() + 90000)
    await act(async() => {
      socket.emit('tx.done', channel, success ? {seq: 0, success, body: JSON.stringify({owner})} :
        {seq: 0, success, data: 'Device is under maintenance'})
    })
    await advance(70000)
    expect(screen.getByRole('status').textContent).toContain(success && action === 'invite' ? '/control/' : '/devices')
    if (success) {
      expect(notify).not.toHaveBeenCalled()
    }
    else {
      expect(notify).toHaveBeenCalledOnce()
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: 'Device is under maintenance'}), 'Error')
    }
    expect(emit.mock.calls.map(call => call[0])).toEqual([`group.${action}`, 'tx.cleanup'])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not repeat a timed-out release or adopt another reservation', async() => {
    const held = enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}})
    setup(held)
    const next = {...held, owner: {...held.owner!, reservationId: 'new'}}
    vi.mocked(fetch).mockResolvedValueOnce({ok: true, json: async() => ({device: next})} as Response)
    const button = screen.getByRole('button', {name: 'Stop Using'})
    fireEvent.click(button)
    expect(button.hasAttribute('data-loading')).toBe(true)
    expect(emit).toHaveBeenCalledWith('group.kick', 'channel', expect.any(String),
      expect.objectContaining({reservationId: 'old'}))
    await advance(65000)
    expect(button.hasAttribute('data-loading')).toBe(false)
    await act(async() => {
      socket.emit('tx.done', emit.mock.calls[0]![2], {seq: 0, success: true})
    })
    expect(notify).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('You have a reservation')}), 'Error')
    expect(held.owner?.reservationId).toBe('old')
    expect(emit.mock.calls.map(call => call[0])).toEqual(['group.kick', 'tx.cleanup'])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it.each(['invite', 'kick', 'legacy kick'])('never queues an offline %s for the next socket', async(action) => {
    socket.connected = false
    const owner = action === 'legacy kick' ? {email: 'viewer@example.test'} :
      {email: 'viewer@example.test', reservationId: 'old'}
    if (action === 'invite') {
      setup()
      fireEvent.click(screen.getByRole('link'))
    }
    else {
      setup(enhanceDevice({...phone, owner, using: true}))
      fireEvent.click(screen.getByRole('button', {name: 'Stop Using'}))
    }
    await advance(0)
    socket.connected = true
    socket.emit('connect')
    expect(emit).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledOnce()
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
    await advance(70000)
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('timed out')
    }), 'Error')
    expect(notify.mock.calls[0]![0].message).not.toContain('unreserved')
  })

  it('bounds the ownership check even when the device API stops answering', async() => {
    vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('Aborted')))
    }))
    setup()
    fireEvent.click(screen.getByRole('link'))
    await advance(73000)
    expect(screen.getByRole('listitem').getAttribute('aria-busy')).toBe('false')
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('check the reservation')}), 'Error')
    expect(emit.mock.calls.map(call => call[0])).toEqual(['group.invite', 'tx.cleanup'])
  })

  it('allows the Android provider to finish preparing a session', async() => {
    setup()
    fireEvent.click(screen.getByRole('link'))
    await advance(62000)
    await act(async() => {
      socket.emit('tx.done', emit.mock.calls[0]![2], {seq: 0, success: true})
    })
    expect(screen.getByRole('status').textContent).toContain('/control/')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('waits for Android cleanup and still accepts a release after the worker leaves', async() => {
    setup(enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}}))
    const button = screen.getByRole('button', {name: 'Stop Using'})
    fireEvent.click(button)
    await advance(25000)
    expect(button.hasAttribute('data-loading')).toBe(true)
    socket.emit('device.change', {data: {serial: phone.serial, present: false}})
    await advance(2000)
    await act(async() => {
      socket.emit('device.released', {serial: phone.serial})
    })
    expect(button.hasAttribute('data-loading')).toBe(false)
    expect(notify).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(socket.listenerCount('device.released')).toBe(0)
  })

  it.each([
    {reservationId: 'old', sleep: 0}
    , {reservationId: undefined, sleep: 0}
    , {reservationId: 'old', sleep: 90000}
  ])('accepts a confirmed release before the timer fires (%j)', async({reservationId, sleep}) => {
    setup(enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}}))
    const button = screen.getByRole('button', {name: 'Stop Using'})
    fireEvent.click(button)
    await advance(64500)
    socket.emit('device.remove', {data: {serial: phone.serial, present: false}})
    await advance(300)
    vi.setSystemTime(Date.now() + sleep)
    socket.emit('device.released', {serial: phone.serial, reservationId})
    await advance(200)
    expect(button.hasAttribute('data-loading')).toBe(false)
    expect(notify).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(socket.listenerCount('device.released')).toBe(0)
  })

  it.each([true, false])('waits for a release if the worker leaves just before timeout (confirmed=%s)', async(confirmed) => {
    setup(enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}}))
    const button = screen.getByRole('button', {name: 'Stop Using'})
    fireEvent.click(button)
    await advance(64500)
    socket.emit('device.remove', {data: {serial: phone.serial, present: false}})
    await advance(1500)
    expect(button.hasAttribute('data-loading')).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    socket.emit('device.released', {serial: phone.serial, reservationId: confirmed ? 'old' : 'different'})
    await advance(0)
    if (confirmed) {
      expect(button.hasAttribute('data-loading')).toBe(false)
      await advance(15000)
      expect(notify).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    }
    else {
      await advance(13999)
      expect(button.hasAttribute('data-loading')).toBe(true)
      await advance(1)
      expect(button.hasAttribute('data-loading')).toBe(false)
      expect(fetch).toHaveBeenCalledOnce()
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({message: expect.stringContaining('timed out')}), 'Error')
    }
    expect(socket.listenerCount('device.released')).toBe(0)
    expect(emit.mock.calls.map(call => call[0])).toEqual(['group.kick', 'tx.cleanup'])
  })

  it('ignores a different reservation even if the worker has gone away', async() => {
    setup(enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}}))
    const button = screen.getByRole('button', {name: 'Stop Using'})
    fireEvent.click(button)
    socket.emit('device.remove', {data: {serial: phone.serial, present: false}})
    socket.emit('device.released', {serial: phone.serial, reservationId: 'other'})
    socket.emit('device.change', {data: {serial: phone.serial, owner: null, likelyLeaveReason: 'ungroup_request'}})
    await advance(1200)
    expect(button.hasAttribute('data-loading')).toBe(true)
    socket.emit('device.released', {serial: phone.serial, reservationId: 'old'})
    await advance(0)
    expect(button.hasAttribute('data-loading')).toBe(false)
    expect(notify).not.toHaveBeenCalled()
  })

  it('accepts a normal Android release after a full minute of cleanup', async() => {
    setup(enhanceDevice({...phone, using: true, owner: {email: 'viewer@example.test', reservationId: 'old'}}))
    const button = screen.getByRole('button', {name: 'Stop Using'})
    fireEvent.click(button)
    await advance(60000)
    expect(button.hasAttribute('data-loading')).toBe(true)
    await act(async() => {
      socket.emit('tx.done', emit.mock.calls[0]![2], {seq: 0, success: true})
    })
    await advance(6000)
    expect(button.hasAttribute('data-loading')).toBe(false)
    expect(notify).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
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
