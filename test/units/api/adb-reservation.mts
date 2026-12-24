import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import type {Response} from 'express'
import sinon from 'sinon'
import type {DeviceDocument} from '../../../lib/types/stf.js'
import type {ApiRequest} from '../../../lib/types/units-api.js'
import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import grouputil, {adbReservationCapability} from '../../../lib/util/grouputil.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

const serial = 'phone'
const channel = 'runtime-phone'
const owner = {email: 'viewer@example.test', name: 'Viewer', group: 'viewer-channel'}
const groups = {subscribed: ['test-device-group']}
const readyDevice: Partial<DeviceDocument> = {serial, channel, present: true, ready: true
  , status: wire.DeviceStatus.ONLINE, platform: 'Android', owner: null}
let device: Partial<DeviceDocument>
 , lockRequests: [string[], string][]
 , unlocked: string[]
 , reserveAdbDevice: typeof import('../../../lib/units/api/controllers/user.js').reserveAdbDevice

const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: {
  async lockDeviceByCurrent(subscribed: string[], requestedSerial: string) {
    lockRequests.push([subscribed, requestedSerial])
    return {replaced: 1, changes: [{new_val: {...device}}]}
  }
  , unlockDevice(unlockedSerial: string) {
    unlocked.push(unlockedSerial)
  }
}})
const restoreAdb = mockModule(new URL('../../../lib/util/adbutil.js', import.meta.url), {
  default: () => ({})
})
try {
  const locks = new URL('../../../lib/util/lockutil.js', import.meta.url)
  const restoreLocks = mockModule(locks, {default: (await importFresh(locks)).default})
  try {
    ({reserveAdbDevice} = await importFresh(
      new URL('../../../lib/units/api/controllers/user.js', import.meta.url)
    ))
  }
  finally {
    restoreLocks()
  }
}
finally {
  restoreAdb()
  restoreDb()
}

async function reserve(overrides: Partial<DeviceDocument> = {}) {
  device = {...readyDevice, ...overrides}
  lockRequests = []
  unlocked = []
  const channelRouter = new EventEmitter()
  const subscriptions = new Set<string>()
  const dispatched: [string, Buffer][] = []
  const replies: {status: number, body: unknown}[] = []
  const req = {body: {serial: 'ignored-body-serial'}
    , swagger: {params: {serial: {value: serial}}}
    , user: {...owner, privilege: 'user', groups}
    , options: {channelRouter
      , sub: {
        subscribe: (topic: string) => subscriptions.add(topic)
      , unsubscribe: (topic: string) => subscriptions.delete(topic)
      }
      , push: {send: (message: [string, Buffer]) => dispatched.push(message)}}}
  const response = Object.assign(new EventEmitter(), {
    destroyed: false, writableFinished: false, statusCode: 200
    , status(code: number) {
      this.statusCode = code
      return this
    }
    , json(body: unknown) {
      replies.push({status: this.statusCode, body: JSON.parse(JSON.stringify(body))})
      this.writableFinished = true
    }
  })
  await reserveAdbDevice(req as unknown as ApiRequest, response as unknown as Response)
  return {channelRouter, dispatched, replies, lockRequests, unlocked, subscriptions, close() {
    response.destroyed = true
    response.emit('close')
  }, joined(usage: string | null, reservationId?: string, group = owner.group) {
    const joinedOwner = new wire.OwnerMessage(owner.email, owner.name, group, reservationId)
    const joined = wireutil.envelope(new wire.JoinGroupMessage(serial, joinedOwner, usage))
    channelRouter.emit(wireutil.global, Buffer.from(wireutil.global), joined)
  }, transactionFailed(transaction: string, reason: string, source = serial) {
    const reply = wireutil.reply(source).fail(reason)
    channelRouter.emit(transaction, Buffer.from(transaction), reply)
  }}
}

describe('ADB reservation API', function() {
  it('requires a fenced provider acknowledgement to reserve an available Android', async() => {
    const capture = await reserve()
    try {
      assert.deepEqual(capture.lockRequests, [[groups.subscribed, serial]])
      const [dispatch] = capture.dispatched
      assert.ok(dispatch)
      assert.equal(dispatch[0], channel)
      const wrapper = wire.Envelope.decode(dispatch[1])
      assert.match(wrapper.channel!, /^txn_/)
      assert.deepEqual([...capture.subscriptions], [wrapper.channel])
      const message = wire.GroupMessage.decode(wrapper.message)
      assert.equal(message.usage, 'adb')
      assert.equal(message.leaseId, null)
      assert.equal(message.timeout, null)
      assert.equal(message.requirements[0]?.value, serial)
      assert.equal(message.requirements[1]?.name, adbReservationCapability.name)
      assert.equal(message.requirements[1]?.value, adbReservationCapability.version)
      assert.equal(message.requirements[1]?.type, wire.RequirementType.EXACT)
      const reservationId = message.owner.reservationId
      assert.ok(reservationId)
      capture.joined(null, 'manual-reservation')
      capture.joined('automation', 'automated-reservation')
      capture.joined('adb', reservationId, 'other-channel')
      capture.joined('adb')
      capture.joined('adb', 'previous-adb-reservation')
      assert.deepEqual(capture.replies, [])
      capture.joined('adb', reservationId)
      assert.deepEqual(capture.replies, [{status: 200, body: {
        success: true, description: 'Device successfully added'
        , owner: {...owner, reservationId}, deviceChannel: channel
      }}])
      assert.equal(capture.channelRouter.listenerCount(wireutil.global), 0)
      assert.equal(capture.subscriptions.size, 0)
      assert.deepEqual(capture.unlocked, [serial])
    }
    finally {
      capture.close()
    }
  })

  it('lets an older worker reject the group request before acquiring a reservation', async() => {
    const capture = await reserve()
    try {
      const start = wire.Envelope.decode(capture.dispatched[0]![1])
      const group = wire.GroupMessage.decode(start.message)
      const reason = new grouputil.RequirementMismatchError(adbReservationCapability.name).message
      // Older workers match the request against the unextended device identity before join.
      await assert.rejects(async() => {
        await grouputil.match({serial}, group.requirements)
      }, {message: reason})
      capture.transactionFailed(start.channel!, reason, 'unrelated-device')
      assert.deepEqual(capture.replies, [])
      capture.transactionFailed(start.channel!, reason)
      assert.deepEqual(capture.replies, [{status: 501, body: {
        success: false
      , description: 'The Android provider must be upgraded to support fenced ADB reservations'
      }}])
      assert.equal(capture.dispatched.length, 1)
      assert.equal(capture.subscriptions.size, 0)
      assert.deepEqual(capture.unlocked, [serial])
    }
    finally {
      capture.close()
    }
  })

  it('cancels the exact reservation after timeout and ignores late replies', async() => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    try {
      const capture = await reserve()
      try {
        const start = wire.Envelope.decode(capture.dispatched[0]![1])
        const group = wire.GroupMessage.decode(start.message)
        await clock.tickAsync(5000)
        assert.deepEqual(capture.replies, [{status: 504, body: {
          success: false, description: 'Device is not responding'
        }}])
        assert.equal(capture.dispatched[1]![0], channel)
        const cancel = wire.Envelope.decode(capture.dispatched[1]![1])
        const ungroup = wire.UngroupMessage.decode(cancel.message)
        assert.equal(ungroup.reservationId, group.owner.reservationId)
    // The device puts them back in this order
    const [first, second] = capture.dispatched.map(([, data]) => wire.Envelope.decode(data))
    assert.ok(first!.orderId)
    assert.equal(second!.orderId, first!.orderId)
    assert.deepEqual([first!.orderSeq, second!.orderSeq], [0, 1])
        capture.transactionFailed(start.channel!, 'Device preparation failed')
        capture.joined('adb', group.owner.reservationId!)
        assert.equal(capture.replies.length, 1)
        assert.equal(capture.subscriptions.size, 0)
      }
      finally {
        capture.close()
      }
    }
    finally {
      clock.restore()
    }
  })

  it('cancels the exact worker reservation when the client disconnects', async() => {
    const capture = await reserve()
    capture.close()
    assert.equal(capture.dispatched.length, 2)
    const [start, cancel] = capture.dispatched
    assert.equal(start![0], channel)
    assert.equal(cancel![0], channel)
    const group = wire.GroupMessage.decode(wire.Envelope.decode(start![1]).message)
    const ungroup = wire.UngroupMessage.decode(wire.Envelope.decode(cancel![1]).message)
    assert.ok(group.owner.reservationId)
    assert.equal(ungroup.reservationId, group.owner.reservationId)
    assert.equal(ungroup.requirements[0]?.value, serial)
    assert.equal(capture.channelRouter.listenerCount(wireutil.global), 0)
    assert.deepEqual(capture.unlocked, [serial])
    assert.deepEqual(capture.replies, [])
  })

  const unavailable: [string, Partial<DeviceDocument>][] = [
    ['an absent device', {present: false}]
    , ['a device still preparing', {ready: false}]
    , ['an offline device', {status: wire.DeviceStatus.OFFLINE}]
    , ['an unauthorized device', {status: wire.DeviceStatus.UNAUTHORIZED}]
    , ['an iOS device', {platform: 'iOS'}]
    , ['a device with an owner', {owner: {...owner, email: 'other@example.test'}}]
    , ['a device with an automation lease', {automationLeaseId: 'managed-lease'}]
    , ['a device held for its previous owner', {
      group: {id: 'test-device-group'} as DeviceDocument['group']
      , restoreOwner: {email: owner.email, usage: null, expiresAt: Number.MAX_SAFE_INTEGER}
    }]
  ]
  for (const [reason, overrides] of unavailable) {
    it(`rejects ${reason} before dispatching a reservation`, async() => {
      const capture = await reserve(overrides)
      assert.equal(capture.replies[0]?.status, 403)
      assert.deepEqual(capture.dispatched, [])
      assert.deepEqual(capture.unlocked, [serial])
    })
  }
})
