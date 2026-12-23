import {io, type Socket} from 'socket.io-client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import type {Device} from './devices/types'
import {GroupRequestTimeoutError, inviteDevice, kickDevice} from './group'

let socket: Socket
vi.mock('./socket', () => ({
  getSocket: () => socket
  , emit: (event: string, ...args: unknown[]) => socket.emit(event, ...args)
}))

const phone = {serial: 'phone', channel: 'provider', usable: true, platform: 'Android'
  , owner: {email: 'viewer@example.test', reservationId: 'original'}} as Device

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ok: false}))
  socket = io({autoConnect: false, forceNew: true})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each(['invite', 'kick'])('keeps an expired %s out of the Socket.IO reconnect buffer', async(action) => {
  // On wake the heartbeat can have expired before the disconnect event runs.
  socket.connected = true
  Object.assign(socket.io, {engine: {transport: {writable: true}, _hasPingExpired: () => true}})
  socket.emit('other.event')
  const result = action === 'kick' ? kickDevice(phone) : inviteDevice({...phone, owner: null})
  const timedOut = expect(result).rejects.toThrow(GroupRequestTimeoutError)
  await vi.advanceTimersByTimeAsync(15000)
  await timedOut
  expect(socket.sendBuffer.map(packet => packet.data[0])).toEqual(['other.event', 'tx.cleanup'])
  expect(socket.listeners('connect')).toHaveLength(0)
})
