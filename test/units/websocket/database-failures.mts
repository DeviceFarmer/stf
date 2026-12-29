import EventEmitter from 'node:events'
import http from 'node:http'

import {expect} from 'chai'
import sinon from 'sinon'

import logger from '../../../lib/util/logger.js'
import type {WebsocketOptions} from '../../../lib/types/units-websocket.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'
import {unhandledRejections} from '../../helpers/unhandled-rejections.mts'

type Listener = (data?: object) => void

let connect: (socket: unknown) => void, websocket: (options: WebsocketOptions) => void
const push = sinon.stub()
const broadcast = sinon.stub()
const dbapi: Record<string, unknown> = {}
const mocks = [
  mockModule(new URL(import.meta.resolve('socket.io')), {Server: class {
    use() {}
    emit(...args: unknown[]) {
      broadcast(...args)
    }
    on(event: string, callback: typeof connect) {
      connect = callback
    }
  }})
, mockModule(new URL('../../../lib/util/zmqutil.js', import.meta.url), {default: {
    socket: () => Object.assign(new EventEmitter(), {subscribe() {}, unsubscribe() {}, send: push})
  }})
, mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: dbapi})
, mockModule(new URL('../../../lib/util/adbutil.js', import.meta.url), {default: () => ({util: {
    parsePublicKey: async() => ({fingerprint: 'fp'})
  }})})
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

const fail = async() => {
  throw new Error('db is down')
}
// How RethinkDB answers when it could not write a row
const reported = {errors: 1, replaced: 0, first_error: 'db is down'}

describe('websocket when the database fails', function() {
  const errors: string[] = []

  function collectErrors(entry: {priority: number, message: string}) {
    if (entry.priority === logger.Level.ERROR) {
      errors.push(entry.message.split('\n')[0]!)
    }
  }

  beforeEach(function() {
    Object.keys(dbapi).forEach(name => delete dbapi[name])
    dbapi.DuplicateSecondaryIndexError = class extends Error {}
    dbapi.lookupUsersByAdbKey = async() => ({toArray: async() => []})
    push.reset()
    broadcast.reset()
    errors.length = 0
    logger.on('entry', collectErrors)
  })

  afterEach(function() {
    logger.removeListener('entry', collectErrors)
  })

  // Sends an event as a connected user and returns the events they get back
  async function send(event: string, data: object | null) {
    const createServer = sinon.stub(http, 'createServer')
      .returns({listen() {}} as unknown as http.Server)
    try {
      websocket({port: 0, secret: 'secret', ssid: 'ssid', storageUrl: 'http://storage.test/'
      , endpoints: {push: [], sub: []}})
    }
    finally {
      createServer.restore()
    }
    const emitted: unknown[][] = []
    const listeners = new Map<string, Listener>()
    const socket = {
      request: {ip: '127.0.0.1', user: {email: 'me@example.test', name: 'Me', group: 'my-group'
      , privilege: 'user', groups: {subscribed: ['shared']}}}
    , handshake: {query: {}}
    , use() {}
    , disconnect() {}
    , emit: (...args: unknown[]) => emitted.push(args)
    , on(name: string, listener: Listener) {
        listeners.set(name, listener)
        return socket
      }
    }
    connect(socket)
    emitted.length = 0
    const listener = listeners.get(event)!
    expect(await unhandledRejections(async function() {
      listener(data ?? {})
      await new Promise(resolve => setTimeout(resolve, 10))
    })).to.eql([])
    return emitted
  }

  const writes: [string, string, object | null, string][] = [
    ['device.note', 'setDeviceNote', {serial: 'phone', note: 'hi'}
    , 'save or announce the note of device "phone"']
  , ['user.settings.update', 'updateUserSettings', {}, 'save the settings of "me@example.test"']
  , ['user.settings.reset', 'resetUserSettings', null
    , 'reset the settings of "me@example.test"']
  , ['user.keys.accessToken.generate', 'saveUserAccessToken', {title: 'ci'}
    , 'create an access token for "me@example.test"']
  , ['user.keys.accessToken.remove', 'removeUserAccessToken', {title: 'ci'}
    , 'remove an access token of "me@example.test"']
  , ['user.keys.adb.remove', 'deleteUserAdbKey', {fingerprint: 'fp'}
    , 'remove an ADB key of "me@example.test"']
  , ['user.keys.adb.accept', 'insertUserAdbKey', {fingerprint: 'fp', title: 'key'}
    , 'accept ADB key "fp"']
  ]
  writes.forEach(function([event, write, data, logged]) {
    [fail, async() => reported].forEach(function(failure) {
      it(event + ' should only log it when the write ' +
        (failure === fail ? 'fails' : 'reports an error'), async function() {
        dbapi[write] = failure
        dbapi.loadDevice = sinon.stub().resolves(null)
        expect(await send(event, data)).to.eql([])
        expect(errors).to.have.length(1)
        expect(errors[0]).to.include(logged).and.include('db is down')
        expect(push.callCount).to.equal(0)
        expect((dbapi.loadDevice as sinon.SinonStub).callCount).to.equal(0)
      })
    })
  })

  const failures = [fail, async() => reported]
  failures.forEach(function(failure) {
    it('user.keys.adb.add should tell the user when the write ' +
      (failure === fail ? 'fails' : 'reports an error'), async function() {
      dbapi.insertUserAdbKey = failure
      expect(await send('user.keys.adb.add', {title: 'key', key: 'KEY'}))
        .to.eql([['user.keys.adb.error', {message: 'db is down'}]])
      expect(push.callCount).to.equal(0)
    })
  })

  it('user.keys.adb.add should tell the user when somebody else has the key', async function() {
    dbapi.lookupUsersByAdbKey = async() => ({toArray: async() => [{}]})
    expect(await send('user.keys.adb.add', {title: 'key', key: 'KEY'}))
      .to.eql([['user.keys.adb.error', {message: 'Someone already added this key'}]])
    expect(push.callCount).to.equal(0)
  })

  it('connect.start should survive a response channel that cannot be sent', async function() {
    dbapi.loadUserAdbPublicKeys = async() => []
    push.throws(new Error('string expected'))
    expect(await send('connect.start', {})).to.eql([])
    expect(errors).to.have.length(1)
    expect(errors[0]).to.include('start or stop a remote connection').and.include('string expected')
  })

  it('device.note should send the saved note to everyone', async function() {
    dbapi.setDeviceNote = async() => ({errors: 0, replaced: 1})
    dbapi.loadDevice = async() => ({toArray: async() => [{serial: 'phone', notes: 'hi'}]})
    await send('device.note', {serial: 'phone', note: 'hi'})
    expect(broadcast.args).to.eql([['device.change'
    , {important: true, data: {serial: 'phone', notes: 'hi'}}]])
    expect(errors).to.eql([])
  })

  it('device.note should log it when the saved note cannot be read', async function() {
    dbapi.setDeviceNote = async() => ({errors: 0, replaced: 1})
    dbapi.loadDevice = async() => ({toArray: fail})
    await send('device.note', {serial: 'phone', note: 'hi'})
    expect(broadcast.callCount).to.equal(0)
    expect(errors).to.have.length(1)
    expect(errors[0]).to.include('announce the note of device "phone"').and.include('db is down')
  })

  it('device.note should be quiet for a device outside of the user\'s groups', async function() {
    dbapi.setDeviceNote = async() => ({errors: 0, replaced: 1})
    dbapi.loadDevice = async() => ({toArray: async() => []})
    await send('device.note', {serial: 'phone', note: 'hi'})
    expect(broadcast.callCount).to.equal(0)
    expect(errors).to.eql([])
  })

  it('user.keys.accessToken should confirm a saved and a removed token', async function() {
    dbapi.saveUserAccessToken = async() => ({errors: 0, inserted: 1})
    dbapi.removeUserAccessToken = async() => ({errors: 0, deleted: 1})
    const [[event, token]] = await send('user.keys.accessToken.generate', {title: 'ci'}) as
      [[string, {title: string, tokenId: string}]]
    expect(event).to.equal('user.keys.accessToken.generated')
    expect(token.title).to.equal('ci')
    expect(token.tokenId).to.match(/^[0-9a-f]{64}$/)
    expect(await send('user.keys.accessToken.remove', {title: 'ci'}))
      .to.eql([['user.keys.accessToken.updated']])
  })
})
