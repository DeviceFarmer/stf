import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import wire from '../../lib/wire/index.js'
import reboot from '../../lib/units/device/plugins/reboot.js'
import shell from '../../lib/units/device/plugins/shell.js'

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
  async function run(result: () => Promise<boolean>) {
    const {router, handlers} = makeRouter()
    const push = {send: sinon.spy()}
    const adb = {reboot: sinon.stub().callsFake(result)}
    await (reboot as any).invoke({serial: SERIAL}, adb, router, push)
    handlers.get(wire.RebootMessage)!('tx-channel')
    await untilDone(push)
    sinon.assert.calledOnceWithExactly(adb.reboot, SERIAL)
    return sentReplies(push)
  }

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
