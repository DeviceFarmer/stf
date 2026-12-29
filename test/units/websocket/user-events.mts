import EventEmitter from 'node:events'
import http from 'node:http'

import {expect} from 'chai'
import sinon from 'sinon'

import type {WebsocketOptions} from '../../../lib/types/units-websocket.js'
import type {UserField} from '../../../lib/types/wire.js'
import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

let connect: (socket: unknown) => void
, websocket: (options: WebsocketOptions) => {channelRouter: EventEmitter}
const mocks = [
  mockModule(new URL(import.meta.resolve('socket.io')), {Server: class {
    use() {}
    on(event: string, callback: typeof connect) {
      connect = callback
    }
  }})
, mockModule(new URL('../../../lib/util/zmqutil.js', import.meta.url), {default: {
    socket: () => Object.assign(new EventEmitter(), {subscribe() {}, unsubscribe() {}, send() {}})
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

describe('websocket user events', function() {
  let channelRouter: EventEmitter
  const emit = sinon.stub()
  const disconnect = sinon.stub()

  beforeEach(function() {
    const createServer = sinon.stub(http, 'createServer')
      .returns({listen() {}} as unknown as http.Server)
    try {
      channelRouter = websocket({port: 0, secret: 'secret', ssid: 'ssid'
      , storageUrl: 'http://storage.test/', endpoints: {push: [], sub: []}}).channelRouter
    }
    finally {
      createServer.restore()
    }
    const socket = {
      request: {ip: '127.0.0.1', user: {email: 'me@example.test', name: 'Me', group: 'my-group'
      , privilege: 'admin', groups: {subscribed: []}}}
    , handshake: {query: {}}
    , use() {}
    , on: () => socket
    , emit
    , disconnect
    }
    connect(socket)
    emit.reset()
    disconnect.reset()
  })

  function receive(channel: string, message: Parameters<typeof wireutil.envelope>[0]) {
    channelRouter.emit(channel, Buffer.from(channel), wireutil.envelope(message))
  }

  it('should pass a user change on to each target', function() {
    const quotas = {number: 1, duration: 1}
    const user = {email: 'other@example.test', name: 'Other', privilege: 'user'
    , groups: {subscribed: [], quotas: {allocated: quotas, consumed: quotas
      , defaultGroupsNumber: 1, defaultGroupsDuration: 1, defaultGroupsRepetitions: 1
      , repetitions: 1}}
    , settings: {}} as unknown as UserField
    receive(wireutil.global, new wire.UserChangeMessage(user, false, [], 'updated'
    , ['settings', 'view'], 1))
    expect(emit.args.map(([event, data]) => [event, data.user.email])).to.eql([
      ['user.settings.users.updated', 'other@example.test']
    , ['user.view.users.updated', 'other@example.test']
    ])
  })

  it('should tell the owner that logcat ended', function() {
    receive('my-group', new wire.DeviceLogcatEndedMessage('serial1'))
    expect(emit.args.map(([event, {serial}]) => [event, serial])).to.eql([
      ['logcat.ended', 'serial1']
    ])
  })

  it('should disconnect a deleted user and stop listening', async function() {
    receive('my-group', new wire.DeleteUserMessage('me@example.test'))
    await new Promise(resolve => setImmediate(resolve))
    expect(disconnect.args).to.eql([[true]])
    expect(channelRouter.eventNames()).to.eql([])
  })
})
