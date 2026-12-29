import {beforeEach, expect, it, vi} from 'vitest'
import type {Device} from './devices/types'
import {inviteDevice} from './group'

const {socket, emit} = await vi.hoisted(async() => {
  const {EventEmitter} = await import('eventemitter3')
  return {socket: Object.assign(new EventEmitter(), {connected: true, sendBuffer: []}), emit: vi.fn()}
})
vi.mock('./socket', () => ({getSocket: () => socket, emit}))

const phone = {serial: 'phone', channel: 'channel', usable: true, platform: 'Android'} as Device

beforeEach(() => {
  socket.removeAllListeners()
  emit.mockReset()
})

it('removes only the superseded recovery transaction and its listeners', async() => {
  const controller = new AbortController()
  const old = inviteDevice(phone, controller.signal).catch(error => error)
  const current = inviteDevice(phone)
  const [first, second] = emit.mock.calls
  controller.abort()
  expect(await old).toBeInstanceOf(Error)
  expect(socket.listenerCount('tx.done')).toBe(1)
  expect(emit).toHaveBeenCalledWith('tx.cleanup', first![2])
  socket.emit('tx.done', second![2], {seq: 0, success: true})
  await expect(current).resolves.toBe(phone)
  expect(socket.eventNames()).toEqual([])
})

it('does not send an already cancelled invite', async() => {
  await expect(inviteDevice(phone, AbortSignal.abort())).rejects.toThrow()
  expect(emit).not.toHaveBeenCalled()
  expect(socket.eventNames()).toEqual([])
})
