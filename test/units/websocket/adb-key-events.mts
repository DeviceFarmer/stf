import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import http from 'node:http'
import sinon from 'sinon'
import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import type {WebsocketOptions} from '../../../lib/types/units-websocket.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

class DuplicateSecondaryIndexError extends Error {
  constructor() {
    super('Duplicate secondary index')
    this.name = 'DuplicateSecondaryIndexError'
  }
}

let connect: (socket: unknown) => void, websocket: (options: WebsocketOptions) => void
const transports: EventEmitter[] = []
const sent: unknown[][] = []
const lookupUsersByAdbKey = sinon.stub()
const insertUserAdbKey = sinon.stub()

class FakeSocketServer {
  use() {}
  on(event: string, callback: typeof connect) {
    if (event === 'connection') {
      connect = callback
    }
  }
}

const mocks = [
  mockModule(new URL(import.meta.resolve('socket.io')), {Server: FakeSocketServer})
, mockModule(new URL('../../../lib/util/zmqutil.js', import.meta.url), {
    default: {socket() {
      const transport = Object.assign(new EventEmitter(), {
        subscribe() {}, unsubscribe() {}, close() {}
      , send(packet: unknown[]) {
          sent.push(packet)
        }
      })
      transports.push(transport)
      return transport
    }}
  })
, mockModule(new URL('../../../lib/db/api.js', import.meta.url), {
    default: {
      DuplicateSecondaryIndexError
    , lookupUsersByAdbKey
    , insertUserAdbKey
    , loadDeviceBySerial: () => Promise.resolve(null)
    }
  })
, mockModule(new URL('../../../lib/util/adbutil.js', import.meta.url), {default: () => ({})})
, mockModule(new URL('../../../lib/util/lifecycle.js', import.meta.url), {
    default: {observe() {}}
  })
]

try {
  websocket = (await importFresh(new URL('../../../lib/units/websocket/index.js',
    import.meta.url))).default
}
finally {
  mocks.reverse().forEach(restore => restore())
}

const currentUser = {
  email: 'bob@example.test'
, name: 'Bob'
, group: 'bob-private'
, privilege: 'user'
, groups: {subscribed: ['visible-group']}
}

function fixture() {
  transports.length = 0
  sent.length = 0
  const listen = sinon.spy()
  const server = sinon.stub(http, 'createServer').returns({listen} as unknown as http.Server)
  try {
    websocket({
      port: 0, secret: 'test-secret', ssid: 'test-ssid'
    , storageUrl: 'http://storage.test', endpoints: {push: [], sub: []}
    })
  }
  finally {
    server.restore()
  }
  const emitted: {event: string, data: unknown}[] = []
  type SocketListener = (value?: any) => unknown
  const listeners = new Map<string, SocketListener>()
  const socket = {
    request: {user: currentUser, ip: '127.0.0.1'}
  , handshake: {query: {}}
  , use() {}
  , emit(event: string, data: unknown) {
      emitted.push({event, data: JSON.parse(JSON.stringify(data))})
    }
  , on(event: string, callback: (value?: any) => unknown) {
      listeners.set(event, callback)
      return socket
    }
  , disconnect() {}
  }
  connect(socket)
  emitted.length = 0
  return {
    emitted
  , listeners
  , sendToUser(message: Parameters<typeof wireutil.envelope>[0]) {
      transports[1]!.emit('message', Buffer.from(currentUser.group), wireutil.envelope(message))
    }
  , close: async() => {
      listeners.get('disconnect')!()
      await new Promise<void>(resolve => setImmediate(resolve))
    }
  }
}

describe('websocket ADB key events', function() {
  beforeEach(function() {
    lookupUsersByAdbKey.reset()
    insertUserAdbKey.reset()
  })

  it('forwards conflict AdbKeyRejectedMessage to the user socket and ignores non-conflict reasons',
    async() => {
      const f = fixture()
      try {
        f.sendToUser(new wire.AdbKeyRejectedMessage(
          'emulator-5554', '8e:4f:1d', null, 'Device is kept for its previous user'
        , wire.AdbKeyRejectionCode.KEPT_FOR_PREVIOUS_USER
        ))
        // The reason text alone does not make a conflict
        f.sendToUser(new wire.AdbKeyRejectedMessage(
          'emulator-5554', '8e:4f:1d', null, 'ADB key belongs to another user'
        ))
        assert.deepEqual(f.emitted, [])

        f.sendToUser(new wire.AdbKeyRejectedMessage(
          'emulator-5554', '8e:4f:1d', 'laptop@host', 'ADB key belongs to another user'
        , wire.AdbKeyRejectionCode.REGISTERED_TO_OTHER_USER
        ))
        assert.deepEqual(f.emitted, [{
          event: 'user.keys.adb.conflict'
        , data: {
            serial: 'emulator-5554'
          , title: 'laptop@host'
          , fingerprint: '8e:4f:1d'
          }
        }])
      }
      finally {
        await f.close()
      }
    })

  it('inserts an unknown accepted key, notifies the socket, and wakes the user group', async() => {
    lookupUsersByAdbKey.resolves({toArray: () => Promise.resolve([])})
    insertUserAdbKey.resolves({replaced: 1})
    const f = fixture()
    try {
      await f.listeners.get('user.keys.adb.accept')!({
        title: 'bob@host'
      , fingerprint: '8e:4f:1d'
      })
      assert.deepEqual(insertUserAdbKey.args, [[currentUser.email, {
        title: 'bob@host'
      , fingerprint: '8e:4f:1d'
      }]])
      assert.deepEqual(f.emitted, [{
        event: 'user.keys.adb.added'
      , data: {
          title: 'bob@host'
        , fingerprint: '8e:4f:1d'
        }
      }])
      assert.equal(sent.length, 1)
      assert.equal(sent[0]![0], currentUser.group)
      const envelope = wire.Envelope.decode(sent[0]![1] as Uint8Array)
      assert.equal(envelope.type, wire.MessageType.AdbKeysUpdatedMessage)
      assert.equal(wire.AdbKeysUpdatedMessage.decode(envelope.message).removedFingerprint, null)
    }
    finally {
      await f.close()
    }
  })

  it('guards malformed payloads and catches DB failures in user.keys.adb.accept', async() => {
    lookupUsersByAdbKey.rejects(new Error('db down'))
    const f = fixture()
    try {
      const accept = f.listeners.get('user.keys.adb.accept')!
      await accept()
      await accept({})
      await accept({fingerprint: ''})
      assert.equal(lookupUsersByAdbKey.callCount, 0)

      await accept({title: 'bob@host', fingerprint: '8e:4f:1d'})
      assert.equal(lookupUsersByAdbKey.callCount, 1)
      assert.deepEqual(f.emitted, [])
    }
    finally {
      await f.close()
    }
  })

  it('sends the serial with user.keys.adb.confirm so the accept can name the device', async() => {
    const f = fixture()
    try {
      f.sendToUser(new wire.JoinGroupByAdbFingerprintMessage(
        'emulator-5554', '8e:4f:1d', 'bob@host'
      ))
      assert.deepEqual(f.emitted, [{
        event: 'user.keys.adb.confirm'
      , data: {serial: 'emulator-5554', title: 'bob@host', fingerprint: '8e:4f:1d'}
      }])
    }
    finally {
      await f.close()
    }
  })

  it('emits user.keys.adb.conflict and fails the pending connection when another user owns the key',
    async() => {
      lookupUsersByAdbKey.resolves({
        toArray: () => Promise.resolve([{email: 'alice@example.test'}])
      })
      const f = fixture()
      try {
        await f.listeners.get('user.keys.adb.accept')!({
          serial: 'emulator-5554'
        , title: 'shared@host'
        , fingerprint: '8e:4f:1d'
        })
        assert.equal(insertUserAdbKey.callCount, 0)
        assert.deepEqual(f.emitted, [{
          event: 'user.keys.adb.conflict'
        , data: {
            serial: 'emulator-5554'
          , title: 'shared@host'
          , fingerprint: '8e:4f:1d'
          }
        }])
        assert.equal(sent.length, 1)
        assert.equal(sent[0]![0], currentUser.group)
        const envelope = wire.Envelope.decode(sent[0]![1] as Uint8Array)
        assert.equal(envelope.type, wire.MessageType.AdbKeyRejectedMessage)
        const rejected = wire.AdbKeyRejectedMessage.decode(envelope.message)
        assert.equal(rejected.serial, 'emulator-5554')
        assert.equal(rejected.fingerprint, '8e:4f:1d')
        assert.equal(rejected.comment, 'shared@host')
        assert.equal(rejected.code, wire.AdbKeyRejectionCode.REGISTERED_TO_OTHER_USER)
      }
      finally {
        await f.close()
      }
    })

  it('fails the pending connection when an older client accepts without a serial', async() => {
    lookupUsersByAdbKey.resolves({
      toArray: () => Promise.resolve([{email: 'alice@example.test'}])
    })
    const f = fixture()
    try {
      await f.listeners.get('user.keys.adb.accept')!({
        title: 'shared@host'
      , fingerprint: '8e:4f:1d'
      })
      assert.equal(sent.length, 1)
      const envelope = wire.Envelope.decode(sent[0]![1] as Uint8Array)
      const rejected = wire.AdbKeyRejectedMessage.decode(envelope.message)
      assert.equal(rejected.serial, '')
      assert.equal(rejected.fingerprint, '8e:4f:1d')
      assert.equal(rejected.code, wire.AdbKeyRejectionCode.REGISTERED_TO_OTHER_USER)
    }
    finally {
      await f.close()
    }
  })

  it('treats accepting a key already owned by the same user as a quiet no-op', async() => {
    lookupUsersByAdbKey.resolves({
      toArray: () => Promise.resolve([{email: currentUser.email}])
    })
    const f = fixture()
    try {
      await f.listeners.get('user.keys.adb.accept')!({
        title: 'bob@host'
      , fingerprint: '8e:4f:1d'
      })
      assert.equal(insertUserAdbKey.callCount, 0)
      assert.deepEqual(sent, [])
      assert.deepEqual(f.emitted, [])
    }
    finally {
      await f.close()
    }
  })
})
