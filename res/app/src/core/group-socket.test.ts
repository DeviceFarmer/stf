import {io, type Socket} from 'socket.io-client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import type {Device} from './devices/types'
import {inviteDevice, kickDevice} from './group'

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

it.each(['invite', 'kick', 'legacy kick'])('drops an unsent %s when the heartbeat has expired', async(action) => {
  // On wake the heartbeat can have expired before the disconnect event runs.
  socket.connected = true
  Object.assign(socket.io, {engine: {transport: {writable: true}, _hasPingExpired: () => true}})
  socket.emit('other.event')
  const target = action === 'legacy kick' ? {...phone, owner: {email: 'viewer@example.test'}} : phone
  const result = action === 'invite' ? inviteDevice({...phone, owner: null}) : kickDevice(target)
  await expect(result).rejects.toThrow('Device was disconnected')
  expect(socket.listeners('tx.done')).toHaveLength(0)
  expect(fetch).not.toHaveBeenCalled()
  expect(socket.sendBuffer.map(packet => packet.data[0])).toEqual(['other.event', 'tx.cleanup'])
  expect(socket.listeners('connect')).toHaveLength(0)
})
