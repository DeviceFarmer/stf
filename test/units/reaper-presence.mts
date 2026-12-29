import assert from 'node:assert/strict'
import sinon from 'sinon'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

const TIMEOUT = 30000
const observers: Array<() => void> = []
const sent: string[] = []
const names: Record<number, string> = {
  [wire.DeviceAbsentMessage.$code]: 'absent'
, [wire.DevicePresentMessage.$code]: 'present'
}
let receive: (channel: string, data: Buffer) => void
  , startReaper: typeof import('../../lib/units/reaper/index.js').default
const mocks = [
  mockModule(new URL('../../lib/db/api.js', import.meta.url), {default: {
    loadPresentDevices: () => Promise.resolve({
      toArray: () => Promise.resolve([{serial: 'serial'}])
    })
  }})
, mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: {
    observe(fn: () => void) {
      observers.push(fn)
    }
  , fatal() {}
  }})
, mockModule(new URL('../../lib/util/zmqutil.js', import.meta.url), {default: {socket: () => ({
    connect() {}
  , subscribe() {}
  , close() {}
  , on(_event: string, listener: typeof receive) {
      receive = listener
    }
  , send([, data]: [string, Buffer]) {
      const {type} = wire.Envelope.decode(data)
      sent.push(names[type] ?? String(type))
    }
  })}})
]
try {
  startReaper = (await importFresh(new URL('../../lib/units/reaper/index.js',
    import.meta.url))).default
}
finally {
  mocks.forEach(restore => restore())
}

describe('reaper presence', function() {
  let clock: sinon.SinonFakeTimers

  beforeEach(async function() {
    clock = sinon.useFakeTimers({now: 1e12, toFake: [
      'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'
    ]})
    startReaper({heartbeatTimeout: TIMEOUT, endpoints: {sub: [], push: []}})
    await clock.tickAsync(0)
    sent.length = 0
  })

  afterEach(function() {
    observers.splice(0).forEach(fn => fn())
    clock.restore()
  })

  const message = (msg: Parameters<typeof wireutil.envelope>[0]) =>
    receive(wireutil.global, wireutil.envelope(msg) as Buffer)
  const ready = () => message(new wire.DeviceReadyMessage('serial', 'channel'))
  const beat = () => message(new wire.DeviceHeartbeatMessage('serial'))

  it('should count from when a new worker is ready', async function() {
    beat()
    await clock.tickAsync(TIMEOUT - 1000)
    ready()
    await clock.tickAsync(10000)
    beat()
    assert.deepEqual(sent, [])
  })

  it('should notice a new worker that never sends a heartbeat', async function() {
    beat()
    await clock.tickAsync(TIMEOUT - 1000)
    ready()
    await clock.tickAsync(TIMEOUT - 1000)
    assert.deepEqual(sent, [])
    await clock.tickAsync(2000)
    assert.deepEqual(sent, ['absent'])
  })

  it('should notice a worker that does not get ready', async function() {
    beat()
    await clock.tickAsync(TIMEOUT + 1000)
    assert.deepEqual(sent, ['absent'])
  })

  it('should not take a device that left for present', async function() {
    message(new wire.DeviceAbsentMessage('serial'))
    ready()
    await clock.tickAsync(TIMEOUT * 2)
    assert.deepEqual(sent, [])
    beat()
    assert.deepEqual(sent, ['present'])
  })
})
