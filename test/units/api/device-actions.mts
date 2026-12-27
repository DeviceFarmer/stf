import assert from 'node:assert/strict'
import {EventEmitter, getEventListeners} from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import {createRequire} from 'node:module'
import type {AddressInfo} from 'node:net'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'
import express from 'express'
import sinon from 'sinon'

import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

const require = createRequire(import.meta.url)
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
    (globalThis as Record<symbol, unknown>)[key] = {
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
      require('autodesk-forks-swagger-express-mw').create({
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
    app.use((req, _res, next) => {
      Object.assign(req, {user, options: {channelRouter, push, sub, storageUrl}})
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
})
