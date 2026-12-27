import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import wire from '../../lib/wire/index.js'
import reboot, {rebootTimings} from '../../lib/units/device/plugins/reboot.js'
import shell from '../../lib/units/device/plugins/shell.js'
import {delay} from '../../lib/util/timeout.js'

type Handler = (channel: string, message?: unknown) => void

const SERIAL = 'emulator-5554'

function makeRouter() {
  const handlers = new Map<unknown, Handler>()
  const router = {
    on(type: unknown, handler: Handler) {
      handlers.set(type, handler)
      return router
    }
  , removeListener(type: unknown, handler: Handler) {
      if (handlers.get(type) === handler) {
        handlers.delete(type)
      }
      return router
    }
  }
  return {router, handlers}
}

function sentReplies(push: {send: sinon.SinonSpy}) {
  return push.send.getCalls().map(call => {
    const [channel, data] = call.args[0] as [string, Buffer]
    const envelope = wire.Envelope.decode(data)
    if (envelope.type === wire.MessageType.TransactionProgressMessage) {
      const progress = wire.TransactionProgressMessage.decode(envelope.message)
      return {channel, kind: 'progress', data: progress.data}
    }
    expect(envelope.type).to.equal(wire.MessageType.TransactionDoneMessage)
    const done = wire.TransactionDoneMessage.decode(envelope.message)
    return {channel, kind: done.success ? 'okay' : 'fail', data: done.data}
  })
}

async function until(condition: () => boolean) {
  const deadline = Date.now() + 1000
  while (!condition() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1))
  }
}

// Waits for the final reply, and then a little longer in case an unwanted second one follows
async function untilDone(push: {send: sinon.SinonSpy}) {
  await until(() => sentReplies(push).some(reply => reply.kind !== 'progress'))
  await new Promise(resolve => setTimeout(resolve, 20))
}

// Fires the plugin's own timeout at once instead of waiting for it
async function withElapsedDeadline<T>(run: () => Promise<T>) {
  const realSetTimeout = globalThis.setTimeout
  const stub = sinon.stub(globalThis, 'setTimeout').callsFake(
    ((fn: () => void, delay: number) => realSetTimeout(fn, delay >= 10000 ? 0 : delay)) as any)
  try {
    return await run()
  }
  finally {
    stub.restore()
  }
}

describe('Device reboot plugin', function() {
  const timings = {...rebootTimings}

  beforeEach(function() {
    rebootTimings.goingDownMs = 0
  })

  afterEach(function() {
    Object.assign(rebootTimings, timings)
  })

  async function load(result: () => Promise<boolean>) {
    const {router, handlers} = makeRouter()
    const push = {send: sinon.spy()}
    const adb = {reboot: sinon.stub().callsFake(result)}
    const group = Object.assign(new EventEmitter(), {
      get: sinon.stub().rejects(new Error('No group')), beforeJoin: sinon.stub()
    })
    await (reboot as any).invoke({serial: SERIAL}, adb, router, push, group)
    async function request(message: object = {}) {
      push.send.resetHistory()
      adb.reboot.resetHistory()
      handlers.get(wire.RebootMessage)!('tx-channel', message)
      await untilDone(push)
      return sentReplies(push).map(({kind, data}) => [kind, data])
    }
    function join(reservationId: string) {
      group.get.resolves({reservationId})
      group.emit('join')
    }
    const beforeJoin = group.beforeJoin.firstCall.args[0] as () => Promise<void>
    const refused = () => beforeJoin().then(() => null, (err: Error) => err.message)
    return {push, adb, group, request, join, refused}
  }

  async function run(result: () => Promise<boolean>) {
    const {push, adb, request} = await load(result)
    await request()
    sinon.assert.calledOnceWithExactly(adb.reboot, SERIAL)
    return sentReplies(push)
  }

  it('reboots only for the reservation it was requested in', async function() {
    const {adb, group, request, join} = await load(() => Promise.resolve(true))
    const refused = [['fail', 'The device was released']]
    join('a')
    expect(await request({reservationId: 'a'})).to.eql([['okay', 'success']])
    group.emit('leaving')
    expect(await request({reservationId: 'a'})).to.eql(refused)
    group.get.rejects(new Error('No group'))
    group.emit('leave')
    expect((await request({reservationId: 'a'}))[0]![0]).to.equal('fail')
    join('b')
    expect(await request({reservationId: 'a'})).to.eql(refused)
    sinon.assert.notCalled(adb.reboot)
    expect(await request({reservationId: 'b'})).to.eql([['okay', 'success']])
  })

  it('reboots without a reservation, whoever has the device', async function() {
    const {group, request, join} = await load(() => Promise.resolve(true))
    const okay = [['okay', 'success']]
    expect(await request({reservationId: null})).to.eql(okay)
    join('a')
    expect(await request({reservationId: null})).to.eql(okay)
    group.emit('leaving')
    expect(await request({reservationId: null})).to.eql(okay)
  })

  it('keeps the next owner out until the device has gone down', async function() {
    rebootTimings.goingDownMs = 100
    let accept!: (value: boolean) => void
    const {request, join, refused} = await load(() => new Promise(resolve => {
      accept = resolve
    }))
    join('a')
    expect(await refused()).to.equal(null)
    const requested = request({reservationId: 'a'})
    await until(() => !!accept)
    expect(await refused()).to.equal('The device is rebooting')
    accept(true)
    await requested
    expect(await refused()).to.equal('The device is rebooting')
    // A device that stays after all
    await delay(300)
    expect(await refused()).to.equal(null)
  })

  it('keeps the next owner out also when a second request fails', async function() {
    const results = [Promise.resolve(true), Promise.reject(new Error('device offline'))]
    results[1]!.catch(() => {})
    const {request, refused} = await load(() => results.shift()!)
    rebootTimings.goingDownMs = 300
    await request()
    await request()
    expect(await refused()).to.equal('The device is rebooting')
  })

  it('lets the next owner in after a reboot that failed', async function() {
    rebootTimings.goingDownMs = 300
    const {request, refused} = await load(() => Promise.reject(new Error('device offline')))
    await request()
    expect(await refused()).to.equal(null)
  })

  it('replies okay once when the device reboots', async function() {
    const replies = await run(() => Promise.resolve(true))
    expect(replies.map(reply => reply.kind)).to.eql(['okay'])
  })

  it('replies fail when adb rejects with an ordinary error', async function() {
    const replies = await run(() => Promise.reject(new Error('device offline')))
    expect(replies).to.eql([{channel: 'tx-channel', kind: 'fail', data: 'device offline'}])
  })

  it('replies fail when adb does not answer in time', async function() {
    const replies = await withElapsedDeadline(() => run(() => new Promise(() => {})))
    expect(replies).to.eql([
      {channel: 'tx-channel', kind: 'fail', data: 'operation timed out'}
    ])
  })
})

describe('Device shell plugin', function() {
  async function run(result: () => Promise<PassThrough>) {
    const {router, handlers} = makeRouter()
    const push = {send: sinon.spy()}
    const sub = {subscribe: sinon.spy(), unsubscribe: sinon.spy()}
    const adb = {shell: sinon.stub().callsFake(result)}
    await (shell as any).invoke(
      {serial: SERIAL}, adb, router, push, sub, new EventEmitter())
    handlers.get(wire.ShellCommandMessage)!('tx-channel', {command: 'id', timeout: 1000})
    // Either the command has started or the handler has given up on it
    await until(() => sub.subscribe.called || push.send.called)
    return {push, sub, handlers}
  }

  it('replies okay once when the command ends', async function() {
    const stream = new PassThrough()
    const {push} = await run(() => Promise.resolve(stream))
    stream.end('uid=2000')
    await untilDone(push)
    expect(sentReplies(push).map(reply => reply.kind)).to.eql(['progress', 'okay'])
  })

  it('replies fail when adb rejects with an ordinary error', async function() {
    const {push} = await run(() => Promise.reject(new Error('device offline')))
    expect(sentReplies(push)).to.eql([
      {channel: 'tx-channel', kind: 'fail', data: 'device offline'}
    ])
  })

  it('replies fail when adb does not answer in time', async function() {
    const {push} = await withElapsedDeadline(() => run(() => new Promise(() => {})))
    expect(sentReplies(push)).to.eql([
      {channel: 'tx-channel', kind: 'fail', data: 'operation timed out'}
    ])
  })

  it('replies fail and cleans up when the stream breaks', async function() {
    const stream = new PassThrough()
    const {push, sub, handlers} = await run(() => Promise.resolve(stream))
    stream.emit('error', new Error('connection reset'))
    await untilDone(push)
    expect(sentReplies(push)).to.eql([
      {channel: 'tx-channel', kind: 'fail', data: 'connection reset'}
    ])
    sinon.assert.calledOnceWithExactly(sub.unsubscribe, 'tx-channel')
    expect(handlers.has(wire.ShellKeepAliveMessage)).to.equal(false)
    expect(stream.listenerCount('error')).to.equal(0)
  })
})
