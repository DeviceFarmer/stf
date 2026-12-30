import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Device} from './devices/types'

type Handler = (event: unknown) => void
const handlers = vi.hoisted(() => new Map<Handler, string>())
const calls = vi.hoisted(() => ({get: vi.fn(), remove: vi.fn(), emit: vi.fn(), transaction: vi.fn()}))
vi.mock('./api', () => ({api: {get: calls.get, delete: calls.remove}}))
vi.mock('./socket', () => ({emit: calls.emit, getSocket: () => ({
  connected: true, sendBuffer: []
  , on: (event: string, handler: Handler) => handlers.set(handler, event)
  , off: (_event: string, handler: Handler) => handlers.delete(handler)
})}))
vi.mock('./transaction', () => ({createTransaction: calls.transaction
  , TransactionError: class extends Error {
    code: unknown
    constructor(code: unknown) {
      super(String(code))
      this.code = code
    }
  }}))
import {inviteDevice, kickDevice, releaseDevice} from './group'
import {TransactionError} from './transaction'

beforeEach(() => {
  calls.remove.mockReset().mockResolvedValue(undefined)
  calls.emit.mockReset()
  calls.transaction.mockReset()
})

describe('conditional device release', () => {
  it('uses the acknowledged reservation and runtime identity rather than an unconditional kick', async() => {
    await releaseDevice({serial: 'phone/one', channel: 'ios:phone/one'
      , owner: {email: 'runner@example.test', reservationId: 'reservation+one'}} as Device)
    expect(calls.remove).toHaveBeenCalledWith(
      '/api/v1/user/devices/phone%2Fone?reservationId=reservation%2Bone&deviceChannel=ios%3Aphone%2Fone'
    )
    expect(calls.emit).not.toHaveBeenCalled()
  })
  it.each([
    {owner: null, channel: 'channel'}
    , {owner: {email: 'runner@example.test'}, channel: 'channel'}
    , {owner: {email: 'runner@example.test', reservationId: 'reservation'}, channel: ''}
  ])('does not fall back to an unfenced release when ownership is incomplete: %j', async(fields) => {
    await expect(releaseDevice({serial: 'phone', ...fields} as Device)).rejects.toThrow('ownership is unavailable')
    expect(calls.remove).not.toHaveBeenCalled()
  })
  it('gives up a device that is kept for this user without naming a reservation', async() => {
    const kept = {serial: 'phone/one', channel: 'channel', owner: null, claimedByYou: true
      , claimExpiresAt: Date.now() + 60000} as Device
    calls.get.mockResolvedValueOnce({device: {owner: null}})
    await releaseDevice(kept)
    expect(calls.remove).toHaveBeenCalledExactlyOnceWith('/api/v1/user/devices/phone%2Fone')
    // Somebody else has it by now
    calls.get.mockResolvedValueOnce({device: {owner: {email: 'other@example.test'}}})
    await expect(releaseDevice(kept)).rejects.toThrow('ownership is unavailable')
    expect(calls.remove).toHaveBeenCalledTimes(1)
  })
  it('retains a server rejection when the reservation changed after confirmation', async() => {
    const error = new Error('Reservation changed')
    calls.remove.mockRejectedValueOnce(error)
    await expect(releaseDevice({serial: 'phone', channel: 'channel'
      , owner: {email: 'runner@example.test', reservationId: 'reservation'}} as Device)).rejects.toBe(error)
  })
})

describe('confirmed ownership acknowledgement', () => {
  it('returns the provider reservation rather than the stale free target snapshot', async() => {
    const device = {serial: 'phone', channel: 'channel', usable: true, owner: null} as Device
    const owner = {email: 'viewer@example.test', reservationId: 'provider-reservation'}
    calls.transaction.mockReturnValue({channel: 'tx.test', promise: Promise.resolve({device, body: {owner}})})
    const accepted = await inviteDevice(device)
    expect(accepted.owner).toEqual(owner)
    expect(device.owner).toBeNull()
    expect(calls.emit).toHaveBeenCalledWith('group.invite', 'channel', 'tx.test', expect.any(Object))
  })
  it('retains normal control compatibility with a legacy provider that returns no reservation', async() => {
    const device = {serial: 'phone', channel: 'channel', usable: true, owner: null} as Device
    calls.transaction.mockReturnValue({channel: 'tx.test', promise: Promise.resolve({device})})
    expect(await inviteDevice(device)).toBe(device)
  })
})

describe('release of a device that goes away', () => {
  const device = {serial: 'phone', channel: 'channel', usable: true, owner: {email: 'a@example.test'}} as Device
  const fire = (event: string, data: unknown) => handlers.forEach((name, handler) => name === event && handler(data))
  const release = (serial: string) => fire('device.released', {serial})
  const change = (data: Partial<Device>) => fire('device.change', {data: {serial: 'phone', ...data}})
  const disconnected = () => calls.transaction.mockReturnValue({channel: 'tx.test'
    , promise: Promise.reject(new (TransactionError as any)('Device was disconnected'))})
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([0, 14000])('succeeds when the release is reported %d ms after that', async(wait) => {
    disconnected()
    const kick = kickDevice(device)
    await vi.advanceTimersByTimeAsync(wait)
    release('phone')
    expect(await kick).toBe(device)
    expect(handlers.size).toBe(0)
  })

  it('succeeds with an older websocket unit', async() => {
    disconnected()
    const kick = kickDevice(device)
    change({owner: null, likelyLeaveReason: 'ungroup_request'})
    expect(await kick).toBe(device)
    expect(handlers.size).toBe(0)
  })

  it('fails when it was never released', async() => {
    disconnected()
    const kick = kickDevice(device).catch((error) => error)
    release('other')
    change({serial: 'other', owner: null, likelyLeaveReason: 'ungroup_request'})
    // The end of the worker, and the next one
    change({owner: null, likelyLeaveReason: 'device_absent'})
    change({owner: null, ready: true})
    await vi.advanceTimersByTimeAsync(15000)
    expect((await kick).message).toBe('Device was disconnected')
    expect(handlers.size).toBe(0)
  })

  it('fails at once when it is refused', async() => {
    calls.transaction.mockReturnValue({channel: 'tx.test'
      , promise: Promise.reject(new (TransactionError as any)('Device access denied'))})
    await expect(kickDevice(device)).rejects.toThrow('Device refused')
  })
})

describe('refused invitations', () => {
  const device = {serial: 'phone', channel: 'channel', usable: true, owner: null} as Device

  it('explains that a device is kept for its previous user', async() => {
    calls.transaction.mockReturnValue({channel: 'tx.test'
      , promise: Promise.reject(new (TransactionError as any)('Device is kept for its previous user'))})
    await expect(inviteDevice(device)).rejects.toThrow('kept for its previous user while it restarts')
  })

  it('explains that a device is in maintenance', async() => {
    calls.transaction.mockReturnValue({channel: 'tx.test'
      , promise: Promise.reject(new (TransactionError as any)('Device is under maintenance'))})
    await expect(inviteDevice(device)).rejects.toThrow('Device is under maintenance')
  })

  it('explains that the screen of an iPhone could not be unlocked', async() => {
    calls.transaction.mockReturnValue({channel: 'tx.test'
      , promise: Promise.reject(new (TransactionError as any)('ios_screen_wake_failed'))})
    await expect(inviteDevice(device)).rejects.toThrow('iPhone screen could not be unlocked')
  })

  it('keeps the generic message for other refusals', async() => {
    calls.transaction.mockReturnValue({channel: 'tx.test'
      , promise: Promise.reject(new (TransactionError as any)('Device access denied'))})
    await expect(inviteDevice(device)).rejects.toThrow('Device refused to join the group')
  })
})
