import assert from 'node:assert/strict'
import {EventEmitter, getEventListeners} from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'
// Loaded here, as it takes longer than a test may on a busy machine
import swaggerExpress from 'autodesk-forks-swagger-express-mw'
import express from 'express'
import sinon from 'sinon'

import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import {numbered} from '../../../lib/wire/ordered.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

const apiRoot = new URL('../../../lib/units/api/', import.meta.url)

const alice = {email: 'alice@example.test', name: 'Alice', privilege: 'user', group: 'alice'
  , groups: {subscribed: ['group']}}
const bob = {...alice, email: 'bob@example.test', name: 'Bob', group: 'bob'}
const admin = {...bob, email: 'admin@example.test', privilege: 'admin'}
const stranger = {...alice, groups: {subscribed: []}}

const jpeg = Buffer.from('ffd8ffe000104a464946ff80c3280a', 'hex')
const png = Buffer.from('89504e470d0a1a0affc328', 'hex')

let rows: Record<string, unknown>[] = []
const loadDevice = sinon.spy(async(groups: string[], serial: string) => ({
  toArray: async() => structuredClone(rows.filter(row => row.serial === serial &&
    groups.includes((row.group as {id: string}).id)))
}))

const mocks = [
  mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: {loadDevice}})
, mockModule(new URL('../../../lib/util/adbutil.js', import.meta.url), {default: () => ({})})
, mockModule(new URL('../../../lib/util/lockutil.js', import.meta.url), {default: {}})
]
let controller: Record<string, unknown>
try {
  const userUrl = new URL('controllers/user.js', apiRoot)
  mocks.push(mockModule(userUrl, await importFresh(userUrl)))
  controller = await importFresh(new URL('controllers/device-actions.js', apiRoot))
}
finally {
  mocks.forEach(restore => restore())
}

// With the real swagger file and middleware, as they check the input and must let pictures through
describe('device actions API', function() {
  const key = Symbol.for('stf.test.deviceActionsApi')
  const channelRouter = new EventEmitter()
  const subscriptions = new Set<string>()
  let dir: string
  , base: string
  , storageUrlOfTest: string
  , storageUrl: string | undefined
  , onSent: (reply: (message: wireutil.Message) => void) => void
  , onRead: (req: http.IncomingMessage, res: http.ServerResponse) => void
  let user = alice
  let stopping = new AbortController()
  let shimmed = false
  let sent: {channel: string, envelope: ReturnType<typeof wire.Envelope.decode>}[] = []
  let read: string[] = []
  const servers: http.Server[] = []

  const listen = async(handler: http.RequestListener) => {
    const server = http.createServer(handler)
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  }

  const publish = (message: wireutil.Message, channel: string = wireutil.global) =>
    channelRouter.emit(channel, Buffer.from(channel), wireutil.envelope(message))

  before(async function() {
    this.timeout(30000)
    ;(globalThis as Record<symbol, unknown>)[key] = {
      controller
    , securityHandlers: {accessTokenAuth: (_req: unknown, _res: unknown, next: () => void) =>
        next()}
    }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-device-actions-'))
    for (const sub of ['config', 'controllers', 'helpers']) {
      fs.mkdirSync(path.join(dir, sub))
    }
    fs.copyFileSync(new URL('config/default.yaml', apiRoot)
      , path.join(dir, 'config', 'default.yaml'))
    const shim = (name: string) => 'module.exports = globalThis[Symbol.for(' +
      JSON.stringify(key.description) + ')].' + name + '\n'
    fs.writeFileSync(path.join(dir, 'controllers', 'device-actions.js'), shim('controller'))
    fs.writeFileSync(path.join(dir, 'helpers', 'securityHandlers.js'), shim('securityHandlers'))
    shimmed = !('isError' in util)
    if (shimmed) {
      Object.assign(util, {isError: (value: unknown) => value instanceof Error})
    }
    const mw = await new Promise<any>((resolve, reject) => {
      swaggerExpress.create({
        appRoot: dir, swaggerFile: new URL('swagger/api_v1.yaml', apiRoot).pathname
      }, (err: Error | undefined, created: unknown) => err ? reject(err) : resolve(created))
    })
    const app = express()
    const push = {send([channel, data]: [string, Buffer]) {
      const envelope = wire.Envelope.decode(data)
      sent.push({channel, envelope})
      onSent(message => {
        // ZeroMQ only delivers what was subscribed to
        if (subscriptions.has(envelope.channel!)) {
          publish(message, envelope.channel!)
        }
      })
    }}
    const sub = {subscribe: (channel: string) => subscriptions.add(channel)
      , unsubscribe: (channel: string) => subscriptions.delete(channel)}
    const commands = numbered(push)
    app.use((req, _res, next) => {
      Object.assign(req, {user, options: {channelRouter, push, commands, sub, storageUrl
        , stopping: stopping.signal}})
      next()
    })
    mw.register(app)
    base = await listen(app) + 'api/v1/user/devices/'
    storageUrlOfTest = await listen((req, res) => {
      read.push(req.url!)
      onRead(req, res)
    })
  })

  after(async function() {
    this.timeout(30000)
    for (const server of servers) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    fs.rmSync(dir, {recursive: true, force: true})
    delete (globalThis as Record<symbol, unknown>)[key]
    if (shimmed) {
      delete (util as {isError?: unknown}).isError
    }
  })

  beforeEach(function() {
    user = alice
    stopping = new AbortController()
    storageUrl = storageUrlOfTest
    sent = []
    read = []
    rows = [{serial: 'phone', platform: 'Android', channel: 'runtime', present: true, ready: true
      , status: 3, usage: 'automation', group: {id: 'group'}
      , owner: {email: alice.email, name: alice.name, group: alice.group, reservationId: 'one'}
      , display: {width: 1080, height: 2400, rotation: 0}}]
    onSent = () => {}
    onRead = (_req, res) => res.end(jpeg)
  })

  afterEach(function() {
    assert.deepEqual([...subscriptions], [])
    assert.deepEqual(channelRouter.eventNames(), [])
    assert.deepEqual(getEventListeners(stopping.signal, 'abort'), [])
  })

  const done = (success: boolean, data: string, body?: object, source = 'phone') =>
    new wire.TransactionDoneMessage(source, 0, success, data, body ? JSON.stringify(body) : null)

  async function until(check: () => boolean) {
    for (let i = 0; i < 500 && !check(); ++i) {
      await new Promise(resolve => setTimeout(resolve, 2))
    }
    assert.ok(check(), 'Expected request to progress')
  }

  async function refused(pathOfCall: string, status: number, description: RegExp
  , init?: RequestInit) {
    const response = await fetch(base + pathOfCall, init)
    const body = await response.json() as {success: boolean, description: string}
    assert.equal(response.status, status, JSON.stringify(body))
    assert.equal(body.success, false)
    assert.match(body.description, description)
  }

  describe('screenshot', function() {
    const stored = done(true, 'success', {href: '/s/image/a1-b2/phone.jpg'})

    beforeEach(function() {
      onSent = reply => reply(stored)
    })

    it('keeps no signal in memory after the answer', async function() {
      const any = sinon.spy(AbortSignal, 'any')
      try {
        await (await fetch(base + 'phone/screenshot')).arrayBuffer()
        assert.ok(any.called)
        assert.deepEqual(getEventListeners(any.firstCall.returnValue, 'abort'), [])
      }
      finally {
        any.restore()
      }
    })

    it('returns the picture itself, byte by byte', async function() {
      const response = await fetch(base + 'phone/screenshot')
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'image/jpeg')
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpeg)
      assert.deepEqual(sent.map(({channel, envelope}) => [channel, envelope.type]), [
        ['runtime', wire.ScreenCaptureMessage.$code]
      ])
      assert.deepEqual(loadDevice.lastCall.args, [['group'], 'phone'])
      // The storage unit itself has no /s/image
      assert.deepEqual(read, ['/s/blob/a1-b2/screenshot'])
    })

    it('returns the PNG of an iPhone', async function() {
      Object.assign(rows[0]!, {platform: 'iOS', usage: null})
      onRead = (_req, res) => res.end(png)
      const response = await fetch(base + 'phone/screenshot')
      assert.equal(response.headers.get('content-type'), 'image/png')
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
    })

    it('needs the device', async function() {
      user = bob
      await refused('phone/screenshot', 403, /not owned/)
      user = stranger
      await refused('phone/screenshot', 404, /not found/)
      user = alice
      await refused('other/screenshot', 404, /not found/)
      rows[0]!.owner = null
      await refused('phone/screenshot', 403, /not owned/)
      assert.deepEqual(sent, [])
    })

    it('lets an administrator use the device of somebody else', async function() {
      user = admin
      assert.equal((await fetch(base + 'phone/screenshot?reservationId=one')).status, 200)
    })

    it('checks the reservation if there is one in the request', async function() {
      await refused('phone/screenshot?reservationId=two', 409, /reservation changed/)
      assert.deepEqual(sent, [])
      assert.equal((await fetch(base + 'phone/screenshot?reservationId=one')).status, 200)
    })

    it('is refused on a coordinator lease and on an iPhone in automation', async function() {
      rows[0]!.automationLeaseId = 'lease'
      await refused('phone/screenshot', 409, /coordinator lease/)
      Object.assign(rows[0]!, {automationLeaseId: null, platform: 'iOS'})
      await refused('phone/screenshot', 409, /usage "manual"/)
      assert.deepEqual(sent, [])
    })

    it('tells what the device reported', async function() {
      onSent = reply => {
        reply(done(true, 'success', {href: '/s/image/c3'}, 'other'))
        reply(done(false, 'Empty screenshot; possibly secure screen?'))
      }
      await refused('phone/screenshot', 500, /could not take the screenshot: Empty screenshot/)
      assert.deepEqual(read, [])
    })

    it('does not read other addresses', async function() {
      for (const href of ['/s/image/..%2fx/y', '/s/blob/a1/x', 'http://other/s/image/a1/x', null]) {
        onSent = reply => reply(done(true, 'success', {href}))
        await refused('phone/screenshot', 500, /Internal Server Error/)
      }
      assert.deepEqual(read, [])
    })

    it('needs a storage that sends a picture of reasonable size', async function() {
      onRead = (_req, res) => res.writeHead(404).end()
      await refused('phone/screenshot', 500, /storage did not send the screenshot/)
      onRead = (_req, res) => res.end('<html>')
      await refused('phone/screenshot', 500, /did not send a picture/)
      onRead = (_req, res) => res.end(Buffer.alloc(20 * 1024 * 1024 + 1, 0xff))
      await refused('phone/screenshot', 500, /storage did not send the screenshot/)
      storageUrl = undefined
      sent = []
      await refused('phone/screenshot', 501, /--storage-url/)
      assert.deepEqual(sent, [])
    })

    it('keeps the picture from the previous user', async function() {
      onRead = (_req, res) => {
        rows[0]!.owner = {email: bob.email, group: bob.group, reservationId: 'two'}
        res.end(jpeg)
      }
      await refused('phone/screenshot', 409, /reservation changed/)
      // Also when the previous user has it again
      onRead = (_req, res) => {
        rows[0]!.owner = {email: alice.email, group: alice.group, reservationId: 'three'}
        res.end(jpeg)
      }
      rows[0]!.owner = {email: alice.email, group: alice.group, reservationId: 'one'}
      await refused('phone/screenshot', 409, /reservation changed/)
    })

    const leave = (reservationId: string, reason: string) => new wire.LeaveGroupMessage('phone'
      , new wire.OwnerMessage(alice.email, alice.name, alice.group, reservationId), reason)
    const answersAtOnce = (message: wireutil.Message, status: number, description: RegExp) =>
      async function() {
        onSent = () => {}
        const answer = refused('phone/screenshot', status, description)
        await until(() => sent.length === 1)
        publish(new wire.DeviceAbsentMessage('other'))
        publish(leave('zero', 'ungroup_request'))
        assert.equal(subscriptions.size, 1)
        publish(message)
        await answer
      }
    it('answers at once when the device goes away', answersAtOnce(
      new wire.DeviceAbsentMessage('phone'), 504, /went away/))
    it('answers at once when the device has a new worker', answersAtOnce(
      new wire.DeviceReadyMessage('phone', 'runtime-two'), 504, /went away/))
    it('answers at once when the device leaves as it goes away', answersAtOnce(
      leave('one', 'device_absent'), 504, /went away/))
    it('answers at once when the device is released', answersAtOnce(
      leave('one', 'ungroup_request'), 409, /reservation changed/))

    it('answers when the device does not', async function() {
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true
      })
      try {
        onSent = () => setImmediate(() => clock.tick(60000))
        await refused('phone/screenshot', 504, /not responding/)
      }
      finally {
        clock.restore()
      }
    })

    it('answers when the unit stops, also while it reads the picture', async function() {
      onSent = () => stopping.abort()
      await refused('phone/screenshot', 503, /is stopping/)
      stopping = new AbortController()
      onSent = reply => reply(stored)
      onRead = () => stopping.abort()
      await refused('phone/screenshot', 503, /is stopping/)
    })

    it('stops waiting when the requester goes away', async function() {
      onSent = () => {}
      const leaving = new AbortController()
      const request = fetch(base + 'phone/screenshot', {signal: leaving.signal})
      await until(() => sent.length === 1)
      leaving.abort()
      await assert.rejects(request)
      await until(() => subscriptions.size === 0)
    })
  })

  describe('input', function() {
    const post = (name: string, body: unknown, init?: RequestInit) =>
      fetch(base + 'phone/input/' + name, {method: 'POST'
        , headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), ...init})
    const rejected = async(name: string, body: unknown, status: number, answer: RegExp) => {
      const response = await post(name, body)
      const text = await response.text()
      assert.equal(response.status, status, text)
      assert.match(text, answer)
    }
    const accepted = async(name: string, body: unknown, description: string) => {
      const response = await post(name, body)
      assert.deepEqual([response.status, await response.json()]
        , [200, {success: true, description}])
    }
    const messages = () => sent.map(({envelope}) => {
      const name = wire.ReverseMessageType[envelope.type]!
      return {name, ...(wire as any)[name].decode(envelope.message)}
    })
    const names = () => messages().map(({name}) => name.replace('Message', ''))

    describe('touch', function() {
      it('taps with one numbered gesture of the reservation', async function() {
        await accepted('tap', {x: 0, y: 2399.7}, 'Tap sent')
        const all = messages()
        assert.deepEqual(names(), ['GestureStart', 'TouchDown', 'TouchCommit', 'TouchUp'
          , 'TouchCommit', 'GestureStop'])
        assert.deepEqual(all.map(({seq}) => seq), [0, 1, 2, 3, 4, 5])
        assert.deepEqual([...new Set(sent.map(({channel}) => channel))], ['runtime'])
        assert.deepEqual([...new Set(all.map(({reservationId}) => reservationId))], ['one'])
        assert.equal(new Set(all.map(({gestureId}) => gestureId)).size, 1)
        assert.deepEqual([all[0].displayWidth, all[0].displayHeight], [1080, 2400])
        assert.match(all[0].gestureId, /^[a-f\d-]{36}:\d+:\d{13}$/)
      })

      const natural = (rotation: number, size: number[], x: number, y: number) =>
        it(`takes pixels of the screenshot at a rotation of ${rotation}`, async function() {
          rows[0]!.display = {width: 1080, height: 2400, rotation}
          await accepted('tap', {x: 270, y: 600}, 'Tap sent')
          const down = messages()[1]
          assert.ok(Math.abs(down.x - x) < 1e-6 && Math.abs(down.y - y) < 1e-6
            , JSON.stringify([down.x, down.y, x, y]))
          sent = []
          await rejected('tap', {x: size[0], y: 0}, 400, new RegExp(`now ${size.join('x')} `))
          await rejected('swipe', {from: {x: 0, y: 0}, to: {x: 0, y: size[1]}}, 400, /outside/)
          assert.deepEqual(sent, [])
        })
      natural(0, [1080, 2400], 270.5 / 1080, 600.5 / 2400)
      natural(90, [2400, 1080], 1 - 600.5 / 1080, 270.5 / 2400)
      natural(180, [1080, 2400], 1 - 270.5 / 1080, 1 - 600.5 / 2400)
      natural(270, [2400, 1080], 600.5 / 1080, 1 - 270.5 / 2400)

      it('moves evenly and lifts the finger at the end', async function() {
        await accepted('swipe', {from: {x: 0, y: 0}, to: {x: 1079, y: 0}, duration: 100}
          , 'Swipe sent')
        const moves = messages().filter(({name}) => name === 'TouchMoveMessage')
        const xs = moves.map(({x}) => x)
        assert.ok(moves.length >= 2, String(moves.length))
        assert.deepEqual(xs, [...xs].sort((a: number, b: number) => a - b))
        assert.ok(Math.abs(xs.at(-1) - 1079.5 / 1080) < 1e-6)
        assert.deepEqual(names().slice(-3), ['TouchUp', 'TouchCommit', 'GestureStop'])
        assert.deepEqual(messages().map(({seq}) => seq), messages().map((_m, i) => i % 100))
      })

      it('reaches the end although time passes between any two steps', async function() {
        let time = 0
        const now = sinon.stub(performance, 'now').callsFake(() => time += 40)
        try {
          await accepted('swipe', {from: {x: 0, y: 0}, to: {x: 1079, y: 0}, duration: 100}
            , 'Swipe sent')
        }
        finally {
          now.restore()
        }
        const last = messages().filter(({name}) => name === 'TouchMoveMessage').at(-1)
        assert.ok(Math.abs(last.x - 1079.5 / 1080) < 1e-6, String(last.x))
      })

      it('holds a long press in one place', async function() {
        const start = performance.now()
        await accepted('tap', {x: 5, y: 5, duration: 60}, 'Tap sent')
        assert.ok(performance.now() - start >= 59)
        assert.ok(!names().includes('TouchMove'))
      })

      // The device lifts the finger when it hears nothing for that long
      it('keeps sending while the finger rests', async function() {
        this.timeout(5000)
        await accepted('tap', {x: 5, y: 5, duration: 1200}, 'Tap sent')
        assert.equal(messages()[0].idleTimeoutMs, 3000)
        const resting = names().slice(2, names().indexOf('TouchUp'))
        assert.deepEqual([...new Set(resting)], ['TouchCommit'])
        assert.ok(resting.length >= 3, String(resting.length))
        assert.deepEqual(messages().map(({seq}) => seq), messages().map((_m, i) => i))
      })

      const long = {from: {x: 0, y: 0}, to: {x: 500, y: 0}, duration: 5000}
      async function cancelled(end: () => void) {
        await until(() => names().includes('TouchMove'))
        end()
        const {gestureId} = messages()[0]
        const last = messages().at(-1)
        // Sent before anything else can run, as the unit may stop
        assert.deepEqual([last.name, last.cancel, last.gestureId, last.reservationId]
          , ['TouchResetMessage', true, gestureId, 'one'])
      }

      it('lifts the finger when the unit stops', async function() {
        const answer = rejected('swipe', long, 503, /is stopping/)
        await cancelled(() => stopping.abort())
        const count = sent.length
        await answer
        await rejected('tap', {x: 1, y: 1}, 503, /is stopping/)
        assert.equal(sent.length, count)
      })

      it('lifts the finger when the device is released or goes away', async function() {
        const owner = new wire.OwnerMessage(alice.email, alice.name, alice.group, 'one')
        let answer = rejected('swipe', long, 409, /reservation changed/)
        await cancelled(() => publish(new wire.LeaveGroupMessage('phone', owner, 'ungroup')))
        await answer
        sent = []
        answer = rejected('swipe', long, 504, /went away/)
        await cancelled(() => publish(new wire.DeviceAbsentMessage('phone')))
        await answer
      })

      it('lifts the finger when the requester goes away', async function() {
        const leaving = new AbortController()
        const request = post('swipe', long, {signal: leaving.signal})
        await until(() => names().includes('TouchMove'))
        leaving.abort()
        await assert.rejects(request)
        await until(() => names().at(-1) === 'TouchReset')
        // The next one can start
        await accepted('tap', {x: 1, y: 1}, 'Tap sent')
      })

      it('runs one touch at a time', async function() {
        const first = post('swipe', {...long, duration: 200})
        await until(() => sent.length > 0)
        await rejected('tap', {x: 1, y: 1}, 409, /still running/)
        assert.equal((await first).status, 200)
        await accepted('tap', {x: 1, y: 1}, 'Tap sent')
        assert.equal(names().filter(name => name === 'GestureStart').length, 2)
      })

      it('is only for iPhones that take touches without a screen session', async function() {
        Object.assign(rows[0]!, {platform: 'iOS', usage: 'manual', version: '27.0', ios: {}})
        await rejected('tap', {x: 1, y: 1}, 501, /from the STF page/)
        assert.deepEqual(sent, [])
        rows[0]!.ios = {screen: 'mjpeg'}
        await accepted('tap', {x: 1, y: 1}, 'Tap sent')
        Object.assign(rows[0]!, {version: '26.1', ios: null})
        await accepted('tap', {x: 1, y: 1}, 'Tap sent')
      })

      it('needs valid points and durations', async function() {
        for (const [name, body] of [
          ['tap', {}], ['tap', {x: 1}], ['tap', {x: '1', y: 1}], ['tap', {x: -1, y: 1}]
        , ['tap', {x: 1, y: 1, duration: 5001}], ['tap', {x: 1, y: 1, more: 1}]
        , ['swipe', {from: {x: 1, y: 1}}], ['swipe', {from: {x: 1, y: 1}, to: {x: 1}}]
        , ['swipe', {from: {x: 1, y: 1}, to: {x: 1, y: 2}, duration: 49}]
        ] as [string, unknown][]) {
          await rejected(name, body, 400, /Validation errors/)
        }
        rows[0]!.display = null
        await rejected('tap', {x: 1, y: 1}, 500, /size of the screen/)
        assert.deepEqual(sent, [])
      })
    })

    it('sends text and keys in order, for this reservation only', async function() {
      await accepted('text', {text: 'a b\n\t~'}, 'Text sent')
      await accepted('key', {key: 'enter'}, 'Key sent')
      assert.deepEqual(messages().map(({name, text, key, reservationId}) =>
        [name, text ?? key, reservationId])
      , [['TypeMessage', 'a b\n\t~', 'one'], ['KeyPressMessage', 'enter', 'one']])
      const [first, second] = sent.map(({envelope}) => envelope)
      assert.equal(first!.orderId, second!.orderId)
      assert.equal(second!.orderSeq, first!.orderSeq! + 1)
    })

    it('knows what a phone can type and press', async function() {
      await rejected('text', {text: 'ż'}, 400, /ASCII/)
      await rejected('key', {key: 'camera'}, 400, /Validation errors/)
      Object.assign(rows[0]!, {platform: 'iOS', usage: 'manual'})
      await rejected('key', {key: 'back'}, 501, /home, del, enter/)
      assert.deepEqual(sent, [])
      await accepted('text', {text: 'ż'}, 'Text sent')
      await accepted('key', {key: 'home'}, 'Key sent')
    })

    it('needs the device and its reservation', async function() {
      for (const [name, body] of [['tap', {x: 1, y: 1}], ['text', {text: 'a'}], ['key'
        , {key: 'home'}], ['swipe', {from: {x: 1, y: 1}, to: {x: 1, y: 2}}]] as const) {
        user = bob
        await rejected(name, body, 403, /not owned/)
        user = alice
        await rejected(name + '?reservationId=two', body, 409, /reservation changed/)
        Object.assign(rows[0]!, {platform: 'iOS'})
        await rejected(name, body, 409, /reserved for automation/)
        Object.assign(rows[0]!, {platform: 'Android'})
      }
      assert.deepEqual(sent, [])
    })

    it('never logs the text', async function() {
      const written: string[] = []
      const spies = [process.stdout, process.stderr].map(stream => {
        const write = stream.write
        stream.write = ((...args: Parameters<typeof write>) => {
          written.push(String(args[0]))
          return write.apply(stream, args)
        }) as typeof write
        return () => {
          stream.write = write
        }
      })
      const text = 'hunter2'
      try {
        assert.equal((await post('text', {text})).status, 200)
        assert.equal((await post('text', {text: text + 'ż'})).status, 400)
        assert.equal((await post('text', {text: text.repeat(1000)})).status, 400)
        assert.equal((await post('text', {text, more: text})).status, 400)
        assert.equal((await post('key', {key: text})).status, 400)
        assert.equal((await post('text', null, {body: `{"text": "${text}`})).status, 400)
        assert.equal((await post('text', null, {body: `${text} {`})).status, 400)
        assert.equal((await post('text', {text: text.repeat(20000)})).status, 413)
        const headers = {'Content-Type': 'text/plain'}
        assert.equal((await post('text', null, {body: text, headers})).status, 400)
        onSent = () => {
          throw new Error('Not sent')
        }
        assert.equal((await post('text', {text})).status, 500)
      }
      finally {
        spies.forEach(restore => restore())
      }
      assert.ok(written.some(line => line.includes('Not sent')))
      assert.deepEqual(written.filter(line => line.includes('hunter')), [])
    })
  })

  describe('UI tree', function() {
    const xml = '<?xml version="1.0"?><hierarchy rotation="1"><node text="Say &quot;hi&quot; ż" ' +
      'class="android.widget.Button" clickable="true" bounds="[100,20][300,80]" /></hierarchy>\r\n'
    const part = (seq: number, data: string, source = 'phone') =>
      new wire.TransactionProgressMessage({source, seq, data})
    const end = (seq: number, success = true) =>
      new wire.TransactionDoneMessage('phone', seq, success, success ? null : 'No shell', null)
    const tree = {success: true, description: 'UI tree', screen: {width: 2400, height: 1080}
      , elements: [{type: 'android.widget.Button', text: 'Say "hi" ż', clickable: true
        , bounds: {x: 100, y: 20, width: 200, height: 60}}]
      , truncated: false}

    it('puts the output of the device together, in any order', async function() {
      onSent = reply => {
        reply(end(3))
        reply(part(1, xml.slice(10, 90)))
        reply(part(1, 'noise', 'other'))
        reply(part(2, xml.slice(90)))
        reply(part(0, xml.slice(0, 10)))
      }
      const response = await fetch(base + 'phone/uiTree?reservationId=one')
      assert.deepEqual([response.status, await response.json()], [200, tree])
      assert.equal(response.headers.get('cache-control'), 'no-store')
      const {command} = wire.ShellCommandMessage.decode(sent[0]!.envelope.message)
      const file = /; uiautomator dump (\S+) /.exec(command)![1]!
      assert.ok(command.endsWith(`; rm -f ${file}`))
      assert.ok(command.startsWith(`trap 'rm -f ${file}' HUP; `))
    })

    it('fails on an incomplete, failed or endless dump', async function() {
      onSent = reply => reply(end(0))
      await refused('phone/uiTree', 500, /Try again/)
      onSent = reply => [part(0, xml.slice(0, 80)), end(1)].forEach(reply)
      await refused('phone/uiTree', 500, /Try again/)
      onSent = reply => reply(end(1, false))
      await refused('phone/uiTree', 500, /No shell/)
      onSent = reply => {
        for (let i = 0; i < 6; ++i) {
          reply(part(i, 'x'.repeat(1024 * 1024)))
        }
      }
      await refused('phone/uiTree', 500, /too much/)
    })

    it('tells when the device was released before it could answer', async function() {
      for (const message of ['The device was released', 'Device session changed']) {
        onSent = reply => reply(done(false, message))
        await refused('phone/uiTree', 409, /reservation changed/)
      }
    })

    it('keeps the screen from the previous user', async function() {
      onSent = reply => {
        rows[0]!.owner = {email: alice.email, group: alice.group, reservationId: 'two'}
        reply(part(0, xml))
        reply(end(1))
      }
      await refused('phone/uiTree', 409, /reservation changed/)
      user = bob
      await refused('phone/uiTree', 403, /not owned/)
    })

    it('asks only those iPhones that can answer', async function() {
      Object.assign(rows[0]!, {platform: 'iOS', usage: 'manual', ios: {}})
      await refused('phone/uiTree', 501, /cannot be inspected/)
      assert.equal(sent.length, 0)
      rows[0]!.ios = {inspectable: true}
      onSent = reply => reply(done(true, 'success', {source: '<AppiumAUT>' +
        '<XCUIElementTypeApplication name="App" x="0" y="0" width="360" height="800" ' +
        'visible="true"/></AppiumAUT>'}))
      const response = await fetch(base + 'phone/uiTree')
      assert.deepEqual((await response.json() as {elements: unknown[]}).elements, [{
        type: 'XCUIElementTypeApplication', id: 'App'
      , bounds: {x: 0, y: 0, width: 1080, height: 2400}
      }])
      assert.deepEqual(sent.map(({envelope}) => envelope.type), [wire.IosSourceMessage.$code])
    })
  })
})
