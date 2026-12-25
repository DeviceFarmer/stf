import assert from 'node:assert/strict'
import events from 'node:events'
import sinon from 'sinon'
import type {Response} from 'express'
import type {AddUserDeviceBody, ApiLock, ApiRequest, AutomationLeaseBody}
  from '../../lib/types/units-api.js'
import {setTimeout as delay} from 'node:timers/promises'
import {automationLeaseMaxTimeoutMs} from '../../lib/util/automation-lease.js'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

let device: any, receipt: string | null
const loadDevice = sinon.spy(() => Promise.resolve({
  toArray: async() => device ? [{...device}] : []
}))
const hasDeviceAutomationRelease = sinon.spy(
  async(serial: string, email: string, leaseId: string) => {
    return serial === 'device' && email === 'runner@example.test' && receipt === leaseId
  })
const restoreMock = mockModule(new URL('../../lib/db/api.js', import.meta.url), {
  default: {loadDevice, hasDeviceAutomationRelease}
})
const unlockDevice = sinon.spy()
const restoreLock = mockModule(new URL('../../lib/util/lockutil.js', import.meta.url), {default: {
  unlockDevice
, lockGenericDevice(_req: unknown, _res: unknown, lock: ApiLock) {
    lock.device = device
    return Promise.resolve(true)
  }
}})
const {addUserDevice, renewAutomationLease, releaseAutomationLease, deleteUserDeviceBySerial,
  getUserDeviceBySerial, rebootUserDeviceBySerial, remoteConnectUserDeviceBySerial,
  remoteDisconnectUserDeviceBySerial} =
  await importFresh(new URL('../../lib/units/api/controllers/user.js', import.meta.url))
restoreMock()
restoreLock()
// The database promises take a few turns of the event loop
const flush = async() => {
  for (let i = 0; i < 5; ++i) {
    await new Promise<void>(resolve => setImmediate(resolve))
  }
}

function fixture(body: AutomationLeaseBody = {leaseId: 'lease-a', timeout: 180000}) {
  const router = new events.EventEmitter()
  const sub = {subscribe: sinon.spy(), unsubscribe: sinon.spy()}
  const push = {send: sinon.spy()}
  const req = {
    body, swagger: {params: {serial: {value: 'device'}, fields: {value: ''}
      , keepOwnership: {value: false}}}
    , user: {email: 'runner@example.test', name: 'Runner', group: 'runner-group', privilege: 'user'
      , groups: {subscribed: ['group']}}
    , options: {channelRouter: router, sub, push, automationLeaseAccounts: ['runner@example.test']}
  } as unknown as ApiRequest<AutomationLeaseBody>
  let status = 200
  let result: any = null
  const res = Object.assign(new events.EventEmitter(), {status(code: number) {
    status = code
    return res
  }, json(value: unknown) {
    result = value
    return res
  }}) as unknown as Response
  return {req, res, router, sub, push, status: () => status, result: () => result}
}

describe('Automation lease API', function() {
  beforeEach(function() {
    loadDevice.resetHistory()
    hasDeviceAutomationRelease.resetHistory()
    unlockDevice.resetHistory()
    receipt = null
    device = {serial: 'device', channel: 'device-channel', present: true, ready: true, status: 3
      , owner: {email: 'runner@example.test'}, usage: 'automation', automationLeaseId: 'lease-a'}
  })

  it('restricts managed captures and renewals to explicitly configured service accounts',
    function() {
      for (const privilege of ['user', 'admin']) {
        const f = fixture()
        f.req.user.email = 'other@example.test'
        f.req.user.privilege = privilege
        renewAutomationLease(f.req, f.res)
        assert.equal(f.status(), 403)
        const req = f.req as unknown as ApiRequest<AddUserDeviceBody>
        req.body = {serial: 'device', leaseId: 'lease-a'}
        addUserDevice(req, f.res)
        assert.equal(f.status(), 403)
        assert.equal(f.push.send.callCount, 0)
      }
      const unconfigured = fixture()
      delete unconfigured.req.options.automationLeaseAccounts
      renewAutomationLease(unconfigured.req, unconfigured.res)
      assert.equal(unconfigured.status(), 403)
      assert.equal(unconfigured.push.send.callCount, 0)
      assert.equal(loadDevice.callCount, 0)
      assert.equal(hasDeviceAutomationRelease.callCount, 0)
    })

  // `ready` is not reset when adb loses the device, so an offline device can still read as ready
  // until the provider stops its worker
  it('refuses to reserve a device that adb does not report as online', async function() {
    Object.assign(device, {platform: 'Android', owner: null, automationLeaseId: null, usage: null
      , status: 1})
    const f = fixture()
    f.req.options.automationLeaseAccounts = []
    const req = f.req as unknown as ApiRequest<AddUserDeviceBody>
    req.body = {serial: 'device'}
    addUserDevice(req, f.res)
    await flush()
    assert.equal(f.status(), 403)
    assert.equal(f.push.send.callCount, 0)
    assert.equal(unlockDevice.callCount, 1)
  })

  it('keeps ordinary reservations available without a service account', async function() {
    Object.assign(device, {platform: 'Android', owner: null, automationLeaseId: null, usage: null})
    const f = fixture()
    f.req.options.automationLeaseAccounts = []
    const req = f.req as unknown as ApiRequest<AddUserDeviceBody>
    req.body = {serial: 'device'}
    addUserDevice(req, f.res)
    await flush()
    assert.equal(f.push.send.callCount, 1)
    const envelope = wire.Envelope.decode(f.push.send.firstCall.args[0][1])
    const capture = wire.GroupMessage.decode(envelope.message)
    assert.equal(capture.leaseId, null)
    const joined = wireutil.envelope(new wire.JoinGroupMessage(
      'device', capture.owner, 'automation'
    ))
    f.router.emit(wireutil.global, wireutil.global, joined)
    assert.equal(f.status(), 200)
    assert.equal(f.result().success, true)
  })

  it('rejects out-of-range timeouts for service account capture and renewal', function() {
    for (const timeout of [0, automationLeaseMaxTimeoutMs + 1]) {
      const f = fixture({leaseId: 'lease-a', timeout})
      renewAutomationLease(f.req, f.res)
      assert.equal(f.status(), 400)
      const req = f.req as unknown as ApiRequest<AddUserDeviceBody>
      req.body = {serial: 'device', leaseId: 'lease-a', timeout}
      addUserDevice(req, f.res)
      assert.equal(f.status(), 400)
      assert.equal(f.push.send.callCount, 0)
    }
    assert.equal(loadDevice.callCount, 0)
    assert.equal(hasDeviceAutomationRelease.callCount, 0)
  })

  it('waits for provider acknowledgment and returns the confirmed deadline', async function() {
    const f = fixture()
    renewAutomationLease(f.req, f.res)
    await flush()
    assert.equal(f.result(), null)
    assert.equal(f.push.send.callCount, 1)
    const envelope = wire.Envelope.decode(f.push.send.firstCall.args[0][1])
    const message = wire.AutomationLeaseMessage.decode(envelope.message)
    assert.equal(message.action, 'renew')
    assert.equal(message.leaseId, 'lease-a')
    assert.equal(message.timeout, 180000)
    assert.equal(message.owner.email, f.req.user.email)
    f.router.emit(envelope.channel!, envelope.channel!, wireutil.reply('device').okay(null,
      {expiresAt: 123456789}))
    assert.deepEqual(f.result(), {success: true, leaseId: 'lease-a', expiresAt: 123456789})
    assert.equal(f.sub.unsubscribe.callCount, 1)
    assert.equal(f.router.listenerCount(envelope.channel!), 0)
  })

  it('returns conflict when provider replaced the API snapshot lease', async function() {
    const f = fixture()
    releaseAutomationLease(f.req, f.res)
    await flush()
    const envelope = wire.Envelope.decode(f.push.send.firstCall.args[0][1])
    const message = wire.AutomationLeaseMessage.decode(envelope.message)
    assert.equal(message.action, 'release')
    f.router.emit(envelope.channel!, envelope.channel!,
      wireutil.reply('device').fail('Stale automation lease'))
    await flush()
    assert.equal(f.status(), 409)
    assert.equal(f.result().success, false)
  })

  it('rejects an old lease before dispatch and never sends an implicit capture', async function() {
    device.automationLeaseId = 'lease-b'
    const f = fixture()
    renewAutomationLease(f.req, f.res)
    await flush()
    assert.equal(f.status(), 409)
    assert.equal(f.push.send.callCount, 0)
  })

  it('returns conflict without an exact durable receipt for an unowned device', async function() {
    device.owner = null
    device.automationLeaseId = null
    const f = fixture()
    releaseAutomationLease(f.req, f.res)
    await flush()
    assert.equal(f.status(), 409)
    assert.equal(f.push.send.callCount, 0)
  })

  it('returns an exact release receipt without contacting the replacement owner', async function() {
    device.owner = {email: 'new-owner@example.test'}
    device.automationLeaseId = 'lease-b'
    receipt = 'lease-a'
    const f = fixture()
    f.req.options.automationLeaseAccounts = []
    releaseAutomationLease(f.req, f.res)
    await flush()
    assert.deepEqual(f.result(), {success: true, leaseId: 'lease-a'})
    assert.equal(f.push.send.callCount, 0)
    assert.equal(device.automationLeaseId, 'lease-b')
  })

  it('rejects recapturing a completed lease ID under the device lock', async function() {
    Object.assign(device, {platform: 'Android', owner: null, automationLeaseId: null, usage: null})
    receipt = 'lease-a'
    const f = fixture()
    const req = f.req as unknown as ApiRequest<AddUserDeviceBody>
    req.body = {serial: 'device', leaseId: 'lease-a'}
    addUserDevice(req, f.res)
    await flush()
    assert.equal(f.status(), 409)
    assert.equal(f.push.send.callCount, 0)
    assert.equal(unlockDevice.callCount, 1)
  })

  it('rejects a nonowner including an administrator', async function() {
    const f = fixture()
    f.req.user.email = 'admin@example.test'
    f.req.user.privilege = 'admin'
    releaseAutomationLease(f.req, f.res)
    await flush()
    assert.equal(f.status(), 403)
    assert.equal(f.push.send.callCount, 0)
  })

  it('rejects invalid renewal durations before loading a device', function() {
    const f = fixture({leaseId: 'lease-a', timeout: 0})
    renewAutomationLease(f.req, f.res)
    assert.equal(f.status(), 400)
    assert.equal(loadDevice.callCount, 0)
  })

  it('refuses to renew legacy automation without a fence', async function() {
    device.automationLeaseId = null
    const f = fixture()
    renewAutomationLease(f.req, f.res)
    await flush()
    assert.equal(f.status(), 409)
    assert.equal(f.push.send.callCount, 0)
  })

  it('rejects legacy release of a coordinator lease before provider dispatch', async function() {
    const f = fixture()
    deleteUserDeviceBySerial(f.req, f.res)
    await flush()
    assert.equal(f.status(), 409)
    assert.match(f.result().description, /fenced automation release/)
    assert.equal(f.push.send.callCount, 0)
  })

  it('fences conditional owner and administrator release of a managed lease', async function() {
    for (const privilege of ['user', 'admin']) {
      receipt = null
      device.owner.reservationId = 'current-reservation'
      const manual = fixture()
      manual.req.user.privilege = privilege
      if (privilege === 'admin') {
        manual.req.user.email = 'admin@example.test'
      }
      Object.assign(manual.req.swagger.params, {
        reservationId: {value: device.owner.reservationId}
        , deviceChannel: {value: device.channel}
      })
      deleteUserDeviceBySerial(manual.req, manual.res)
      await flush()
      assert.equal(manual.status(), 409)
      assert.match(manual.result().description, /fenced automation release/)
      assert.equal(manual.push.send.callCount, 0)
      assert.equal(device.automationLeaseId, 'lease-a')
      assert.equal(device.owner.reservationId, 'current-reservation')

      const fenced = fixture({leaseId: 'lease-a'})
      releaseAutomationLease(fenced.req, fenced.res)
      await flush()
      assert.equal(fenced.result(), null, 'Release must wait for the provider')
      assert.equal(fenced.push.send.callCount, 1)
      const envelope = wire.Envelope.decode(fenced.push.send.firstCall.args[0][1])
      const message = wire.AutomationLeaseMessage.decode(envelope.message)
      assert.equal(message.serial, 'device')
      assert.equal(message.owner.email, device.owner.email)
      assert.equal(message.leaseId, device.automationLeaseId)
      assert.equal(message.action, 'release')
      fenced.router.emit(envelope.channel!, envelope.channel!, wireutil.reply('device').okay())
      await flush()
      assert.equal(fenced.result(), null, 'Provider ACK alone must not confirm the database write')
      receipt = 'lease-a'
      await delay(60)
      assert.equal(fenced.status(), 200)
      assert.deepEqual(fenced.result(), {success: true, leaseId: 'lease-a'})
      assert.equal(fenced.router.listenerCount(envelope.channel!), 0)
      assert.equal(fenced.sub.unsubscribe.callCount, 1)
    }
  })

  it('confirms a release that the device did not live to answer', async function() {
    receipt = null
    const f = fixture({leaseId: 'lease-a'})
    releaseAutomationLease(f.req, f.res)
    await flush()
    const {channel} = wire.Envelope.decode(f.push.send.firstCall.args[0][1])
    const left = (leaseId: string) => f.router.emit(wireutil.global, wireutil.global
      , wireutil.envelope(new wire.LeaveGroupMessage(
        'device', new wire.OwnerMessage('runner@example.test', 'Runner', 'runner-group')
        , 'automation_release', leaseId)))
    left('lease-b')
    assert.equal(f.router.listenerCount(channel!), 1)
    left('lease-a')
    receipt = 'lease-a'
    await delay(60)
    assert.deepEqual([f.status(), f.result()], [200, {success: true, leaseId: 'lease-a'}])
    assert.equal(f.router.listenerCount(channel!), 0)
    assert.equal(f.router.listenerCount(wireutil.global), 0)
  })

  for (const [what, message] of [
    ['the device goes away', (serial: string) => new wire.DeviceAbsentMessage(serial)]
  , ['a new worker is ready', (serial: string) => new wire.DeviceReadyMessage(serial, 'channel')]
  ] as const) {
    it(`soon answers when ${what} before the release reached it`, async function() {
      const f = fixture({leaseId: 'lease-a'})
      releaseAutomationLease(f.req, f.res)
      await flush()
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
      try {
        // The timer from before the fake clock is cleared as well
        f.router.emit(wireutil.global, wireutil.global
        , wireutil.envelope(message('other')))
        await clock.tickAsync(15000)
        assert.equal(f.result(), null)
        f.router.emit(wireutil.global, wireutil.global
        , wireutil.envelope(message('device')))
        await clock.tickAsync(14999)
        assert.equal(f.result(), null)
        await clock.tickAsync(1)
      }
      finally {
        clock.restore()
      }
      assert.equal(f.status(), 504)
      assert.equal(f.result().description, 'Device went away before it was released')
      assert.equal(f.router.listenerCount(wireutil.global), 0)
    })
  }

  it('keeps legacy release available for an unfenced automation reservation', async function() {
    device.automationLeaseId = null
    const f = fixture()
    deleteUserDeviceBySerial(f.req, f.res)
    await flush()
    assert.equal(f.result(), null)
    assert.equal(f.push.send.callCount, 1)
    const envelope = wire.Envelope.decode(f.push.send.firstCall.args[0][1])
    assert.equal(envelope.type, wire.UngroupMessage.$code)
    f.router.emit(wireutil.global, wireutil.global, wireutil.envelope(new wire.LeaveGroupMessage(
      'device', new wire.OwnerMessage('runner@example.test', 'Runner', 'runner-group'),
      'ungroup_request'
    )))
    assert.equal(f.status(), 200)
    assert.equal(f.result().success, true)
  })

  it('blocks legacy reboot and remote connection changes for coordinator leases', async function() {
    for (const operation of [rebootUserDeviceBySerial, remoteConnectUserDeviceBySerial
      , remoteDisconnectUserDeviceBySerial]) {
      const f = fixture()
      operation(f.req, f.res)
      await flush()
      assert.equal(f.status(), 409)
      assert.equal(f.push.send.callCount, 0)
      assert.equal(f.sub.subscribe.callCount, 0)
    }
  })

  it('asks for a reboot only in the reservation of the owner who wants it', async function() {
    async function requested(owner: object, privilege = 'user') {
      Object.assign(device, {usage: null, automationLeaseId: null, owner})
      const f = fixture()
      f.req.user.privilege = privilege
      rebootUserDeviceBySerial(f.req, f.res)
      await flush()
      assert.equal(f.status(), 200)
      const [channel, data] = f.push.send.firstCall.args[0]
      assert.equal(channel, 'device-channel')
      return wire.RebootMessage.decode(wire.Envelope.decode(data).message).reservationId
    }
    const own = {email: 'runner@example.test', reservationId: 'r'}
    assert.equal(await requested(own), 'r')
    assert.equal(await requested(own, 'admin'), 'r')
    // From a device unit that does not send any
    assert.equal(await requested({email: own.email}), null)
    // An administrator wants it whoever has the device by then
    assert.equal(await requested({email: 'other@example.test', reservationId: 'o'}, 'admin'), null)
  })

  it('allows the owner to read a coordinator device without changing its lease', async function() {
    const f = fixture()
    getUserDeviceBySerial(f.req, f.res)
    await flush()
    assert.equal(f.status(), 200)
    assert.equal(f.result().device.automationLeaseId, 'lease-a')
    assert.equal(f.push.send.callCount, 0)
  })

  it('times out without pretending a provider acknowledged', async function() {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    try {
      const f = fixture()
      releaseAutomationLease(f.req, f.res)
      await flush()
      clock.tick(90000)
      assert.equal(f.status(), 504)
      assert.equal(f.sub.unsubscribe.callCount, 1)
    }
    finally {
      clock.restore()
    }
  })
})
