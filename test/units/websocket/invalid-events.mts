import EventEmitter from 'node:events'
import {once} from 'node:events'
import http from 'node:http'
import type {AddressInfo} from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'

import type {WebsocketOptions} from '../../../lib/types/units-websocket.js'
import wire from '../../../lib/wire/index.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'
import {unhandledRejections} from '../../helpers/unhandled-rejections.mts'

type Listener = (...args: unknown[]) => void

let connect: (socket: unknown) => void, websocket: (options: WebsocketOptions) => void
const push = sinon.stub()
const sockets: EventEmitter[] = []
const subscribe = sinon.stub()
const mocks = [
  mockModule(new URL(import.meta.resolve('socket.io')), {Server: class {
    use() {}
    on(event: string, callback: typeof connect) {
      connect = callback
    }
  }})
, mockModule(new URL('../../../lib/util/zmqutil.js', import.meta.url), {default: {
    socket() {
      const socket = Object.assign(new EventEmitter(), {subscribe, unsubscribe() {}, send: push})
      sockets.push(socket)
      return socket
    }
  }})
, mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: {}})
, mockModule(new URL('../../../lib/util/adbutil.js', import.meta.url), {default: () => ({})})
, mockModule(new URL('../../../lib/util/lifecycle.js', import.meta.url)
  , {default: {observe() {}}})
]
try {
  websocket = (await importFresh(new URL('../../../lib/units/websocket/index.js'
  , import.meta.url))).default
}
finally {
  mocks.forEach(restore => restore())
}

describe('websocket events with invalid data', function() {
  const listeners = new Map<string, Listener>()
  const emitted: unknown[][] = []
  const emit = sinon.stub()
  let storage: http.Server, uploads: unknown[][]

  before(async function() {
    storage = http.createServer(async function(req, res) {
      uploads.push([req.method, req.url, Buffer.concat(await req.toArray()).toString()])
      res.end('{}')
    }).listen(0, '127.0.0.1')
    await once(storage, 'listening')
  })

  after(function() {
    storage.close()
  })

  function start(storageUrl: string) {
    push.reset()
    emit.reset()
    emit.callsFake((...args) => emitted.push(args))
    uploads = []
    subscribe.reset()
    listeners.clear()
    sockets.length = 0
    const createServer = sinon.stub(http, 'createServer')
      .returns({listen() {}} as unknown as http.Server)
    try {
      websocket({port: 0, secret: 'secret', ssid: 'ssid', storageUrl
      , endpoints: {push: [], sub: []}})
    }
    finally {
      createServer.restore()
    }
    const socket = {
      request: {ip: '127.0.0.1', user: {email: 'me@example.test', name: 'Me', group: 'my-group'
      , privilege: 'user', groups: {subscribed: ['shared']}}}
    , handshake: {query: {}}
    , use() {}
    , emit
    , disconnect() {}
    , removeAllListeners: () => listeners.clear()
    , on(event: string, listener: Listener) {
        listeners.set(event, listener)
        return socket
      }
    }
    connect(socket)
    emitted.length = 0
    emit.resetHistory()
  }

  beforeEach(function() {
    start('http://127.0.0.1:' + (storage.address() as AddressInfo).port + '/')
  })

  it('should not reach the process', async function() {
    // Uploads start a request, whatever the data
    const events = [...listeners.keys()].filter(event =>
      !['disconnect', 'storage.upload'].includes(event))
    expect(events).to.have.length.above(60).and.include('error')
    expect(await unhandledRejections(async function() {
      for (const event of events) {
        for (const args of [[], [null], [null, null, null], [{}, {}, {}], [1, 2, 3]]) {
          expect(() => listeners.get(event)!(...args), event).not.to.throw()
        }
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    })).to.eql([])
  })

  it('should not send an acknowledgement callback back to the client', function() {
    emitted.length = 0
    listeners.get('tx.punch')!(() => {})
    listeners.get('tx.punch')!('tx.1', () => {})
    expect(emitted.flat().filter(arg => typeof arg === 'function')).to.eql([])
    expect(emitted).to.deep.include(['tx.punch', 'tx.1'])
  })

  it('should not subscribe to a channel that is not a string', function() {
    subscribe.reset()
    listeners.get('sd.status')!('channel', {})
    listeners.get('sd.status')!('channel', 1)
    expect(subscribe.callCount).to.equal(0)
  })

  it('should not pass on messages for a channel that nobody joined', function() {
    // An emitter throws for this name when it has no listener
    expect(() => sockets[1]!.emit('message', Buffer.from('error'), Buffer.from('')))
      .not.to.throw()
  })

  it('should survive a request that is rejected after the client left', async function() {
    listeners.get('disconnect')!()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect([...listeners.keys()]).to.eql(['error'])
    expect(() => listeners.get('error')!(new Error('Device access denied'))).not.to.throw()
  })

  it('should pass an upload on to the storage', async function() {
    await listeners.get('storage.upload')!('channel', 'tx.1', {url: 'http://apk.test/'})
    expect(uploads).to.eql([['POST', '/api/v1/resources?channel=tx.1'
    , '{"url":"http://apk.test/"}']])
    expect(emitted).to.eql([])
  })

  describe('when the storage does not answer', function() {
    beforeEach(function() {
      // Nothing listens on this port
      start('http://127.0.0.1:1/')
    })

    it('should cancel the upload', async function() {
      await listeners.get('storage.upload')!('channel', 'tx.1', {url: 'http://apk.test/'})
      expect(emitted).to.eql([['tx.cancel', 'tx.1', {success: false, data: 'fail_upload'}]])
    })

    it('should survive a response channel that cannot be sent', async function() {
      // As socket.io does for data that is nested too deeply
      emit.throws(new RangeError('Maximum call stack size exceeded'))
      expect(await unhandledRejections(async function() {
        listeners.get('storage.upload')!('channel', [], {url: 'http://apk.test/'})
        await new Promise(resolve => setTimeout(resolve, 50))
      })).to.eql([])
      expect(emit.callCount).to.equal(1)
    })
  })

  it('should leave the next event working', function() {
    listeners.get('input.type')!('channel', null)
    expect(push.callCount).to.equal(0)
    listeners.get('input.type')!('channel', {text: 'hi'})
    expect(push.callCount).to.equal(1)
    const envelope = wire.Envelope.decode(push.firstCall.args[0][1])
    expect(wire.TypeMessage.decode(envelope.message).text).to.equal('hi')
  })
})
