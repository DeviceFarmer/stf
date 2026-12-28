import events from 'node:events'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {expect} from 'chai'
import sinon from 'sinon'

import {unhandledRejections} from '../helpers/unhandled-rejections.mts'
import wire from '../../lib/wire/index.js'
import lifecycle from '../../lib/util/lifecycle.js'
import {adbReservationCapability} from '../../lib/util/grouputil.js'
import group from '../../lib/units/device/plugins/group.js'
import type {GroupPlugin} from '../../lib/types/device-plugins.js'
import {
  clearRotationBaselineCommand, formatRotationSettings, parseRotationSettings
, parseRotationSettingsOutput, persistRotationBaselineCommand, rotationBaselinePath
} from '../../lib/units/device/plugins/util/rotation-state.js'
import type {RotationState} from '../../lib/units/device/plugins/util/rotation-state.js'

type Handler = (channel: string, message: unknown) => Promise<void>

interface SetupOptions {
  lockRotation?: boolean
  // The settings in use
  rotation?: RotationState | null | Error
  // The copy a session left on the device
  savedRotation?: RotationState | null
  displayRotation?: number
  cleanup?: boolean
}

function setup(screenReset = false, {
  lockRotation = false, rotation = null, savedRotation = null, displayRotation = 0
, cleanup = true
}: SetupOptions = {}) {
  var handlers: Record<number, Handler> = {}
  var router = {
    on: function(type: {$code: number}, handler: Handler) {
      handlers[type.$code] = handler
      return router
    }
  }
  var push = {send: sinon.spy()}
  var sub = {subscribe: sinon.spy(), unsubscribe: sinon.spy()}
  var channels = Object.assign(new events.EventEmitter(), {
    register: sinon.spy()
  , unregister: sinon.spy()
  })
  var service = {
    wake: sinon.spy()
  , acquireWakeLock: sinon.stub().resolves()
  , releaseWakeLock: sinon.stub().resolves()
  , pressKey: sinon.spy()
  , thawRotation: sinon.spy()
  , freezeRotation: sinon.spy()
  , waitForRotation: sinon.stub().resolves()
  , getRotationState: rotation instanceof Error ?
      sinon.stub().rejects(rotation) :
      sinon.stub().resolves({saved: savedRotation, live: rotation})
  , persistRotationBaseline: sinon.stub().resolves()
  , clearRotationBaseline: sinon.stub().resolves()
  , getDisplay: sinon.stub().callsFake(() => Promise.resolve({rotation: displayRotation}))
  }
  const gate = {admit: sinon.stub().returns(true), settle: sinon.spy()}
  var plugin = group.invoke(
    {serial: 'test-device', groupTimeout: 1000, screenReset, lockRotation, cleanup}
  , {channel: 'solo-channel'}
  , {}
  , service
  , router
  , push
  , sub
  , channels
  , gate
  ) as GroupPlugin
  return {plugin, handlers, push, channels, service, gate}
}

function messages(push: ReturnType<typeof setup>['push'], code: number) {
  return push.send.getCalls().map(call => wire.Envelope.decode(call.args[0][1]))
    .filter(envelope => envelope.type === code)
}

async function transaction(
  context: ReturnType<typeof setup>, type: {$code: number}, message: unknown
) {
  const before = messages(context.push, wire.TransactionDoneMessage.$code).length
  await context.handlers[type.$code]!('transaction', message)
  for (let attempt = 0; attempt < 100; attempt++) {
    const replies = messages(context.push, wire.TransactionDoneMessage.$code)
    if (replies.length > before) {
      return wire.TransactionDoneMessage.decode(replies.at(-1)!.message)
    }
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error('Timed out waiting for the ownership transaction')
}

function autoGroup(
  handlers: Record<number, Handler>, identifier: string, usage?: string, timeout?: number
) {
  var owner = new wire.OwnerMessage('a@example.com', 'a', 'group-channel')
  return handlers[wire.AutoGroupMessage.$code]!(
    'channel'
  , new wire.AutoGroupMessage(owner, identifier, usage, timeout)
  )
}

function lastJoin(push: ReturnType<typeof setup>['push']) {
  return wire.JoinGroupMessage.decode(messages(push, wire.JoinGroupMessage.$code).at(-1)!.message)
}

describe('Device group plugin', function() {
  const {send} = process

  beforeEach(function() {
    sinon.stub(lifecycle, 'observe')
  })

  afterEach(function() {
    sinon.restore()
    if (send) {
      process.send = send
    }
    else {
      delete process.send
    }
  })

  // Stops the worker the way a SIGTERM does, with a provider that answers whether it starts again
  function stopWorker(restarts: boolean, asked = () => {}) {
    process.send = (message: {type: string}) => {
      if (message.type === 'stopping') {
        asked()
        setImmediate(() => process.emit('message', {type: 'stopping', restarts}, undefined))
      }
      return true
    }
    return (lifecycle.observe as sinon.SinonStub).lastCall.args[0]() as Promise<unknown>
  }

  it('should pass the autojoin identifier to join listeners', function() {
    var context = setup()
    var joins: Array<string | undefined> = []
    context.plugin.on('join', function(joined, identifier) {
      joins.push(identifier)
    })

    return autoGroup(context.handlers, 'fingerprint').then(function() {
      expect(joins).to.eql(['fingerprint'])
    })
  })

  it('can cancel the fenced ADB reservation while the worker is preparing to join', async() => {
    const context = setup()
    let started!: () => void
      , finish!: () => void
    const preparing = new Promise<void>(resolve => {
      started = resolve
    })
    context.plugin.beforeJoin(() => new Promise<void>(resolve => {
      finish = resolve
      started()
    }))
    const reservationId = 'adb-reservation'
    const owner = new wire.OwnerMessage('a@example.com', 'a', 'group-channel', reservationId)
    const requiresFencing = new wire.DeviceRequirement(adbReservationCapability.name
    , adbReservationCapability.version, wire.RequirementType.EXACT)
    const joining = context.handlers[wire.GroupMessage.$code]!('solo-channel',
      new wire.GroupMessage(owner, null, [requiresFencing], 'adb'))
    await preparing
    const cancelling = context.handlers[wire.UngroupMessage.$code]!('solo-channel',
      new wire.UngroupMessage([], reservationId))
    finish()
    await Promise.all([joining, cancelling])
    expect(lastJoin(context.push).owner.reservationId).to.equal(reservationId)
    const leave = messages(context.push, wire.LeaveGroupMessage.$code)
    expect(leave).to.have.length(1)
    const left = wire.LeaveGroupMessage.decode(leave[0]!.message)
    expect(left.owner.reservationId).to.equal(reservationId)
  })

  it('rejects an unsupported fencing version before preparing the device', async() => {
    const context = setup()
    const prepare = sinon.stub().resolves()
    context.plugin.beforeJoin(prepare)
    const owner = new wire.OwnerMessage('a@example.com', 'a', 'group-channel', 'adb-reservation')
    const requirement = new wire.DeviceRequirement(adbReservationCapability.name
    , 'unsupported-version', wire.RequirementType.EXACT)
    const reply = await transaction(context, wire.GroupMessage,
      new wire.GroupMessage(owner, null, [requirement], 'adb'))
    expect(reply.success).to.equal(false)
    expect(reply.data).to.equal(`Requirement mismatch for "${adbReservationCapability.name}"`)
    expect(prepare.called).to.equal(false)
    expect(messages(context.push, wire.JoinGroupMessage.$code)).to.have.length(0)
  })

  it('reports a failed autojoin when device preparation rejects', async function() {
    const context = setup()
    const autojoins: Array<[string, boolean]> = []
    context.plugin.on('autojoin', (identifier, joined) => autojoins.push([identifier, joined]))
    context.plugin.beforeJoin(async() => {
      throw new Error('Unable to confirm the hinge state')
    })

    await autoGroup(context.handlers, 'fingerprint', 'manual')

    expect(autojoins).to.eql([['fingerprint', false]])
    expect(messages(context.push, wire.JoinGroupMessage.$code)).to.have.length(0)
  })

  it('should not send the autojoin identifier as the usage', function() {
    var context = setup()

    return autoGroup(context.handlers, 'fingerprint').then(function() {
      var envelope = wire.Envelope.decode(context.push.send.firstCall.args[0][1])
      var message = wire.JoinGroupMessage.decode(envelope.message)
      expect(message.usage).to.not.equal('fingerprint')
    })
  })

  // A reservation kept across a reboot is replayed with AutoGroupMessage, and has to come back
  // as the same kind of reservation, not as a plain one on the provider default timeout
  it('should restore the usage and timeout an autojoin carries', async function() {
    var context = setup()
    var autojoins: Array<[string, boolean]> = []
    context.plugin.on('autojoin', (identifier, joined) => autojoins.push([identifier, joined]))

    await autoGroup(context.handlers, '', 'automation', 180000)

    var joined = lastJoin(context.push)
    expect(joined.usage).to.equal('automation')
    expect(joined.timeout).to.equal(180000)
    expect(joined.leaseId).to.equal(null)
    expect(context.channels.register.firstCall.args[1].timeout).to.equal(180000)
    expect(autojoins).to.eql([['', true]])
  })

  it('should fall back to the provider timeout for an autojoin without one', async function() {
    var context = setup()

    await autoGroup(context.handlers, 'fingerprint')

    var joined = lastJoin(context.push)
    expect(joined.usage).to.equal(null)
    expect(joined.timeout).to.equal(null)
    expect(context.channels.register.firstCall.args[1].timeout).to.equal(1000)
  })

  it('should report the requested timeout, not the resolved one, on join', async function() {
    var context = setup()
    var owner = new wire.OwnerMessage('a@example.com', 'a', 'group-channel')

    await transaction(context, wire.GroupMessage
    , new wire.GroupMessage(owner, 120000, [], 'automation'))
    expect(lastJoin(context.push)).to.include({usage: 'automation', timeout: 120000})
    await context.plugin.leave('test')

    await transaction(context, wire.GroupMessage, new wire.GroupMessage(owner, null, []))
    expect(lastJoin(context.push).timeout).to.equal(null)
  })

  it('assigns a fresh reservation id without changing the caller owner', async function() {
    const {plugin} = setup()
    const owner = new wire.OwnerMessage('a@example.com', 'a', 'group-channel')
    const first = await plugin.join(owner)
    expect(first.reservationId).to.be.a('string').with.length(36)
    expect(owner.reservationId).to.equal(null)
    expect((await plugin.join(owner)).reservationId).to.equal(first.reservationId)
    await plugin.leave('test')
    const second = await plugin.join(owner)
    expect(second.reservationId).to.not.equal(first.reservationId)
  })

  it('prepares fresh manual and automation reservations', async function() {
    const {plugin, push, channels} = setup()
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    let started!: () => void
      , finish!: () => void
    const entered = new Promise<void>(resolve => {
      started = resolve
    })
    const prepare = sinon.stub<[AbortSignal, boolean], Promise<void>>().resolves()
    prepare.onFirstCall().callsFake(() => new Promise<void>(resolve => {
      finish = resolve
      started()
    }))
    plugin.beforeJoin(prepare)
    const acquiring = plugin.join(owner)
    await entered
    expect(await plugin.join(owner).then(() => true, () => false)).to.equal(false)
    expect(await plugin.get().then(() => true, () => false)).to.equal(false)
    expect(channels.register.callCount).to.equal(0)
    expect(messages(push, wire.JoinGroupMessage.$code)).to.have.length(0)
    finish()
    const acquired = await acquiring
    expect(messages(push, wire.JoinGroupMessage.$code)).to.have.length(1)
    expect(await plugin.join(owner)).to.equal(acquired)
    expect(prepare.callCount).to.equal(1)
    expect(prepare.firstCall.args[1]).to.equal(true)
    await plugin.leave('test')

    await plugin.join(owner, 10000, 'automation', 'job', 'lease')
    expect(prepare.callCount).to.equal(2)
    expect(prepare.secondCall.args[1]).to.equal(false)
    await plugin.leave('test')

    await plugin.join(owner)
    expect(prepare.callCount).to.equal(3)
  })

  it('does not publish ownership on failed preparation and allows a retry', async function() {
    const {plugin, push} = setup()
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    let ready = false
    plugin.beforeJoin(async() => {
      if (!ready) {
        throw new Error('Sensor state not confirmed')
      }
    })
    expect(await plugin.join(owner).then(() => true, () => false)).to.equal(false)
    expect(messages(push, wire.JoinGroupMessage.$code)).to.have.length(0)
    ready = true
    await plugin.join(owner, 10000, 'manual')
    expect(messages(push, wire.JoinGroupMessage.$code)).to.have.length(1)
  })

  it('aborts manual preparation on worker shutdown before announcing ownership', async function() {
    const {plugin, push} = setup()
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    let started!: () => void
    const entered = new Promise<void>(resolve => {
      started = resolve
    })
    plugin.beforeJoin(signal => new Promise<void>(resolve => {
      // A command that settles concurrently with shutdown must still not acquire the device.
      signal.addEventListener('abort', () => resolve(), {once: true})
      started()
    }))
    const joined = plugin.join(owner).then(() => true, () => false)
    await entered
    const stop = (lifecycle.observe as sinon.SinonStub).lastCall.args[0] as () => Promise<unknown>
    await stop()
    expect(await joined).to.equal(false)
    expect(messages(push, wire.JoinGroupMessage.$code)).to.have.length(0)
    expect(messages(push, wire.LeaveGroupMessage.$code)).to.have.length(0)
  })

  it('takes and releases the device when the service cannot hold the wake lock', async function() {
    const {plugin, push, service} = setup()
    // Not a stub: sinon handles the rejection of a promise its stub returns
    const calls: string[] = []
    Object.assign(service, {
      acquireWakeLock: async() => {
        calls.push('acquire')
        throw new Error('connection closed')
      }
    , releaseWakeLock: async() => {
        calls.push('release')
        throw new Error('connection closed')
      }
    })
    const unhandled = await unhandledRejections(async() => {
      await plugin.join(new wire.OwnerMessage('operator@example.test', 'Operator', 'local'))
      await plugin.leave('ungroup_request')
    })
    expect(unhandled).to.have.length(0)
    expect(calls).to.deep.equal(['acquire', 'release'])
    expect(messages(push, wire.LeaveGroupMessage.$code)).to.have.length(1)
  })

  it('runs preparation and cleanup handlers one after the other', async function() {
    const {plugin} = setup()
    const events: string[] = []
    const step = (name: string) => async() => {
      events.push(`${name} begins`)
      await new Promise(resolve => setTimeout(resolve, 2))
      events.push(`${name} ends`)
    }
    plugin.beforeJoin(step('join 1'))
    plugin.beforeJoin(step('join 2'))
    plugin.beforeLeave(step('leave 1'))
    plugin.beforeLeave(step('leave 2'))
    plugin.on('join', () => events.push('joined'))
    plugin.on('leaving', () => events.push('leaving'))
    plugin.on('leave', () => events.push('left'))
    const joining = plugin.join(new wire.OwnerMessage('operator@example.test', 'Operator', 'local'))
    // Waits for the join under way
    const leaving = plugin.leave('ungroup_request')
    expect(plugin.leave('ungroup_request')).to.equal(leaving)
    await joining
    await leaving
    expect(events).to.deep.equal([
      'join 1 begins', 'join 1 ends', 'join 2 begins', 'join 2 ends', 'joined'
    , 'leaving', 'leave 1 begins', 'leave 1 ends', 'leave 2 begins', 'leave 2 ends', 'left'
    ])
  })

  it('starts no further cleanup handler once the worker is stopping', async function() {
    const {plugin, push} = setup()
    await plugin.join(new wire.OwnerMessage('operator@example.test', 'Operator', 'local'))
    const second = sinon.stub().resolves()
    let entered!: () => void
    const started = new Promise<void>(resolve => {
      entered = resolve
    })
    plugin.beforeLeave((_owner, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {once: true})
      entered()
    }))
    plugin.beforeLeave(second)
    const leaving = plugin.leave('ungroup_request')
    await started
    const stop = (lifecycle.observe as sinon.SinonStub).lastCall.args[0] as () => Promise<unknown>
    await stop()
    await leaving
    await new Promise(resolve => setTimeout(resolve, 5))
    sinon.assert.notCalled(second)
    expect(messages(push, wire.LeaveGroupMessage.$code)).to.have.length(1)
  })

  it('lets the provider finish a release that takes the worker with it', async function() {
    const {plugin, push} = setup()
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    const leave = (data: Buffer) =>
      wire.LeaveGroupMessage.decode(wire.Envelope.decode(data).message)
    const send = process.send
    const farewells: (string | null)[] = []
    process.send = (message: {type: string, message: string | null}) => {
      expect(message.type).to.equal('set farewell')
      farewells.push(message.message)
      return true
    }
    try {
      let done!: () => void
      plugin.beforeLeave(() => new Promise(resolve => {
        done = resolve
      }))
      const {reservationId} = await plugin.join(owner)
      const leaving = plugin.leave('ungroup_request')
      await new Promise(resolve => setImmediate(resolve))
      expect(farewells).to.have.length(1)
      const farewell = leave(Buffer.from(farewells[0]!, 'base64'))
      expect(farewell.owner.reservationId).to.equal(reservationId)
      done()
      await leaving
      expect(farewells.slice(1)).to.eql([null])
      const own = messages(push, wire.LeaveGroupMessage.$code)
        .map(({message}) => wire.LeaveGroupMessage.decode(message))
      expect(own).to.eql([farewell])
      expect(farewell.reason).to.equal('ungroup_request')
    }
    finally {
      if (send) {
        process.send = send
      }
      else {
        delete process.send
      }
    }
  })

  it('replies why the device could not be taken or released', async function() {
    const context = setup()
    const {plugin} = context
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    const other = new wire.OwnerMessage('other@example.test', 'Other', 'other')
    const mismatch = [new wire.DeviceRequirement('serial', 'x', wire.RequirementType.EXACT)]
    const ask = async(type: {$code: number}, message: unknown) => {
      const reply = await transaction(context, type, message)
      return reply.success ? 'okay' : reply.data
    }
    const group = (who: unknown, requirements: unknown[] = []) =>
      ask(wire.GroupMessage, {owner: who, timeout: null, usage: null, requirements})
    const ungroup = (requirements: unknown[] = []) => ask(wire.UngroupMessage, {requirements})

    expect(await ungroup()).to.equal('Not a member of any group')
    expect(await group(owner, mismatch)).to.equal('Requirement mismatch for "serial"')
    let ready = false
    plugin.beforeJoin(async() => {
      if (!ready) {
        throw new Error('not yet')
      }
    })
    expect(await group(owner)).to.equal('Device preparation failed')
    ready = true
    expect(await group(owner)).to.equal('okay')
    expect(await group(other)).to.equal('Already a member of another group')
    expect(await ungroup(mismatch)).to.equal('Requirement mismatch for "serial"')
    const send = sinon.stub(plugin, 'leave').rejects(new Error('boom'))
    expect(await ungroup()).to.equal('Device cleanup failed')
    send.restore()
    expect(await ungroup()).to.equal('okay')
  })

  it('fences manual commands and competing reservations until awaited cleanup completes',
    async function() {
      const {plugin, push} = setup()
      const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
      const {reservationId} = await plugin.join(owner)
      expect(plugin.isManualOwner(owner.email, reservationId!)).to.equal(true)
      let beginCleanup!: () => void
        , finishCleanup!: () => void
      const entered = new Promise<void>(resolve => {
        beginCleanup = resolve
      })
      plugin.beforeLeave(() => new Promise<void>(resolve => {
        finishCleanup = resolve
        beginCleanup()
      }))
      const leaving = plugin.leave('ungroup_request', reservationId)
      expect(plugin.isManualOwner(owner.email, reservationId!)).to.equal(false)
      const accepted = await plugin.join(owner).then(() => true, () => false)
      expect(accepted).to.equal(false)
      expect(messages(push, wire.LeaveGroupMessage.$code)).to.have.length(0)
      await entered
      finishCleanup()
      await leaving
      expect(messages(push, wire.LeaveGroupMessage.$code)).to.have.length(1)
    })

  it('releases the reservation even when cleanup throws or rejects', async function() {
    const context = setup()
    const {plugin, push, channels} = context
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    const {reservationId} = await plugin.join(owner)
    const throws = sinon.stub().throws(new Error('Synchronous cleanup failure'))
    const rejects = sinon.stub().rejects(new Error('ADB cleanup failure'))
    const cleanup = sinon.stub().resolves()
    plugin.beforeLeave(throws)
    plugin.beforeLeave(rejects)
    plugin.beforeLeave(cleanup)

    const reply = await transaction(context, wire.UngroupMessage,
      new wire.UngroupMessage([], reservationId))
    expect(reply.success).to.equal(true)
    expect(throws.calledOnce).to.equal(true)
    expect(rejects.calledOnce).to.equal(true)
    expect(cleanup.calledOnce).to.equal(true)
    expect(channels.unregister.calledOnceWithExactly(owner.group)).to.equal(true)
    const left = messages(push, wire.LeaveGroupMessage.$code)
    expect(left).to.have.length(1)
    const release = wire.LeaveGroupMessage.decode(left[0]!.message)
    expect(release.owner.reservationId).to.equal(reservationId)
    expect(await plugin.get().then(() => true, () => false)).to.equal(false)
  })

  it('releases an absent device once without attempting cleanup', async function() {
    const {plugin, push} = setup()
    const owner = new wire.OwnerMessage('ci@example.test', 'CI', 'ci-channel')
    const {reservationId} = await plugin.join(owner, null, 'automation', 'job', 'lease-a')
    const cleanup = sinon.stub().rejects(new Error('ADB is offline'))
    plugin.beforeLeave(cleanup)

    const stop = (lifecycle.observe as sinon.SinonStub).lastCall.args[0] as () => Promise<unknown>
    await Promise.all([stop(), stop()])

    expect(cleanup.called).to.equal(false)
    const left = messages(push, wire.LeaveGroupMessage.$code)
    expect(left).to.have.length(1)
    const release = wire.LeaveGroupMessage.decode(left[0]!.message)
    expect(release.owner.reservationId).to.equal(reservationId)
    expect(release.reason).to.equal('device_absent')
    expect(release.leaseId).to.equal(null)
    expect(await plugin.get().then(() => true, () => false)).to.equal(false)
  })

  it('has the provider report the device before its owner leaves', async function() {
    const {plugin, push} = setup()
    await plugin.join(new wire.OwnerMessage('operator@example.test', 'Operator', 'local'))
    const left = () => messages(push, wire.LeaveGroupMessage.$code).length
    let before = -1
    await stopWorker(true, () => {
      setImmediate(() => {
        before = left()
      })
    })
    expect([before, left()]).to.eql([0, 1])
  })

  it('stops without a provider that answers', async function() {
    const {plugin, push} = setup()
    await plugin.join(new wire.OwnerMessage('operator@example.test', 'Operator', 'local'))
    process.send = ((_message: unknown, _handle: unknown, _options: unknown
    , callback: (error: Error) => void) => {
      callback(new Error('Channel closed'))
      return false
    }) as NonNullable<typeof process.send>
    await (lifecycle.observe as sinon.SinonStub).lastCall.args[0]()
    expect(messages(push, wire.LeaveGroupMessage.$code)).to.have.length(1)
  })

  it('still releases an absent device when a concurrent leave targets a stale reservation',
    async function() {
      const {plugin, push} = setup()
      const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
      const old = await plugin.join(owner)
      await plugin.leave('test')
      const current = await plugin.join(owner)

      const staleLeave = plugin.leave('ungroup_request', old.reservationId)
        .then(() => true, () => false)
      const stop = (lifecycle.observe as sinon.SinonStub).lastCall.args[0] as () => Promise<unknown>
      await stop()

      expect(await staleLeave).to.equal(false)
      const left = messages(push, wire.LeaveGroupMessage.$code)
      expect(left).to.have.length(2)
      const release = wire.LeaveGroupMessage.decode(left[1]!.message)
      expect(release.owner.reservationId).to.equal(current.reservationId)
      expect(release.reason).to.equal('device_absent')
    })

  it('stops waiting for in-progress cleanup if the device disappears', async function() {
    const {plugin, push} = setup()
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    const {reservationId} = await plugin.join(owner)
    let beginCleanup!: (signal: AbortSignal) => void
      , rejectCleanup!: (error: Error) => void
    const entered = new Promise<AbortSignal>(resolve => {
      beginCleanup = resolve
    })
    plugin.beforeLeave((_owner, signal) => new Promise<void>((_resolve, reject) => {
      rejectCleanup = reject
      beginCleanup(signal)
    }))
    const nextCleanup = sinon.stub().resolves()
    plugin.beforeLeave(nextCleanup)

    const leaving = plugin.leave('ungroup_request', reservationId)
    const signal = await entered
    expect(signal.aborted).to.equal(false)
    expect(messages(push, wire.LeaveGroupMessage.$code)).to.have.length(0)

    const stop = (lifecycle.observe as sinon.SinonStub).lastCall.args[0] as () => Promise<unknown>
    await Promise.all([stop(), leaving])
    rejectCleanup(new Error('ADB disconnected'))
    expect(signal.aborted).to.equal(true)
    expect(await plugin.join(owner).then(() => true, () => false)).to.equal(false)
    expect(nextCleanup.called).to.equal(false)
    const left = messages(push, wire.LeaveGroupMessage.$code)
    expect(left).to.have.length(1)
    const release = wire.LeaveGroupMessage.decode(left[0]!.message)
    expect(release.owner.reservationId).to.equal(reservationId)
    expect(release.reason).to.equal('ungroup_request')
  })

  for (const [usage, managed, thaw] of [
    ['manual', true, false]
  , [null, true, false]
  , ['adb', true, false]
  , ['manual', false, true]
  , ['automation', true, true]
  ] as const) {
    it(`returns to Home with the expected rotation cleanup for ${usage ?? 'default'} ` +
      `(managed: ${managed})`, async function() {
      const context = setup(true)
      const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
      if (managed) {
        context.plugin.manageManualRotation(async() => {})
      }
      const cleanup = sinon.stub().resolves()
      context.plugin.beforeLeave(cleanup)

      const joined = await transaction(context, wire.GroupMessage,
        new wire.GroupMessage(owner, 10000, [], usage))
      expect(joined.success).to.equal(true)
      const {reservationId} = lastJoin(context.push).owner
      const released = await transaction(context, wire.UngroupMessage,
        new wire.UngroupMessage([], reservationId))

      expect(released.success).to.equal(true)
      expect(cleanup.callCount).to.equal(1)
      expect(context.service.pressKey.calledOnceWithExactly('home')).to.equal(true)
      expect(cleanup.calledBefore(context.service.pressKey)).to.equal(true)
      expect(context.service.thawRotation.callCount).to.equal(thaw ? 1 : 0)
      expect(context.service.releaseWakeLock.callCount).to.equal(1)
    })
  }

  describe('device rotation settings', function() {
    const owner = () => new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    const autoOff = {auto: false, rotation: 90} as const
    const autoOn = {auto: true, rotation: 180} as const

    async function session(context: ReturnType<typeof setup>, between?: () => void) {
      await context.plugin.join(owner())
      between?.()
      await context.plugin.leave('ungroup_request')
    }

    it('keeps auto-rotate off at the saved rotation after a screen reset', async function() {
      const context = setup(true, {rotation: autoOff})
      await session(context)
      expect(context.service.thawRotation.callCount).to.equal(0)
      expect(context.service.freezeRotation.args).to.eql([[90]])
    })

    it('turns auto-rotate back on, keeping the saved locked rotation', async function() {
      const context = setup(true, {rotation: autoOn})
      await session(context)
      expect(context.service.thawRotation.args).to.eql([[180]])
      expect(context.service.freezeRotation.callCount).to.equal(0)
    })

    it('locks the current rotation on join and restores it without a screen reset',
      async function() {
        const context = setup(false, {lockRotation: true, rotation: autoOn, displayRotation: 270})
        await session(context, () => {
          expect(context.service.freezeRotation.args).to.eql([[270]])
          expect(context.service.thawRotation.callCount).to.equal(0)
        })
        expect(context.service.freezeRotation.callCount).to.equal(1)
        expect(context.service.thawRotation.callCount).to.equal(1)
        expect(context.service.pressKey.callCount).to.equal(0)
      })

    it('puts auto-rotate back off after a locked session', async function() {
      const context = setup(false, {lockRotation: true, rotation: autoOff, displayRotation: 0})
      await session(context)
      expect(context.service.freezeRotation.args).to.eql([[0], [90]])
      expect(context.service.thawRotation.callCount).to.equal(0)
    })

    it('neither reads nor changes the rotation without a screen reset or lock', async function() {
      const context = setup(false, {rotation: autoOff})
      await session(context)
      expect(context.service.getRotationState.callCount).to.equal(0)
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.callCount).to.equal(0)
    })

    it('joins and falls back to auto-rotate if the settings cannot be read', async function() {
      const context = setup(true, {lockRotation: true, rotation: new Error('adb went away')})
      await session(context)
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.callCount).to.equal(1)
    })

    it('does not lock the rotation if it could not save the settings', async function() {
      const context = setup(false, {lockRotation: true, rotation: null})
      await session(context)
      expect(context.service.getDisplay.callCount).to.equal(0)
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.args).to.eql([[]])
    })

    it('does not join if the worker stops while reading the settings', async function() {
      const context = setup(true, {rotation: autoOff})
      const stop = (lifecycle.observe as sinon.SinonStub).lastCall.args[0] as
        () => Promise<unknown>
      context.service.getRotationState.callsFake(() => {
        // The leave it starts waits for this join
        stop().catch(() => null)
        return Promise.resolve({saved: null, live: autoOff})
      })
      const joined = await context.plugin.join(owner()).then(() => true, () => false)
      expect(joined).to.equal(false)
      expect(messages(context.push, wire.JoinGroupMessage.$code)).to.have.length(0)
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.callCount).to.equal(0)
    })

    it('does not lock the rotation once the worker is stopping', async function() {
      const context = setup(false, {lockRotation: true, rotation: autoOff})
      const stop = (lifecycle.observe as sinon.SinonStub).lastCall.args[0] as
        () => Promise<unknown>
      context.service.getDisplay.callsFake(() => new Promise(() => {
        stop().catch(() => null)
      }))
      const joined = await context.plugin.join(owner()).then(() => true, () => false)
      expect(joined).to.equal(false)
      expect(context.service.freezeRotation.callCount).to.equal(0)
    })

    it('puts the rotation back if the join fails after locking it', async function() {
      const context = setup(false, {lockRotation: true, rotation: autoOff, displayRotation: 180})
      const joined = await context.plugin.join(owner(), 0, 'automation', 'id', 'lease-1')
        .then(() => true, () => false)
      expect(joined).to.equal(false)
      expect(messages(context.push, wire.JoinGroupMessage.$code)).to.have.length(0)
      expect(context.service.freezeRotation.args).to.eql([[180], [90]])
      await session(context)
      expect(context.service.freezeRotation.args).to.eql([[180], [90], [180], [90]])
    })

    it('unlocks a locked session restored after a reboot without a screen reset',
      async function() {
        const context = setup(false, {lockRotation: true, rotation: autoOff})
        await autoGroup(context.handlers, '')
        await context.plugin.leave('ungroup_request')
        expect(context.service.freezeRotation.callCount).to.equal(0)
        expect(context.service.thawRotation.args).to.eql([[]])
      })

    it('restores the copy saved on the device for a session restored after a reboot',
      async function() {
        const context = setup(false, {savedRotation: autoOff, rotation: autoOn, lockRotation: true})
        await autoGroup(context.handlers, '')
        expect(context.service.persistRotationBaseline.callCount).to.equal(0)
        expect(context.service.freezeRotation.callCount).to.equal(0)
        await context.plugin.leave('ungroup_request')
        expect(context.service.freezeRotation.args).to.eql([[90]])
        expect(context.service.thawRotation.callCount).to.equal(0)
        expect(context.service.clearRotationBaseline.args.map(args => args[0])).to.eql([autoOff])
      })

    it('removes the saved copy when the join fails after the lock failed', async function() {
      const context = setup(false, {lockRotation: true, rotation: autoOff})
      context.service.getDisplay.callsFake(() => Promise.reject(new Error('no display')))
      const joined = await context.plugin.join(owner(), 0, 'automation', 'id', 'lease-1')
        .then(() => true, () => false)
      expect(joined).to.equal(false)
      expect(context.service.persistRotationBaseline.callCount).to.equal(1)
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.callCount).to.equal(0)
      expect(context.service.clearRotationBaseline.args.map(args => args[0])).to.eql([autoOff])
    })

    it('leaves the rotation of a managed foldable to its own handling', async function() {
      const context = setup(true, {lockRotation: true, rotation: autoOff})
      context.plugin.manageManualRotation(async() => {})
      await session(context)
      expect(context.service.getRotationState.callCount).to.equal(0)
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.callCount).to.equal(0)
    })

    it('restores the saved settings even if the lock failed, without a screen reset',
      async function() {
        const context = setup(false, {lockRotation: true, rotation: autoOff})
        context.service.getDisplay.callsFake(() => Promise.reject(new Error('no display')))
        await session(context)
        expect(context.service.freezeRotation.args).to.eql([[90]])
        expect(context.service.thawRotation.callCount).to.equal(0)
      })

    it('does not thaw a foldable after automation without a screen reset', async function() {
      const context = setup(false, {lockRotation: true, rotation: autoOff})
      context.plugin.manageManualRotation(async() => {})
      await context.plugin.join(owner(), 1000, 'automation', 'id', 'lease-1')
      await context.plugin.leave('automatic_timeout')
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.callCount).to.equal(0)
    })

    it('keeps the lock of a joined session when a join listener throws', async function() {
      const context = setup(false, {lockRotation: true, rotation: autoOff, displayRotation: 180})
      context.plugin.once('join', () => {
        throw new Error('listener failed')
      })
      await context.plugin.join(owner()).catch(() => null)
      expect(context.service.freezeRotation.args).to.eql([[180]])
      await context.plugin.leave('ungroup_request')
      expect(context.service.freezeRotation.args).to.eql([[180], [90]])
    })

    it('falls back to a thaw for a session restored after a reboot', async function() {
      // Only the live settings, no copy saved on the device
      const context = setup(true, {lockRotation: true, rotation: autoOff})
      await autoGroup(context.handlers, '')
      await context.plugin.leave('ungroup_request')
      expect(context.service.freezeRotation.callCount).to.equal(0)
      expect(context.service.thawRotation.callCount).to.equal(1)
    })

    it('saves the settings for an autojoin by an ADB key', async function() {
      const context = setup(true, {rotation: autoOff})
      await autoGroup(context.handlers, 'fingerprint')
      await context.plugin.leave('ungroup_request')
      expect(context.service.freezeRotation.args).to.eql([[90]])
      expect(context.service.thawRotation.callCount).to.equal(0)
    })

    it('saves the settings on the device before locking and removes them after the restore',
      async function() {
        const context = setup(false, {lockRotation: true, rotation: autoOn, displayRotation: 270})
        await context.plugin.join(owner())
        const {persistRotationBaseline, freezeRotation, clearRotationBaseline} = context.service
        expect(persistRotationBaseline.args.map(args => args[0])).to.eql([autoOn])
        expect(persistRotationBaseline.calledBefore(freezeRotation)).to.equal(true)
        expect(clearRotationBaseline.callCount).to.equal(0)
        await context.plugin.leave('ungroup_request')
        expect(clearRotationBaseline.args.map(args => args[0])).to.eql([autoOn])
        expect(clearRotationBaseline.calledAfter(context.service.thawRotation)).to.equal(true)
      })

    it('still locks the rotation if it could not save the settings on the device',
      async function() {
        const context = setup(false, {lockRotation: true, rotation: autoOff, displayRotation: 0})
        context.service.persistRotationBaseline.rejects(new Error('read-only'))
        await session(context)
        expect(context.service.freezeRotation.args).to.eql([[0], [90]])
      })

    it('saves the settings on the device without --lock-rotation too', async function() {
      const context = setup(true, {rotation: autoOff})
      await context.plugin.join(owner())
      expect(context.service.persistRotationBaseline.args.map(args => args[0])).to.eql([autoOff])
      expect(context.service.freezeRotation.callCount).to.equal(0)
      await context.plugin.leave('ungroup_request')
      expect(context.service.clearRotationBaseline.args.map(args => args[0])).to.eql([autoOff])
    })

    it('puts the settings back before the session that follows one that was cut off',
      async function() {
        const context = setup(true, {savedRotation: autoOff, rotation: autoOn})
        let settled!: () => void
        context.service.waitForRotation.onSecondCall().returns(new Promise<void>(resolve => {
          settled = resolve
        }))
        let owned = false
        const joined = context.plugin.join(owner()).then(() => {
          owned = true
        })
        await new Promise(resolve => setImmediate(resolve))
        expect(context.service.freezeRotation.args).to.eql([[90]])
        expect(owned).to.equal(false)
        settled()
        await joined
        // The session relies on the copy too
        expect(context.service.clearRotationBaseline.callCount).to.equal(0)
        await context.plugin.leave('ungroup_request')
        expect(context.service.freezeRotation.args).to.eql([[90], [90]])
        expect(context.service.thawRotation.callCount).to.equal(0)
        expect(context.service.clearRotationBaseline.args.map(args => args[0])).to.eql([autoOff])
      })

    it('locks the original rotation after a session that was cut off', async function() {
      const context = setup(false, {
        lockRotation: true, savedRotation: autoOn, rotation: autoOff, displayRotation: 90
      })
      // Sent once the agent is back
      context.service.waitForRotation.onSecondCall().rejects(new Error('no agent'))
      await context.plugin.join(owner())
      expect(context.service.freezeRotation.args).to.eql([[180]])
      expect(context.service.thawRotation.callCount).to.equal(0)
      await context.plugin.leave('ungroup_request')
      expect(context.service.thawRotation.args).to.eql([[180]])
    })

    it('joins, and tries again at the end, if the settings cannot be put back first',
      async function() {
        const context = setup(true, {savedRotation: autoOff, rotation: autoOn})
        context.service.waitForRotation.onSecondCall().rejects(new Error('no agent'))
        await session(context)
        expect(context.service.freezeRotation.args).to.eql([[90], [90]])
      })

    it('reads the settings of the next session only after the saved copy is removed',
      async function() {
        const context = setup(false, {lockRotation: true, rotation: autoOff})
        let clear!: () => void
        context.service.clearRotationBaseline.callsFake(() =>
          new Promise<void>(resolve => {
            clear = resolve
          }))
        await session(context)
        const joined = context.plugin.join(owner())
        await new Promise(resolve => setImmediate(resolve))
        expect(context.service.getRotationState.callCount).to.equal(1)
        clear()
        await joined
        expect(context.service.getRotationState.callCount).to.equal(2)
      })

    it('starts the next session only after the rotation is unlocked again', async function() {
      const context = setup(true, {rotation: autoOn})
      await session(context)
      let unlocked!: () => void
      context.service.waitForRotation.returns(new Promise<void>(resolve => {
        unlocked = resolve
      }))
      const prepare = sinon.stub().resolves()
      context.plugin.beforeJoin(prepare)
      const joined = context.plugin.join(owner())
      await new Promise(resolve => setImmediate(resolve))
      expect(prepare.callCount).to.equal(0)
      expect(context.service.getRotationState.callCount).to.equal(1)
      unlocked()
      await joined
      expect(context.service.getRotationState.callCount).to.equal(2)
    })

    it('stops the worker only after the rotation is unlocked again', async function() {
      const context = setup(true, {rotation: autoOn})
      await context.plugin.join(owner())
      let unlocked!: () => void
      context.service.waitForRotation.returns(new Promise<void>(resolve => {
        unlocked = resolve
      }))
      let stopped = false
      const stopping = (lifecycle.observe as sinon.SinonStub).lastCall.args[0]().then(() => {
        stopped = true
      })
      await new Promise(resolve => setImmediate(resolve))
      expect(context.service.thawRotation.args).to.eql([[180]])
      expect(stopped).to.equal(false)
      unlocked()
      await stopping
    })

    for (const [name, restarts, options, resets] of [
      ['leaves the rotation to the next worker', true, {}, false]
    , ['also after the session was given back', true, {savedRotation: autoOff}, false]
    , ['puts it back if there is no next worker', false, {}, true]
    , ['puts it back without a cleanup in the next worker', true, {cleanup: false}, true]
    ] as const) {
      it(`${name} when the worker stops`, async function() {
        const context = setup(true, {rotation: autoOff, ...options})
        await autoGroup(context.handlers, 'savedRotation' in options ? '' : 'fingerprint')
        await stopWorker(restarts)
        expect(messages(context.push, wire.LeaveGroupMessage.$code)).to.have.length(1)
        expect(context.service.freezeRotation.args).to.eql(resets ? [[90]] : [])
        expect(context.service.clearRotationBaseline.callCount).to.equal(resets ? 1 : 0)
      })
    }

    it('puts the rotation back when the worker stops and could not save it', async function() {
      const context = setup(true, {rotation: autoOff})
      context.service.persistRotationBaseline.rejects(new Error('read-only'))
      await context.plugin.join(owner())
      await stopWorker(true)
      expect(context.service.freezeRotation.args).to.eql([[90]])
    })

    it('puts the rotation back when the worker stops during a release', async function() {
      const context = setup(true, {rotation: autoOff})
      await context.plugin.join(owner())
      context.plugin.beforeLeave(() => new Promise(() => {}))
      const release = context.plugin.leave('ungroup_request')
      await stopWorker(true)
      await release
      expect(context.service.freezeRotation.args).to.eql([[90]])
    })

    it('puts back the rotation of a session that is not given back', async function() {
      const context = setup(true, {savedRotation: autoOn, rotation: autoOff})
      await context.plugin.restoreRotation()
      expect(context.service.thawRotation.args).to.eql([[180]])
      expect(context.service.clearRotationBaseline.args.map(args => args[0])).to.eql([autoOn])

      // Put back already, so the live settings are the device's own
      const none = setup(true, {rotation: autoOff})
      await none.plugin.restoreRotation()
      expect(none.service.freezeRotation.callCount).to.equal(0)
      expect(none.service.thawRotation.callCount).to.equal(0)

      const foldable = setup(true, {savedRotation: autoOn})
      const restore = sinon.stub().resolves()
      foldable.plugin.manageManualRotation(restore)
      await foldable.plugin.restoreRotation()
      expect(restore.callCount).to.equal(1)
      expect(foldable.service.thawRotation.callCount).to.equal(0)
    })

    it('stops the worker in the end when the rotation is never unlocked', async function() {
      const context = setup(true, {rotation: autoOn})
      await context.plugin.join(owner())
      context.service.waitForRotation.returns(new Promise<void>(() => {}))
      sinon.stub(AbortSignal, 'timeout').returns(AbortSignal.abort())
      await (lifecycle.observe as sinon.SinonStub).lastCall.args[0]()
    })

    it('does not start a session when the worker stops during the wait', async function() {
      const context = setup(true, {rotation: autoOn})
      context.service.waitForRotation.onFirstCall().returns(new Promise<void>(() => {}))
      const prepare = sinon.stub().resolves()
      context.plugin.beforeJoin(prepare)
      const joined = context.plugin.join(owner()).then(() => 'joined', () => 'failed')
      await new Promise(resolve => setImmediate(resolve))
      await (lifecycle.observe as sinon.SinonStub).lastCall.args[0]()
      expect(await joined).to.equal('failed')
      expect(prepare.callCount).to.equal(0)
    })

    it('reads the saved settings of the next session afresh', async function() {
      const context = setup(true, {rotation: autoOff})
      await session(context)
      context.service.getRotationState.resolves({saved: null, live: null})
      await session(context)
      expect(context.service.freezeRotation.args).to.eql([[90]])
      expect(context.service.thawRotation.callCount).to.equal(1)
    })

    for (const [output, expected] of [
      ['1\n0\n', {auto: true, rotation: 0}]
    , ['0\r\n3\r\n', {auto: false, rotation: 270}]
    , ['0\nnull\n', {auto: false, rotation: 0}]
    , ['null\n1\n', null]
    , ['0\n4\n', null]
    , ['0\n', null]
    , ['\n1\n', null]
    , ['1\n0\n2\n', null]
    , ['', null]
    ] as const) {
      it(`parses rotation settings ${JSON.stringify(output)}`, function() {
        expect(parseRotationSettings(output)).to.eql(expected)
      })
    }

    for (const [output, saved, live] of [
      ['\n--\n1\n0\n', null, {auto: true, rotation: 0}]
    , ['0 3\n\n--\n1\n0\n', {auto: false, rotation: 270}, {auto: true, rotation: 0}]
    , ['0 3\r\n\r\n--\r\n1\r\n0\r\n', {auto: false, rotation: 270}, {auto: true, rotation: 0}]
    , ['garbage\n\n--\n0\n2\n', null, {auto: false, rotation: 180}]
    , ['0 3\n', null, null]
    , ['\n--\n', null, null]
    , ['0 3\n--\n\n--\n1\n0\n', null, {auto: true, rotation: 0}]
    ] as const) {
      it(`tells a saved copy from the live settings in ${JSON.stringify(output)}`, function() {
        expect(parseRotationSettingsOutput(output)).to.eql({saved, live})
      })
    }

    it('saves and removes the settings copy in the settings format', function() {
      expect(persistRotationBaselineCommand({auto: false, rotation: 270}))
        .to.contain("echo '0 3' > /data/local/tmp/stf-rotation-baseline-v1.tmp && mv")
      expect(clearRotationBaselineCommand({auto: true, rotation: 90})).to.contain("in '1 1')")
    })

    describe('the saved copy', function() {
      // They start processes, which can take seconds on a busy machine
      this.timeout(30000)

      let dir: string

      beforeEach(function() {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-rotation-'))
      })

      afterEach(function() {
        fs.rmSync(dir, {recursive: true, force: true})
      })

      // Runs the command against a fake `settings` that prints the given live values. What it is
      // told to save counts only if the values can be changed.
      function clear(state: RotationState, live: [string, string], writable = false) {
        const baseline = path.join(dir, 'baseline')
        fs.writeFileSync(baseline, `${formatRotationSettings(state)}\n`)
        const fake = `user=${live[1]}; settings() { case "$1 $3" in ` +
          `"put user_rotation") ${writable ? 'user=$4' : ':'};; ` +
          `"get accelerometer_rotation") echo ${live[0]};; "get user_rotation") echo $user;; ` +
          'esac; }; sleep() { :; }; '
        const command = fake +
          clearRotationBaselineCommand(state).replaceAll(rotationBaselinePath, baseline)
        const output = execFileSync('sh', ['-c', command]).toString().trim()
        return {output, left: fs.existsSync(baseline)}
      }

      it('saves the copy to storage, also on devices without fsync', function() {
        const baseline = path.join(dir, 'baseline')
        const synced = path.join(dir, 'synced')
        const command = persistRotationBaselineCommand({auto: true, rotation: 90})
          .replaceAll(rotationBaselinePath, baseline)
        for (const fsync of [`cat "$1" > ${synced}`, 'return 127']) {
          const output = execFileSync('sh', ['-c', `fsync() { ${fsync}; }; ${command}`])
          expect(output.toString()).to.equal('ok\n')
          expect(fs.readFileSync(baseline, 'utf8')).to.equal('1 1\n')
        }
        expect(fs.readFileSync(synced, 'utf8')).to.equal('1 1\n')
      })

      it('writes the locked rotation again if Android saved another one with auto-rotate on',
        function() {
          expect(clear({auto: true, rotation: 0}, ['1', '1'], true))
            .to.eql({output: 'ok', left: false})
          expect(clear({auto: true, rotation: 270}, ['1', 'null'], true))
            .to.eql({output: 'ok', left: false})
        })

      it('writes nothing while the auto-rotate setting is not back', function() {
        const missing = {output: 'the settings did not come back', left: true}
        expect(clear({auto: true, rotation: 0}, ['0', '1'], true)).to.eql(missing)
        expect(clear({auto: false, rotation: 0}, ['0', '1'], true)).to.eql(missing)
      })

      for (const [state, live] of [
        [{auto: true, rotation: 0}, ['1', 'null']]
      , [{auto: false, rotation: 0}, ['0', 'null']]
      , [{auto: true, rotation: 0}, ['1', '0']]
      , [{auto: false, rotation: 270}, ['0', '3']]
      ] as const) {
        it(`removes a saved ${formatRotationSettings(state)} once the live settings are ` +
          live.join(' '), function() {
          expect(clear(state, [...live])).to.eql({output: 'ok', left: false})
        })
      }

      for (const [state, live] of [
        [{auto: true, rotation: 90}, ['1', 'null']]
      , [{auto: false, rotation: 0}, ['1', 'null']]
      , [{auto: true, rotation: 0}, ['1', '2']]
      ] as const) {
        it(`keeps a saved ${formatRotationSettings(state)} while the live settings are ` +
          live.join(' '), function() {
          expect(clear(state, [...live]))
            .to.eql({output: 'the settings did not come back', left: true})
        })
      }
    })
  })

  it('releases an expired reservation after a cleanup failure without retrying', async function() {
    const {plugin, push, channels} = setup()
    const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
    await plugin.join(owner)
    const cleanup = sinon.stub().rejects(new Error('Sensor mode could not be restored'))
    plugin.beforeLeave(cleanup)

    const released = new Promise(resolve => plugin.once('leave', resolve))
    channels.emit('timeout', owner.group)
    await released

    expect(cleanup.calledOnce).to.equal(true)
    expect(channels.register.callCount).to.equal(1)
    const left = messages(push, wire.LeaveGroupMessage.$code)
    expect(left).to.have.length(1)
    expect(wire.LeaveGroupMessage.decode(left[0]!.message).reason).to.equal('automatic_timeout')
  })

  it('fences the correct owner of a managed or replayed automation reservation', async function() {
    const {plugin} = setup()
    const owner = new wire.OwnerMessage('ci@example.test', 'CI', 'ci-channel')
    const replay = await plugin.join(owner, 10000, 'automation')
    expect(plugin.isManualOwner(owner.email, replay.reservationId!)).to.equal(false)
    await plugin.leave('test')
    const managed = await plugin.join(owner, 10000, 'automation', 'job', 'lease')
    expect(plugin.isManualOwner(owner.email, managed.reservationId!)).to.equal(false)
    await plugin.leave('test')
  })

  it('prepares an ADB reservation for manual control and fences it to the current owner',
    async function() {
      const context = setup()
      const owner = new wire.OwnerMessage('operator@example.test', 'Operator', 'local')
      const prepare = sinon.stub().resolves()
      context.plugin.beforeJoin(prepare)

      const joined = await transaction(context, wire.GroupMessage,
        new wire.GroupMessage(owner, null, [], 'adb'))
      expect(joined.success).to.equal(true)
      const reservation = lastJoin(context.push)
      const reservationId = reservation.owner.reservationId!
      expect(reservation.usage).to.equal('adb')
      expect(prepare.calledOnce).to.equal(true)
      expect(prepare.firstCall.args[1]).to.equal(true)
      expect(context.plugin.isManualOwner(owner.email, reservationId)).to.equal(true)
      expect(context.plugin.isManualOwner('other@example.test', reservationId)).to.equal(false)
      expect(context.plugin.isManualOwner(owner.email, 'stale-reservation')).to.equal(false)

      await context.plugin.leave('test', reservationId)
      expect(context.plugin.isManualOwner(owner.email, reservationId)).to.equal(false)
    })

  it('refuses a delayed release after the same user acquired a new reservation', async function() {
    const context = setup()
    const owner = new wire.OwnerMessage('a@example.com', 'a', 'group-channel')
    const first = await context.plugin.join(owner)
    await context.plugin.leave('test')
    const second = await context.plugin.join(owner)
    const leaving = sinon.spy()
    context.plugin.on('leaving', leaving)
    const stale = await transaction(context, wire.UngroupMessage,
      new wire.UngroupMessage([], first.reservationId))
    expect((await context.plugin.get()).reservationId).to.equal(second.reservationId)
    expect(stale.success).to.equal(false)
    sinon.assert.notCalled(leaving)
    const current = await transaction(context, wire.UngroupMessage,
      new wire.UngroupMessage([], second.reservationId))
    expect(current.success).to.equal(true)
    await context.plugin.get().then(() => {
      throw new Error('Expected no owner')
    }, () => undefined)
  })

  it('acknowledges the reservation while preserving the coordinator lease', async function() {
    const context = setup()
    const owner = new wire.OwnerMessage('ci@example.test', 'CI', 'ci-channel')
    const reply = await transaction(context, wire.GroupMessage,
      new wire.GroupMessage(owner, 10000, [], 'automation', 'lease-a'))
    expect(reply.success).to.equal(true)
    const announced = messages(context.push, wire.JoinGroupMessage.$code)
    expect(announced).to.have.length(1)
    const joined = wire.JoinGroupMessage.decode(announced[0]!.message)
    expect(joined.usage).to.equal('automation')
    expect(joined.leaseId).to.equal('lease-a')
    expect(joined.owner.reservationId).to.be.a('string').with.length(36)
    expect(JSON.parse(reply.body!).owner.reservationId).to.equal(joined.owner.reservationId)
    expect((await context.plugin.get()).reservationId).to.equal(joined.owner.reservationId)
    expect(owner.reservationId).to.equal(null)
    const legacyRelease = await transaction(context, wire.UngroupMessage,
      new wire.UngroupMessage([]))
    expect(legacyRelease.success).to.equal(false)
    expect((await context.plugin.get()).reservationId).to.equal(joined.owner.reservationId)
    const renewal = await transaction(context, wire.AutomationLeaseMessage,
      new wire.AutomationLeaseMessage('test-device', owner, 'lease-a', 'renew', 10000))
    expect(renewal.success).to.equal(true)
    const release = await transaction(context, wire.AutomationLeaseMessage,
      new wire.AutomationLeaseMessage('test-device', owner, 'lease-a', 'release'))
    expect(release.success).to.equal(true)
    expect(messages(context.push, wire.LeaveGroupMessage.$code)).to.have.length(1)
  })

  it('acknowledges the exact acquired reservation, including idempotent joins', async function() {
    const {plugin, handlers, push} = setup()
    const owner = new wire.OwnerMessage('a@example.com', 'a', 'group-channel')
    const current = await plugin.join(owner)
    await handlers[wire.GroupMessage.$code]!('transaction', new wire.GroupMessage(owner))
    for (let i = 0; i < 100; i++) {
      const envelope = wire.Envelope.decode(push.send.lastCall.args[0][1])
      if (envelope.type === wire.TransactionDoneMessage.$code) {
        break
      }
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    const envelope = wire.Envelope.decode(push.send.lastCall.args[0][1])
    const response = wire.TransactionDoneMessage.decode(envelope.message)
    expect(response.success).to.equal(true)
    expect(JSON.parse(response.body!).owner.reservationId).to.equal(current.reservationId)
  })

  it('refuses another capture while the coordinator lease is pending', async function() {
    const context = setup()
    const owner = new wire.OwnerMessage('ci@example.test', 'CI', 'ci-channel')
    const capture = context.plugin.join(owner, 10000, 'automation', undefined, 'lease-a')
    const competing = await context.plugin.join(owner, 10000, 'automation', undefined, 'lease-b')
      .then(() => true, () => false)
    expect(competing).to.equal(false)
    const acquired = await capture
    const joined = messages(context.push, wire.JoinGroupMessage.$code)
    expect(joined).to.have.length(1)
    const message = wire.JoinGroupMessage.decode(joined[0]!.message)
    expect(message.leaseId).to.equal('lease-a')
    expect(message.owner.reservationId).to.equal(acquired.reservationId)
    await context.plugin.leave('test_cleanup')
  })

  it('refuses renew or release of an old lease after a replacement capture', async function() {
    const context = setup()
    const owner = new wire.OwnerMessage('ci@example.test', 'CI', 'ci-channel')
    const previous = await context.plugin.join(owner, 10000, 'automation', undefined, 'lease-a')
    await context.plugin.leave('test_cleanup')
    const replacement = await context.plugin.join(owner, 10000, 'automation', undefined, 'lease-b')
    expect(replacement.reservationId).to.not.equal(previous.reservationId)

    for (const action of ['renew', 'release']) {
      const reply = await transaction(context, wire.AutomationLeaseMessage,
        new wire.AutomationLeaseMessage('test-device', owner, 'lease-a', action, 10000))
      expect(reply.success).to.equal(false)
      expect(await context.plugin.get()).to.equal(replacement)
    }
    expect(messages(context.push, wire.LeaveGroupMessage.$code)).to.have.length(1)

    const release = await transaction(context, wire.AutomationLeaseMessage,
      new wire.AutomationLeaseMessage('test-device', owner, 'lease-b', 'release'))
    expect(release.success).to.equal(true)
    expect(messages(context.push, wire.LeaveGroupMessage.$code)).to.have.length(2)
  })

  it('releases an expired lease when the coordinator is absent', async function() {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    try {
      const context = setup()
      const owner = new wire.OwnerMessage('ci@example.test', 'CI', 'ci-channel')
      const acquired = await context.plugin.join(owner, 10, 'automation', undefined, 'lease-a')
      const left = new Promise(resolve => context.plugin.once('leave', resolve))
      await clock.tickAsync(11)
      await left

      const messagesSent = messages(context.push, wire.LeaveGroupMessage.$code)
      expect(messagesSent).to.have.length(1)
      const leftGroup = wire.LeaveGroupMessage.decode(messagesSent[0]!.message)
      expect(leftGroup.owner.reservationId).to.equal(acquired.reservationId)
      expect(leftGroup.reason).to.equal('automatic_timeout')
      expect(leftGroup.leaseId).to.equal('lease-a')
      const unowned = await context.plugin.get().then(() => false, () => true)
      expect(unowned).to.equal(true)
    }
    finally {
      clock.restore()
    }
  })

  it('asks whether the last session is cleaned up before a join', async function() {
    const {plugin, gate, push} = setup()
    const owner = new wire.OwnerMessage('user@example.test', 'User', 'user-group')
    gate.admit.returns(false)
    const refused = await plugin.join(owner).catch((error: Error) => error.message)
    expect(refused).to.match(/still being cleaned up/)
    expect(messages(push, wire.JoinGroupMessage.$code)).to.have.length(0)
    sinon.assert.notCalled(gate.settle)
    gate.admit.returns(true)
    await plugin.join(owner, undefined, undefined, '')
    expect(gate.admit.args).to.deep.equal([[owner.email, false], [owner.email, true]])
    sinon.assert.calledOnceWithExactly(gate.settle, true)
  })
})
