import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import shellPlugin from '../../lib/units/device/plugins/shell.js'
import wire from '../../lib/wire/index.js'
import createRouter from '../../lib/wire/router.js'

async function until(condition: () => boolean) {
  for (let i = 0; i < 2000 && !condition(); i++) {
    await new Promise(resolve => setImmediate(resolve))
  }
  expect(condition()).to.equal(true)
}

function deferred() {
  let resolve!: (stream: PassThrough) => void
  const promise = new Promise<PassThrough>((settle) => {
    resolve = settle
  })
  return {promise, resolve}
}

describe('device shell and release', function() {
  let router: ReturnType<typeof createRouter>, group: EventEmitter, stream: PassThrough
   , replies: [boolean, unknown][], shell: sinon.SinonStub
   , sub: {subscribe: sinon.SinonSpy, unsubscribe: sinon.SinonSpy}

  beforeEach(async function() {
    router = createRouter()
    group = new EventEmitter()
    stream = new PassThrough()
    replies = []
    shell = sinon.stub().resolves(stream)
    sub = {subscribe: sinon.spy(), unsubscribe: sinon.spy()}
    await (shellPlugin as any).invoke({serial: 'phone'}, {shell}, router, {
      send([, data]: [string, Buffer]) {
        const {type, message} = wire.Envelope.decode(data)
        if (type === wire.TransactionDoneMessage.$code) {
          const done = wire.TransactionDoneMessage.decode(message)
          replies.push([done.success, done.data])
        }
      }
    }, sub, group)
    group.emit('join')
  })

  const run = () => router.emit(
    String(wire.ShellCommandMessage.$code), 'tx', {command: 'top', timeout: 10000})

  it('ends a running command, and leaves nothing behind', async function() {
    run()
    await until(() => sub.subscribe.called)
    group.emit('leaving')
    expect(stream.destroyed).to.equal(true)
    await until(() => replies.length === 1)
    expect(replies).to.eql([[false, 'The device was released']])
    await until(() => sub.unsubscribe.called)
    const {$code} = wire.ShellKeepAliveMessage
    expect((router as unknown as EventEmitter).listenerCount(String($code))).to.equal(0)
  })

  it('ends a command that starts only after the release', async function() {
    const opening = deferred()
    shell.returns(opening.promise)
    run()
    group.emit('leaving')
    group.emit('leave')
    group.emit('join')
    opening.resolve(stream)
    await until(() => replies.length === 1)
    expect(replies).to.eql([[false, 'The device was released']])
    expect(stream.destroyed).to.equal(true)
    expect(sub.subscribe.called).to.equal(false)
  })

  it('ends a command that starts after the time limit', async function() {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    try {
      const opening = deferred()
      shell.returns(opening.promise)
      run()
      await clock.tickAsync(10000)
      await until(() => replies.length === 1)
      opening.resolve(stream)
      await until(() => stream.destroyed)
    }
    finally {
      clock.restore()
    }
  })

  it('refuses a command during the release, and runs one of the next owner', async function() {
    group.emit('leaving')
    run()
    await until(() => replies.length === 1)
    expect(replies).to.eql([[false, 'The device was released']])
    sinon.assert.notCalled(shell)
    group.emit('leave')
    group.emit('join')
    run()
    await until(() => sub.subscribe.called)
    stream.resume()
    stream.end()
    await until(() => replies.length === 2)
    expect(replies[1]![0]).to.equal(true)
  })
})
