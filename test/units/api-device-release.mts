import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import sinon from 'sinon'
import type {Response} from 'express'
import type {ApiRequest} from '../../lib/types/units-api.js'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'
import {deviceCleanupTimeoutMs} from '../../lib/util/cleanup-timeout.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

const loadDevice = sinon.stub()
const loadDeviceBySerial = sinon.stub()
const dropRestoreClaim = sinon.stub()
const restoreDb = mockModule(new URL('../../lib/db/api.js', import.meta.url), {
  default: {loadDevice, loadDeviceBySerial, dropRestoreClaim}
})
const restoreAdb = mockModule(new URL('../../lib/util/adbutil.js', import.meta.url), {
  default: () => ({})
})
const restoreLocks = mockModule(new URL('../../lib/util/lockutil.js', import.meta.url), {
  default: {}
})
let deleteUserDeviceBySerial: (req: ApiRequest, res: Response) => void
try {
  const controller = await importFresh(
    new URL('../../lib/units/api/controllers/user.js', import.meta.url)
  )
  deleteUserDeviceBySerial = controller.deleteUserDeviceBySerial
}
finally {
  restoreLocks()
  restoreAdb()
  restoreDb()
}

const owner = {email: 'runner@example.test', name: 'Runner', group: 'runner-group'
  , reservationId: 'reservation-one'}

function fixture(privilege = 'admin', expected: Record<string, string> = {
  reservationId: owner.reservationId, deviceChannel: 'runtime-one'
}) {
  const channelRouter = new EventEmitter()
  const push = {send: sinon.spy()}
  const pushdev = {send: sinon.spy()}
  const device = {serial: 'device', present: true, ready: true
    , owner: {...owner}, channel: 'runtime-one', usage: 'automation'}
  loadDevice.reset()
  loadDevice.returns(Promise.resolve({toArray: async() => [device]}))
  let resolveResponse!: () => void
  const responded = new Promise<void>(resolve => {
    resolveResponse = resolve
  })
  const response = {statusCode: 200, body: null as any
    , status(code: number) {
      this.statusCode = code
      return this
    }
    , json(body: unknown) {
      this.body = body
      resolveResponse()
      return this
    }
  }
  const req = {swagger: {params: {serial: {value: 'device'}
    , ...Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, {value}]))}}
    , user: {email: 'admin@example.test', privilege, groups: {subscribed: ['visible-group']}}
    , options: {channelRouter, push, pushdev}}
  const release = () => deleteUserDeviceBySerial(req as unknown as ApiRequest,
    response as unknown as Response)
  function left(reservationId = owner.reservationId) {
    channelRouter.emit(wireutil.global, Buffer.from(wireutil.global), wireutil.envelope(
      new wire.LeaveGroupMessage('device', {...owner, reservationId}, 'ungroup_request')
    ))
  }
  return {release, responded, response, req, device, push, pushdev, left, channelRouter}
}

async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); ++i) {
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  assert.ok(check(), 'Expected request to progress')
}

describe('conditional device release API', function() {
  it('keeps group-scoped lookup and admin release, fencing the provider request', async function() {
    const f = fixture()
    f.release()
    await until(() => f.push.send.calledOnce)
    assert.deepEqual(loadDevice.firstCall.args, [['visible-group'], 'device'])
    const [channel, bytes] = f.push.send.firstCall.args[0]
    assert.equal(channel, 'runtime-one')
    const envelope = wire.Envelope.decode(bytes)
    const message = wire.UngroupMessage.decode(envelope.message)
    assert.equal(message.reservationId, owner.reservationId)
    assert.equal(message.requirements[0]?.value, 'device')
    f.left('new-reservation')
    assert.equal(f.response.body, null, 'An unrelated leave must not acknowledge this release')
    f.left()
    await f.responded
    assert.equal(f.response.statusCode, 200)
    assert.equal(f.channelRouter.listenerCount(wireutil.global), 0)
  })

  for (const changed of ['reservation', 'runtime'] as const) {
    it('rejects a changed ' + changed + ' before sending any command', async function() {
      const f = fixture()
      if (changed === 'reservation') {
        f.device.owner.reservationId = 'new-reservation'
      }
      else {
        f.device.channel = 'new-runtime'
      }
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 409)
      assert.equal(f.push.send.called, false)
    })
  }

  it('soon answers when the device goes away', async function() {
    const absent = wireutil.envelope(new wire.DeviceAbsentMessage('device'))
    const other = wireutil.envelope(new wire.DeviceAbsentMessage('other'))
    const answer = async(platform: string, after: (f: ReturnType<typeof fixture>
      , clock: sinon.SinonFakeTimers) => Promise<unknown>) => {
      const f = fixture()
      Object.assign(f.device, {platform})
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
      try {
        f.release()
        for (let i = 0; i < 100 && !f.push.send.called; ++i) {
          await new Promise(resolve => setImmediate(resolve))
        }
        for (const message of [other, absent]) {
          f.channelRouter.emit(wireutil.global, Buffer.from(wireutil.global), message)
        }
        await after(f, clock)
        return [f.response.statusCode, f.response.body?.description]
      }
      finally {
        clock.restore()
      }
    }
    assert.deepEqual(await answer('Android', async(f, clock) => {
      await clock.tickAsync(14999)
      assert.equal(f.response.body, null)
      await clock.tickAsync(1)
    }), [504, 'Device went away before it was released'])
    // The release was only on its way
    assert.deepEqual(await answer('Android', async(f, clock) => {
      f.left()
      await clock.tickAsync(15000)
    }), [200, 'Device successfully removed'])
    assert.deepEqual(await answer('iOS', (f, clock) => clock.tickAsync(15000)), [200, undefined])
  })

  describe('once the device has a new worker', function() {
    async function answer(row: object | null, platform = 'Android') {
      const f = fixture()
      Object.assign(f.device, {platform})
      loadDeviceBySerial.reset()
      loadDeviceBySerial.returns(row ? Promise.resolve(row) : Promise.reject(new Error('no db')))
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
      try {
        f.release()
        const flush = async() => {
          for (let i = 0; i < 10; ++i) {
            await new Promise(resolve => setImmediate(resolve))
          }
        }
        await flush()
        assert.equal(f.push.send.callCount, 1)
        const ready = (serial: string) => f.channelRouter.emit(wireutil.global
          , Buffer.from(wireutil.global), wireutil.envelope(
            new wire.DeviceReadyMessage(serial, 'runtime-one')))
        ready('other')
        await flush()
        assert.equal(loadDeviceBySerial.callCount, 0)
        ready('device')
        ready('device')
        await flush()
        const soon = f.response.body?.description
        await clock.tickAsync(15000)
        const done = f.response.body !== null
        assert.equal(f.channelRouter.listenerCount(wireutil.global), done ? 0 : 1)
        return [soon, f.response.statusCode, f.response.body?.description]
      }
      finally {
        clock.restore()
      }
    }
    const released = 'Device successfully removed'
    const lost = 'Device went away before it was released'

    it('confirms the release when the reservation ended with the old one', async function() {
      assert.deepEqual(await answer({owner: null}), [released, 200, released])
      assert.deepEqual(await answer({owner: null, restoreOwner: null}), [released, 200, released])
      assert.deepEqual(await answer({owner: {email: 'next@example.test'}})
        , [released, 200, released])
    })

    it('does not confirm it when the owner gets the device back', async function() {
      assert.deepEqual(await answer({owner: null, restoreOwner: {email: owner.email}})
        , [undefined, 504, lost])
      assert.deepEqual(await answer({owner: {email: owner.email, reservationId: 'reservation-two'}})
        , [undefined, 504, lost])
      assert.deepEqual(await answer(null), [undefined, 504, lost])
    })

    it('goes on for an iPhone', async function() {
      assert.deepEqual(await answer({owner: null}, 'iOS'), [undefined, 200, undefined])
    })
  })

  it('does not grant an ordinary viewer administrative release', async function() {
    const f = fixture('user')
    f.release()
    await f.responded
    assert.equal(f.response.statusCode, 403)
    assert.equal(f.response.body.description,
      'You cannot release this device. Not owned by you')
    assert.equal(f.push.send.called, false)
  })

  it('says a free device is not in use instead of owned by someone else', async function() {
    const f = fixture('user')
    Object.assign(f.device, {owner: null})
    f.release()
    await f.responded
    assert.equal(f.response.statusCode, 403)
    assert.equal(f.response.body.description,
      'You cannot release this device. It is not in use')
    assert.equal(f.push.send.called, false)
  })

  describe('of a device that waits to go back to its owner', function() {
    const requester = 'admin@example.test'

    function waiting(expected: Record<string, string> = {}, email = requester) {
      const f = fixture('user', expected)
      const row = {owner: null, usage: null, status: 4, group: {id: 'group'}
        , restoreOwner: {email, usage: null, timeout: null, expiresAt: Date.now() + 60000}}
      Object.assign(f.device, row)
      // Loading strips the claim from the object, so each load needs a new one
      loadDevice.reset()
      loadDevice.callsFake(async() => ({toArray: async() => [{...f.device}]}))
      dropRestoreClaim.reset()
      dropRestoreClaim.resolves(true)
      return f
    }

    it('gives up the claim without asking a worker, and tells others', async function() {
      const f = waiting()
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 200)
      assert.deepEqual(dropRestoreClaim.args, [['device', requester]])
      assert.equal(f.push.send.called, false)
      assert.equal(f.pushdev.send.callCount, 1)
      assert.equal(f.pushdev.send.calledAfter(dropRestoreClaim), true)
      const [channel, data] = f.pushdev.send.firstCall.args[0]
      assert.equal(channel, wireutil.global)
      const envelope = wire.Envelope.decode(data)
      assert.equal(envelope.type, wire.DeviceClaimDroppedMessage.$code)
      assert.equal(wire.DeviceClaimDroppedMessage.decode(envelope.message).serial, 'device')
    })

    it('does so for a device that is away for a reboot', async function() {
      const f = waiting()
      Object.assign(f.device, {present: false, status: 3})
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 200)
    })

    it('does so while a new worker still starts after a reboot', async function() {
      const f = waiting()
      Object.assign(f.device, {ready: false, status: 3})
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 200)
      assert.equal(loadDevice.callCount, 1)
    })

    it('tries again while an absent device still has its owner', async function() {
      const f = waiting()
      Object.assign(f.device, {present: false})
      dropRestoreClaim.onFirstCall().resolves(false)
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 200)
      assert.equal(dropRestoreClaim.callCount, 2)
      assert.equal(f.pushdev.send.callCount, 1)
    })

    it('leaves the claim of somebody else alone', async function() {
      const f = waiting({}, 'other@example.test')
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 403)
      assert.equal(dropRestoreClaim.called, false)
    })

    it('leaves the claim alone if one reservation is to be released', async function() {
      const f = waiting({reservationId: 'old', deviceChannel: 'runtime-one'})
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 403)
      assert.equal(dropRestoreClaim.called, false)
    })

    it('waits for the owner if the device is being handed over, and releases it', async function() {
      const f = waiting()
      Object.assign(f.device, {status: 3})
      f.release()
      await until(() => loadDevice.calledOnce)
      Object.assign(f.device, {restoreOwner: null, owner: {...owner, email: requester}
        , usage: null})
      for (let i = 0; i < 100 && !f.push.send.called; i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.equal(f.push.send.callCount, 1)
      assert.equal(dropRestoreClaim.called, false)
      f.channelRouter.emit(wireutil.global, Buffer.from(wireutil.global), wireutil.envelope(
        new wire.LeaveGroupMessage('device', {...owner, email: requester}, 'ungroup_request')
      ))
      await f.responded
      assert.equal(f.response.statusCode, 200)
    })

    it('looks again if the claim is gone when it is given up', async function() {
      const f = waiting()
      dropRestoreClaim.callsFake(async() => {
        Object.assign(f.device, {restoreOwner: null})
        return false
      })
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 403)
      assert.equal(loadDevice.callCount, 2)
      assert.equal(f.pushdev.send.called, false)
    })
  })

  it('says an absent device with a stale owner is not in use', async function() {
    const f = fixture('user')
    Object.assign(f.device, {present: false})
    f.release()
    await f.responded
    assert.equal(f.response.statusCode, 403)
    assert.equal(f.response.body.description,
      'You cannot release this device. It is not in use')
    assert.equal(f.push.send.called, false)
  })

  it('allows only the administrator to stop another user’s ADB reservation', async function() {
    const viewer = fixture('user')
    viewer.device.usage = 'adb'
    viewer.release()
    await viewer.responded
    assert.equal(viewer.response.statusCode, 403)
    assert.equal(viewer.push.send.called, false)

    const admin = fixture('admin')
    admin.device.usage = 'adb'
    admin.release()
    await until(() => admin.push.send.calledOnce)
    const envelope = wire.Envelope.decode(admin.push.send.firstCall.args[0][1])
    assert.equal(wire.UngroupMessage.decode(envelope.message).reservationId, owner.reservationId)
    admin.left()
    await admin.responded
    assert.equal(admin.response.statusCode, 200)
  })

  it('does not expose a device outside subscribed groups', async function() {
    const f = fixture()
    loadDevice.returns(Promise.resolve({toArray: async() => []}))
    f.release()
    await f.responded
    assert.equal(f.response.statusCode, 404)
    assert.equal(f.push.send.called, false)
  })

  for (const field of ['reservationId', 'deviceChannel']) {
    it('requires both identity fields when only ' + field + ' is supplied', async function() {
      const f = fixture('admin', {[field]: 'one'})
      f.release()
      await f.responded
      assert.equal(f.response.statusCode, 400)
      assert.equal(loadDevice.called, false)
    })
  }

  it('preserves the existing unconditional API contract for older clients', async function() {
    const f = fixture('admin', {})
    f.release()
    await until(() => f.push.send.calledOnce)
    const envelope = wire.Envelope.decode(f.push.send.firstCall.args[0][1])
    assert.equal(wire.UngroupMessage.decode(envelope.message).reservationId, null)
    f.left()
    await f.responded
    assert.equal(f.response.statusCode, 200)
  })

  it('names the session of the owner, and no session of somebody else', async function() {
    const requested = async(email: string, platform?: string) => {
      const f = fixture('admin', {})
      Object.assign(f.device, {platform, usage: null, owner: {...owner, email}})
      f.req.user.email = owner.email
      f.release()
      await until(() => f.push.send.calledOnce)
      f.left()
      await f.responded
      const envelope = wire.Envelope.decode(f.push.send.firstCall.args[0][1])
      return wire.UngroupMessage.decode(envelope.message).reservationId
    }
    assert.equal(await requested(owner.email), owner.reservationId)
    assert.equal(await requested('other@example.test'), null)
    assert.equal(await requested(owner.email, 'iOS'), null)
  })

  it('removes the listener on timeout and ignores a late leave', async function() {
    const f = fixture()
    const respond = sinon.spy(f.response, 'json')
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    try {
      f.release()
      // Let the DB promise run without advancing the response deadline.
      for (let i = 0; i < 100 && !f.push.send.called; ++i) {
        await new Promise(resolve => setImmediate(resolve))
      }
      assert.equal(f.push.send.calledOnce, true)
      assert.equal(f.channelRouter.listenerCount(wireutil.global), 1)
      // The device cleans up after its owner before it confirms the release.
      await clock.tickAsync(deviceCleanupTimeoutMs)
      assert.equal(respond.callCount, 0)
      await clock.tickAsync(5000)
      await f.responded
      assert.equal(f.response.statusCode, 504)
      assert.equal(f.channelRouter.listenerCount(wireutil.global), 0)
      f.left()
      assert.equal(respond.callCount, 1)
    }
    finally {
      clock.restore()
      respond.restore()
    }
  })
})
