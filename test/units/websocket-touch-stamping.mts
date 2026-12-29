import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import http from 'node:http'
import sinon from 'sinon'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'
import type {WebsocketOptions} from '../../lib/types/units-websocket.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

let connect: (socket: unknown) => void, websocket: (options: WebsocketOptions) => void
 , device: any; let failLoad = false
let loadKeys: (email: string) => Promise<string[]> = async() => []
const transports: Array<EventEmitter & {send: ReturnType<typeof sinon.spy>}> = []
class FakeSocketServer {
  use() {}
  on(event: string, callback: typeof connect) {
    if (event === 'connection') {
      connect = callback
    }
  }
}
const restoreIo = mockModule(new URL(import.meta.resolve('socket.io')), {
  Server: FakeSocketServer
})
const restoreZmq = mockModule(new URL('../../lib/util/zmqutil.js', import.meta.url), {
  default: {socket() {
    const transport = Object.assign(new EventEmitter(), {
      subscribe() {}, unsubscribe() {}, send: sinon.spy(), close() {}
    })
    transports.push(transport)
    return transport
  }}
})
const restoreDb = mockModule(new URL('../../lib/db/api.js', import.meta.url), {default: {
  loadDeviceByChannel: async() => structuredClone(device)
  , loadDeviceBySerial: async() => {
    if (failLoad) {
      throw new Error('Unavailable')
    }
    return structuredClone(device)
  }
  , loadUserAdbPublicKeys: (email: string) => loadKeys(email)
}})
const restoreAdb = mockModule(new URL('../../lib/util/adbutil.js', import.meta.url), {
  default: () => ({})
})
const restoreLifecycle = mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {
  default: {observe() {}}
})
try {
  websocket = (await importFresh(new URL('../../lib/units/websocket/index.js',
    import.meta.url))).default
}
finally {
  restoreLifecycle()
  restoreAdb()
  restoreDb()
  restoreZmq()
  restoreIo()
}

type Listener = (...args: any[]) => void
function fixture(platform = 'Android') {
  device = {serial: 'PHONE', channel: platform === 'iOS' ? 'ios:PHONE' : 'runtime'
    , platform, present: true, ready: true
    , group: {id: 'shared'}, usage: null
    , owner: {email: 'owner@example.test', name: 'Owner', group: 'private', reservationId: 'first'}}
  transports.length = 0
  failLoad = false
  const server = sinon.stub(http, 'createServer').returns({listen() {}} as unknown as http.Server)
  try {
    websocket({port: 0, secret: 'test-secret', ssid: 'test-ssid'
      , storageUrl: 'http://storage.test', endpoints: {push: [], sub: []}})
  }
  finally {
    server.restore()
  }
  const listeners = new Map<string, Listener>()
  const emitted: unknown[][] = []
  let guard: (packet: readonly unknown[], next: (error?: Error) => void) => void
  const socket = {
    request: {user: {email: 'owner@example.test', name: 'Owner', group: 'private'
      , privilege: 'user', groups: {subscribed: ['shared']}}, ip: '127.0.0.1'}
    , handshake: {query: {}}
    , use(callback: typeof guard) {
      guard = callback
    }
    , emit(...args: unknown[]) {
      emitted.push(args)
    }
    , on(event: string, callback: Listener) {
      listeners.set(event, callback)
      return socket
    }
    , disconnect() {}
  }
  connect(socket)
  return {
    user: socket.request.user
    , dispatch(event: string, data: object, defer = false): Promise<() => void> {
      return new Promise((resolve, reject) => guard([event, device.channel, data], error => {
        if (error) {
          reject(error)
          return
        }
        const deliver = () => listeners.get(event)!(device.channel, data)
        if (!defer) {
          deliver()
        }
        resolve(deliver)
      }))
    }
    , transaction(event: string, data: object): Promise<void> {
      const responseChannel = 'tx.posture'
      const packet = [event, device.channel, responseChannel, data]
      return new Promise((resolve, reject) => guard(packet, error => {
        if (error) {
          reject(error)
          return
        }
        listeners.get(event)!(device.channel, responseChannel, data)
        resolve()
      }))
    }
    , cleanup() {
      guard(['tx.cleanup', 'tx.posture'], error => {
        assert.ifError(error)
        listeners.get('tx.cleanup')!('tx.posture')
      })
    }
    , owner(reservationId: string) {
      device = {...device, owner: {...device.owner, reservationId}}
      transports[1]!.emit('message', Buffer.from(wireutil.global), wireutil.envelope(
        new wire.JoinGroupMessage(device.serial, device.owner)
      ))
    }
    // Later events come from another connection to the same unit
    , reconnect: () => connect(socket)
    , failLoad: () => {
      failLoad = true
    }
    , emitted
    , publish(channel: string, envelope: Buffer) {
      transports[1]!.emit('message', Buffer.from(channel), envelope)
    }
    , envelopes: (): ReturnType<typeof wire.Envelope.decode>[] =>
      transports[0]!.send.getCalls().map((call: {args: any[]}) =>
        wire.Envelope.decode(call.args[0][1]))
    , async close() {
      listeners.get('disconnect')!()
      await new Promise<void>(resolve => setImmediate(resolve))
    }
  }
}

describe('manual device reservations', function() {
  for (const action of ['group.invite', 'group.kick']) {
    it(`does not subscribe or send ${action} if cleanup overtakes authorization`, async function() {
      const f = fixture()
      try {
        const command = f.transaction(action, {requirements: {}})
        f.cleanup()
        await assert.rejects(command, /Transaction closed/)
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(f.envelopes().length, 0)
        f.publish('tx.posture', wireutil.reply('PHONE').okay())
        assert.deepEqual(f.emitted.filter(([event]) => String(event).startsWith('tx.')), [])
      }
      finally {
        await f.close()
      }
    })
  }

  for (const platform of ['Android', 'iOS']) {
    it(`forwards only the requested ${platform} reservation on release`, async function() {
      const f = fixture(platform)
      try {
        const release = {requirements: {}, reservationId: 'first'}
        await f.transaction('group.kick', release)
        const [envelope] = f.envelopes()
        assert.equal(envelope?.type, wire.UngroupMessage.$code)
        assert.equal(wire.UngroupMessage.decode(envelope!.message).reservationId, 'first')
        f.owner('second')
        await assert.rejects(f.transaction('group.kick', release), /Device access denied/)
        assert.equal(f.emitted.at(-1)?.[0], 'tx.cancel')
        assert.equal(f.envelopes().length, 1)
      }
      finally {
        await f.close()
      }
    })
  }
})

describe('Order of commands', function() {
  it('is numbered for each connection, except for touches', async function() {
    const f = fixture()
    try {
      await f.dispatch('input.type', {text: 'a'})
      await f.dispatch('input.gestureStart', {seq: 0})
      await f.dispatch('input.keyPress', {key: 'enter'})
      f.reconnect()
      await f.dispatch('input.type', {text: 'b'})
      const [first, touch, second, other] = f.envelopes()
      assert.ok(first!.orderId)
      assert.equal(second!.orderId, first!.orderId)
      assert.deepEqual([first!.orderSeq, second!.orderSeq], [0, 1])
      assert.equal(touch!.orderId, null)
      assert.notEqual(other!.orderId, first!.orderId)
      assert.equal(other!.orderSeq, 0)
    }
    finally {
      await f.close()
    }
  })
})

describe('Foldable posture commands', function() {
  it('stamps the authenticated owner and rejects invalid or automated requests',
    async function() {
      const f = fixture()
      try {
        await f.transaction('display.foldablePosture', {
          mode: 'folded', revision: 'frame-revision', requester: 'spoof@example.test'
        })
        const [envelope] = f.envelopes()
        assert.equal(envelope?.type, wire.FoldablePostureMessage.$code)
        assert.equal(envelope?.channel, 'tx.posture')
        const command = wire.FoldablePostureMessage.decode(envelope!.message)
        assert.equal(command.mode, 'folded')
        assert.equal(command.revision, 'frame-revision')
        assert.equal(command.requester, 'owner@example.test')

        await f.transaction('display.foldablePosture', {mode: '0', revision: 'frame-revision'})
        assert.equal(f.emitted.at(-1)?.[0], 'tx.cancel')
        assert.equal(f.envelopes().length, 1)

        device.usage = 'automation'
        await assert.rejects(f.transaction('display.foldablePosture', {
          mode: 'sensor', revision: 'frame-revision'
        }))
        assert.equal(f.envelopes().length, 1)
      }
      finally {
        await f.close()
      }
    })

  it('keeps a rotation tied to the reservation authorized before delivery', async function() {
    const f = fixture()
    try {
      const delayed = await f.dispatch('display.rotate', {
        rotation: 90, requester: 'spoof@example.test', reservationId: 'spoof'
      }, true)
      f.owner('second')
      delayed()

      const [envelope] = f.envelopes()
      assert.equal(envelope?.type, wire.RotateMessage.$code)
      const message = wire.RotateMessage.decode(envelope!.message)
      assert.equal(message.rotation, 90)
      assert.equal(message.requester, 'owner@example.test')
      assert.equal(message.reservationId, 'first')
    }
    finally {
      await f.close()
    }
  })
})

describe('server generated touch identity', function() {
  it('stamps every touch packet from authorization and distinguishes cancel from sequenced reset',
    async function() {
    const f = fixture()
    try {
      const before = Date.now()
      await f.dispatch('input.gestureStart', {seq: 0, gestureId: 'spoof', reservationId: 'victim'})
      const types = [wire.GestureStartMessage, wire.TouchDownMessage, wire.TouchMoveMessage
        , wire.TouchCommitMessage, wire.TouchResetMessage, wire.TouchUpMessage
        , wire.GestureStopMessage]
      for (const [index, event] of ['input.touchDown', 'input.touchMove', 'input.touchCommit'
        , 'input.touchReset', 'input.touchUp', 'input.gestureStop'].entries()) {
        await f.dispatch(event, {seq: index + 1, contact: 0, x: 0.5, y: 0.5
          , gestureId: 'spoof', reservationId: 'victim', cancel: true, cancelThrough: true})
      }
      const packets = f.envelopes().map((envelope, index) => types[index]!.decode(envelope.message))
      const gestureId = packets[0]!.gestureId
      assert.match(gestureId!, /^[a-f0-9-]{36}:1:[0-9]+$/)
      const issuedAt = Number(gestureId!.split(':')[2])
      assert.ok(issuedAt >= before && issuedAt <= Date.now())
      for (const packet of packets) {
        assert.equal(packet.gestureId, gestureId)
        assert.equal(packet.reservationId, 'first')
      }
      assert.equal((packets[4] as any).cancel, false)
      assert.notEqual((packets[4] as any).cancelThrough, true)
      await f.dispatch('input.gestureStart', {seq: 7})
      await f.close()
      const reset = wire.TouchResetMessage.decode(f.envelopes().at(-1)!.message)
      assert.equal(reset.cancel, true)
      assert.equal(reset.reservationId, 'first')
      assert.equal(reset.gestureId!.split(':')[0], gestureId!.split(':')[0])
      assert.equal(reset.gestureId!.split(':')[1], '2')
      assert.ok(Number(reset.gestureId!.split(':')[2]) >= issuedAt)
    }
    finally {
      await f.close()
    }
  })

  it('keeps the current gesture when an older Start is dispatched late', async function() {
    const f = fixture()
    try {
      const first = await f.dispatch('input.gestureStart', {seq: 0}, true)
      const second = await f.dispatch('input.gestureStart', {seq: 6}, true)
      second()
      first()
      assert.equal(f.envelopes().filter(envelope =>
        envelope.type === wire.TouchResetMessage.$code).length, 0)
      await f.close()
      const starts = f.envelopes()
        .filter(envelope => envelope.type === wire.GestureStartMessage.$code)
        .map(envelope => wire.GestureStartMessage.decode(envelope.message))
      const resets = f.envelopes()
        .filter(envelope => envelope.type === wire.TouchResetMessage.$code)
        .map(envelope => wire.TouchResetMessage.decode(envelope.message))
      assert.equal(starts.length, 2)
      assert.equal(resets.length, 1, 'One fence cancels the unfinished source chain atomically')
      assert.equal(resets[0]!.gestureId, starts[0]!.gestureId)
      assert.equal(resets[0]!.cancelThrough, true)
      assert.equal(starts[0]!.gestureId!.split(':')[1], '2')
    }
    finally {
      await f.close()
    }
  })

  it('preserves the previous tail when its Stop dispatch is delayed past the next Start',
    async function() {
    const f = fixture()
    try {
      await f.dispatch('input.gestureStart', {seq: 0})
      await f.dispatch('input.touchDown', {seq: 1, contact: 0, x: 0.5, y: 0.5})
      const up = await f.dispatch('input.touchUp', {seq: 2, contact: 0}, true)
      const stop = await f.dispatch('input.gestureStop', {seq: 3}, true)
      await f.dispatch('input.gestureStart', {seq: 4})
      assert.equal(f.envelopes().filter(envelope =>
        envelope.type === wire.TouchResetMessage.$code).length, 0)
      up()
      stop()
      await f.close()
      const resets = f.envelopes().filter(envelope =>
        envelope.type === wire.TouchResetMessage.$code)
      assert.equal(resets.length, 1)
      const reset = wire.TouchResetMessage.decode(resets[0]!.message)
      assert.equal(reset.gestureId!.split(':')[1], '2')
    }
    finally {
      await f.close()
    }
  })

  it('retains the highest cleanup fence after the newer Stop dispatches', async function() {
    const f = fixture()
    try {
      await f.dispatch('input.gestureStart', {seq: 0})
      await f.dispatch('input.gestureStop', {seq: 3}, true)
      await f.dispatch('input.gestureStart', {seq: 4})
      await f.dispatch('input.gestureStop', {seq: 7})
      await f.close()
      const resets = f.envelopes().filter(envelope =>
        envelope.type === wire.TouchResetMessage.$code)
      assert.equal(resets.length, 1)
      assert.equal(wire.TouchResetMessage.decode(resets[0]!.message)
        .gestureId!.split(':')[1], '2')
    }
    finally {
      await f.close()
    }
  })

  it('retains the source fence when every Stop has already been sent to the provider',
    async function() {
    const f = fixture()
    try {
      await f.dispatch('input.gestureStart', {seq: 0})
      await f.dispatch('input.gestureStop', {seq: 3})
      await f.dispatch('input.gestureStart', {seq: 4})
      await f.dispatch('input.gestureStop', {seq: 7})
      await f.close()
      const resets = f.envelopes().filter(envelope =>
        envelope.type === wire.TouchResetMessage.$code)
      assert.equal(resets.length, 1)
      const reset = wire.TouchResetMessage.decode(resets[0]!.message)
      assert.equal(reset.gestureId!.split(':')[1], '2')
      assert.equal(reset.cancelThrough, true)
    }
    finally {
      await f.close()
    }
  })

  it('cancels all unfinished gestures in the denied reservation', async function() {
    const f = fixture()
    try {
      await f.dispatch('input.gestureStart', {seq: 0})
      await f.dispatch('input.gestureStart', {seq: 4})
      f.failLoad()
      await new Promise(resolve => setTimeout(resolve, 110))
      await assert.rejects(f.dispatch('input.touchMove', {seq: 5, contact: 0, x: 0.5, y: 0.4}))
      await f.close()
      const resets = f.envelopes().filter(envelope =>
        envelope.type === wire.TouchResetMessage.$code)
        .map(envelope => wire.TouchResetMessage.decode(envelope.message))
      assert.equal(resets.length, 1)
      assert.equal(resets[0]!.gestureId!.split(':')[1], '2')
      assert.equal(resets[0]!.reservationId, 'first')
      assert.equal(resets[0]!.cancel, true)
      assert.equal(resets[0]!.cancelThrough, true)
    }
    finally {
      await f.close()
    }
  })

  it('bounds reservation cleanup contexts and cancels the oldest when full', async function() {
    const f = fixture()
    try {
      for (let count = 0; count < 129; count++) {
        f.owner('context-' + count)
        await f.dispatch('input.gestureStart', {seq: count % 100})
      }
      const resets = () => f.envelopes().filter(envelope =>
        envelope.type === wire.TouchResetMessage.$code)
        .map(envelope => wire.TouchResetMessage.decode(envelope.message))
      assert.equal(resets().length, 1)
      assert.equal(resets()[0]!.gestureId!.split(':')[1], '1')
      assert.equal(resets()[0]!.cancelThrough, true)
      assert.equal(resets()[0]!.reservationId, 'context-0')
      await f.close()
      assert.equal(resets().length, 129)
      assert.equal(new Set(resets().map(reset => reset.gestureId)).size, 129)
      assert.equal(resets().at(-1)!.gestureId!.split(':')[1], '129')
    }
    finally {
      await f.close()
    }
  })

  it('cancels approved input before deferred Socket.IO dispatch', async function() {
    const f = fixture()
    try {
      const start = await f.dispatch('input.gestureStart', {seq: 0}, true)
      const down = await f.dispatch('input.touchDown', {seq: 1, contact: 0, x: 0.5, y: 0.5}, true)
      f.failLoad()
      await new Promise(resolve => setTimeout(resolve, 110))
      await assert.rejects(f.dispatch('input.touchMove', {seq: 2, contact: 0, x: 0.5, y: 0.4}))
      const cancellation = f.envelopes()[0]!
      assert.equal(cancellation.type, wire.TouchResetMessage.$code)
      const reset = wire.TouchResetMessage.decode(cancellation.message)
      start()
      down()
      const started = wire.GestureStartMessage.decode(f.envelopes()[1]!.message)
      assert.equal(reset.gestureId, started.gestureId)
      assert.equal(reset.reservationId, started.reservationId)
      assert.equal(reset.cancel, true)
    }
    finally {
      await f.close()
    }
  })

  it('keeps each pending packet bound to its own authorization snapshot', async function() {
    const f = fixture()
    try {
      const first = await f.dispatch('input.gestureStart', {seq: 0}, true)
      f.owner('replacement')
      const second = await f.dispatch('input.gestureStart', {seq: 0}, true)
      first()
      second()
      const starts = f.envelopes()
        .filter(envelope => envelope.type === wire.GestureStartMessage.$code)
        .map(envelope => wire.GestureStartMessage.decode(envelope.message))
      assert.equal(starts[0]!.reservationId, 'first')
      assert.equal(starts[1]!.reservationId, 'replacement')
      assert.notEqual(starts[0]!.gestureId, starts[1]!.gestureId)
      await f.close()
      const resets = f.envelopes()
        .filter(envelope => envelope.type === wire.TouchResetMessage.$code)
        .map(envelope => wire.TouchResetMessage.decode(envelope.message))
      assert.equal(resets.length, 2)
      assert.deepEqual(new Set(resets.map(reset => reset.reservationId)),
        new Set(['first', 'replacement']))
      assert.ok(resets.every(reset => reset.cancelThrough === true))
    }
    finally {
      await f.close()
    }
  })

  it('retains current cleanup after dispatching an old touch and stop', async function() {
    const f = fixture()
    try {
      await f.dispatch('input.gestureStart', {seq: 0})
      const down = await f.dispatch('input.touchDown', {
        seq: 1, contact: 0, x: 0.5, y: 0.5
      }, true)
      const stop = await f.dispatch('input.gestureStop', {seq: 5}, true)
      await f.dispatch('input.gestureStart', {seq: 6})
      down()
      stop()
      await f.close()

      const envelopes = f.envelopes()
      const starts = envelopes
        .filter(envelope => envelope.type === wire.GestureStartMessage.$code)
        .map(envelope => wire.GestureStartMessage.decode(envelope.message))
      assert.equal(starts.length, 2)
      for (const type of [wire.TouchDownMessage, wire.GestureStopMessage]) {
        const envelope = envelopes.find(item => item.type === type.$code)!
        const packet = type.decode(envelope.message)
        assert.equal(packet.gestureId, starts[0]!.gestureId)
        assert.equal(packet.reservationId, starts[0]!.reservationId)
      }
      const reset = wire.TouchResetMessage.decode(envelopes.at(-1)!.message)
      assert.equal(envelopes.at(-1)!.type, wire.TouchResetMessage.$code)
      assert.equal(reset.gestureId, starts[1]!.gestureId)
      assert.equal(reset.reservationId, starts[1]!.reservationId)
      assert.equal(reset.cancel, true)
    }
    finally {
      await f.close()
    }
  })
})

describe('two-way device commands', function() {
  // Client events carry a response channel in the place of the data
  const send = (f: ReturnType<typeof fixture>, event: string) =>
    f.dispatch(event, 'tx.request' as unknown as object)
  const kick = (f: ReturnType<typeof fixture>) => f.transaction('group.kick', {requirements: {}})
  const sent = (f: ReturnType<typeof fixture>) => f.envelopes().map(({type, message}) =>
    [wire.ReverseMessageType[type], (wire as any)[wire.ReverseMessageType[type]!].decode(message)
      .reservationId])

  it('name the reservation of the user', async function() {
    for (const [email, reservationId] of [['owner@example.test', 'first'], ['bob@test', null]]) {
      const f = fixture()
      f.user.privilege = 'admin'
      device.owner.email = email
      try {
        await send(f, 'device.reboot')
        await send(f, 'connect.start')
        await new Promise(resolve => setImmediate(resolve))
        await send(f, 'connect.stop')
        await kick(f)
        assert.deepEqual(sent(f), [
          ['RebootMessage', reservationId], ['ConnectStartMessage', reservationId]
        , ['ConnectStopMessage', reservationId], ['UngroupMessage', reservationId]
        ])
      }
      finally {
        await f.close()
      }
    }
  })

  it('keep the order of connect.start and connect.stop', async function() {
    const f = fixture()
    const pending: ((keys: string[]) => void)[] = []
    loadKeys = () => new Promise(resolve => pending.push(resolve))
    try {
      await send(f, 'connect.start')
      await send(f, 'connect.stop')
      await send(f, 'connect.start')
      f.owner('second')
      // Read out of order
      pending[1]!([])
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(sent(f), [])
      pending[0]!([])
      await new Promise(resolve => setImmediate(resolve))
      // Each for the session it was sent in
      assert.deepEqual(sent(f), [['ConnectStartMessage', 'first'], ['ConnectStopMessage', 'first']
      , ['ConnectStartMessage', 'first']])
      await send(f, 'connect.stop')
      assert.deepEqual(sent(f).at(-1), ['ConnectStopMessage', 'second'])
    }
    finally {
      loadKeys = async() => []
      await f.close()
    }
  })

  it('delivers the device reply to device.identify', async function() {
    const f = fixture()
    try {
      await f.dispatch('device.identify', 'tx.identify' as unknown as object)
      const sent = f.envelopes()
      assert.equal(sent.length, 1)
      assert.equal(sent[0]!.type, wire.PhysicalIdentifyMessage.$code)
      f.publish('tx.identify', wireutil.reply('PHONE').okay())
      const done = f.emitted.filter(args => args[0] === 'tx.done')
      assert.equal(done.length, 1)
      assert.equal(done[0]![1], 'tx.identify')
      assert.equal((done[0]![2] as {success: boolean}).success, true)
    }
    finally {
      await f.close()
    }
  })
})
