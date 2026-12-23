import EventEmitter from 'node:events'
import net from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'

import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'

const connect = sinon.stub()
const fatal = sinon.stub()
const saveDeviceLog = sinon.stub()
const sockets: EventEmitter[] = []
const stops: (() => void)[] = []
const feed = {each() {}, toArray: async() => []}

const units: Record<string, (options: object) => void> = {}
for (const name of ['groups-engine/index', 'reaper/index', 'log/rethinkdb', 'notify/slack'
  , 'api/index', 'processor/index', 'websocket/index']) {
  const restore = [
    mockModule(new URL('../../lib/db/api.js', import.meta.url), {default: {
      saveDeviceLog
    , loadPresentDevices: async() => feed
    , unlockBookingObjects: () => new Promise(() => {})
    }})
  , mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: {
      run: async() => feed
    , ensureConnectivity: (unit: unknown) => unit
    }})
    // The API loads its controllers, and with them the real database, through this
  , mockModule(new URL(import.meta.resolve('autodesk-forks-swagger-express-mw'))
    , {default: {create() {}}})
  , mockModule(new URL(import.meta.resolve('@targetprocess/swagger-tools/middleware/swagger-ui.js'))
    , {default() {}})
  , mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: {
      observe: (stop: () => void) => stops.push(stop)
    , fatal
    }})
  , mockModule(new URL('../../lib/util/zmqutil.js', import.meta.url), {default: {socket() {
      const socket = Object.assign(new EventEmitter(), {connect, subscribe() {}, close() {}
        , send() {}})
      sockets.push(socket)
      return socket
    }}})
  ]
  try {
    units[name] = (await importFresh(
      new URL('../../lib/units/' + name + '.js', import.meta.url))).default
  }
  finally {
    restore.forEach(undo => undo())
  }
}

function start(name: string, endpoint: string) {
  units[name]!({
    heartbeatTimeout: 30000
  , priority: 1
  , token: 'token'
  , channel: 'channel'
  , port: 0
  , secret: 'secret'
  , ssid: 'ssid'
  , endpoints: {push: [endpoint], sub: [endpoint], pushdev: [endpoint], subdev: [endpoint]
    , appDealer: [endpoint], devDealer: [endpoint]}
  })
  return new Promise(resolve => setTimeout(resolve, 20))
}

describe('unit endpoints', function() {
  beforeEach(function() {
    connect.reset()
    fatal.reset()
    saveDeviceLog.reset()
    sockets.length = 0
    // The API never closes its server, which would keep mocha from exiting
    sinon.stub(net.Server.prototype, 'listen')
  })

  afterEach(function() {
    sinon.restore()
    stops.splice(0).forEach(stop => stop())
  })

  Object.entries({'groups-engine/index': 4, 'reaper/index': 2, 'log/rethinkdb': 1
  , 'notify/slack': 1, 'api/index': 4
  , 'processor/index': 2, 'websocket/index': 2}).forEach(function([name, count]) {
    it(name + ' should connect to each', async function() {
      await start(name, 'tcp://127.0.0.1:7150')
      expect(connect.args).to.eql(Array(count).fill(['tcp://127.0.0.1:7150']))
      expect(new Set(connect.thisValues).size).to.equal(count)
      expect(fatal.callCount).to.equal(0)
    })

    // The first is refused by the unit, the second makes the URL parser throw
    ;['no-protocol', 'tcp://%zz@a'].forEach(function(endpoint) {
      it(name + ' should handle the invalid ' + endpoint, async function() {
        expect(await unhandledRejections(() => start(name, endpoint))).to.eql([])
        expect(connect.callCount).to.equal(0)
        // The log units have never given up on this
        expect(fatal.callCount).to.equal(count === 1 ? 0 : count)
      })
    })
  })

  it('log/rethinkdb should survive a failure to save', async function() {
    saveDeviceLog.rejects(new Error('db is down'))
    await start('log/rethinkdb', 'tcp://127.0.0.1:7150')
    const message = wireutil.envelope(new wire.DeviceLogMessage(
      'serial', Date.now(), 5, 'test', 123, 'message', 'device'))
    expect(await unhandledRejections(function() {
      sockets[0]!.emit('message', wireutil.global, message)
    })).to.eql([])
    expect(saveDeviceLog.callCount).to.equal(1)
  })
})
