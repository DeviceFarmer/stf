import {EventEmitter} from 'node:events'

import {expect} from 'chai'
import sinon from 'sinon'

import groupPlugin from '../../lib/units/device/plugins/group.js'
import orderPlugin from '../../lib/units/device/plugins/order.js'
import orderSupport from '../../lib/units/device/support/order.js'
import routerSupport from '../../lib/units/device/support/router.js'
import type {GroupPlugin} from '../../lib/types/device-plugins.js'
import type {Router} from '../../lib/types/device.js'
import lifecycle from '../../lib/util/lifecycle.js'
import wire from '../../lib/wire/index.js'
import {numbered} from '../../lib/wire/ordered.js'
import wireutil from '../../lib/wire/util.js'

const serial = 'phone'
const requirements = wireutil.toDeviceRequirements({serial: {value: serial, match: 'exact'}})
const claim = (email: string, reservationId?: string) => wireutil.envelope(new wire.GroupMessage(
  new wire.OwnerMessage(email, email, email + '-group', reservationId)
, null, requirements, reservationId ? 'adb' : null))

async function settle() {
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setImmediate(resolve))
  }
}

describe('order of commands on the device', function() {
  let sub: EventEmitter, router: Router, group: GroupPlugin, shell: sinon.SinonSpy
   , input: sinon.SinonSpy
   , replies: [string, boolean, string | null][]

  beforeEach(function() {
    sinon.stub(lifecycle, 'observe')
    const options = {serial, groupTimeout: 1000}
    replies = []
    const push = {send([channel, data]: [string, Buffer]) {
      const {type, message} = wire.Envelope.decode(data)
      if (type === wire.TransactionDoneMessage.$code) {
        const done = wire.TransactionDoneMessage.decode(message)
        replies.push([channel, done.success, done.data])
      }
    }}
    sub = Object.assign(new EventEmitter(), {subscribe() {}, unsubscribe() {}})
    const channels = Object.assign(new EventEmitter(), {
      register() {}, unregister() {}, keepalive() {}
    })
    const support = (orderSupport as any).invoke(options, push)
    router = (routerSupport as any).invoke(options, sub, channels, support)
    group = (groupPlugin as any).invoke(options, {channel: 'solo'}, {serial
      , adbReservationFencing: '1'}
    , {wake() {}, acquireWakeLock: async() => {}, releaseWakeLock: async() => {}
      , waitForRotation: async() => {}}
    , router, push, sub, channels, {admit: () => true, settle() {}})
    input = sinon.spy()
    ;(orderPlugin as any).invoke(options, support, group, {setInputEnabled: input})
    shell = sinon.spy()
    router.on(wire.ShellCommandMessage, (channel, message) => shell(message.command))
  })

  afterEach(function() {
    sinon.restore()
  })

  function sender() {
    const sent: Buffer[] = []
    const push = numbered({send: message => sent.push(message[1] as Buffer)})
    return (data: Buffer) => {
      push.send(['solo', data])
      const numberedData = sent.at(-1)!
      return () => sub.emit('message', Buffer.from('solo'), numberedData)
    }
  }

  const run = (command: string) =>
    wireutil.transaction('tx.' + command, new wire.ShellCommandMessage({command, timeout: 1000}))
  const claimed = async(email: string) => {
    sender()(claim(email))()
    await settle()
  }
  const owner = () => group.get().then(({email}) => email, () => null)

  it('is the one they were sent in', async function() {
    const send = sender()
    const [one, two, three] = [send(run('one')), send(run('two')), send(run('three'))]
    three()
    two()
    one()
    expect(shell.args).to.eql([['one'], ['two'], ['three']])
  })

  it('does not carry a waiting command over to the next owner', async function() {
    const first = sender()
    first(claim('a@example.test'))()
    await settle()
    const [lost, waiting] = [first(run('lost')), first(run('waiting'))]
    waiting()
    await group.leave('test')
    sender()(claim('b@example.test'))()
    await settle()
    expect(await owner()).to.equal('b@example.test')
    lost()
    expect(shell.called).to.equal(false)
    expect(replies.slice(-2)).to.eql([
      ['tx.lost', false, 'The device was released']
    , ['tx.waiting', false, 'The device was released']
    ])
  })

  it('takes keys only from the start of a session to the start of its release', async function() {
    await claimed('a@example.test')
    const a = (await group.get()).reservationId
    expect(input.args).to.eql([[true, a]])
    let cleaned!: () => void
    group.beforeLeave(() => new Promise(resolve => {
      cleaned = resolve
    }))
    const released = group.leave('test')
    await settle()
    expect(input.args).to.eql([[true, a], [false]])
    cleaned()
    await released
    expect(input.args).to.eql([[true, a], [false]])
    await claimed('b@example.test')
    expect(input.args).to.eql([[true, a], [false], [true, (await group.get()).reservationId]])
  })

  it('does not run a waiting command once the device was released', async function() {
    const first = sender()
    first(claim('a@example.test'))()
    await settle()
    const [lost, waiting] = [first(run('lost')), first(run('waiting'))]
    waiting()
    const released = group.leave('test')
    await settle()
    lost()
    await released
    expect(shell.called).to.equal(false)
  })

  it('does not run a command that waited while nobody had the device', async function() {
    const first = sender()
    const [lost, waiting] = [first(run('lost')), first(run('waiting'))]
    waiting()
    sender()(claim('b@example.test'))()
    await settle()
    lost()
    expect(await owner()).to.equal('b@example.test')
    expect(shell.called).to.equal(false)
  })

  it('does not revive a waiting command after a claim that was refused', async function() {
    const first = sender()
    first(claim('a@example.test'))()
    await settle()
    let cleaned!: () => void
    group.beforeLeave(() => new Promise(resolve => {
      cleaned = resolve
    }))
    const released = group.leave('test')
    await settle()
    first(claim('a@example.test'))()
    const [lost, waiting] = [first(run('lost')), first(run('waiting'))]
    waiting()
    cleaned()
    await released
    sub.emit('message', Buffer.from('solo'), claim('b@example.test'))
    await settle()
    lost()
    expect(await owner()).to.equal('b@example.test')
    expect(shell.called).to.equal(false)
  })

  it('lets a cancelled reservation end, even if the cancellation comes first', async function() {
    const send = sender()
    const reserve = send(claim('a@example.test', 'reservation'))
    const cancel = send(wireutil.envelope(new wire.UngroupMessage(requirements, 'reservation')))
    const joined = sinon.spy()
    group.on('join', joined)
    cancel()
    await settle()
    reserve()
    await settle()
    expect(joined.callCount).to.equal(1)
    expect(await owner()).to.equal(null)
  })
})
