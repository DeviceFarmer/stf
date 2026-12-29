import assert from 'node:assert/strict'
import sinon from 'sinon'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

const sweepDeviceUsage = sinon.stub()
const pruneDeviceUsage = sinon.stub()
const loadPresentDevices = sinon.stub()
const fatal = sinon.stub()
const send = sinon.stub()
const observers: Array<() => void> = []
const mocks = [
  mockModule(new URL('../../lib/db/api.js', import.meta.url), {default: {
    sweepDeviceUsage, pruneDeviceUsage, loadPresentDevices
  }})
, mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: {
    observe(fn: () => void) {
      observers.push(fn)
    }
  , fatal
  }})
, mockModule(new URL('../../lib/util/zmqutil.js', import.meta.url), {default: {socket() {
    return {connect() {}, subscribe() {}, on() {}, close() {}, send}
  }}})
, mockModule(new URL('../../lib/util/srv.js', import.meta.url), {default: {
    resolve: () => Promise.resolve([])
  , attempt: () => Promise.resolve(true)
  }})
]
let startReaper: typeof import('../../lib/units/reaper/index.js').default
try {
  startReaper = (await importFresh(new URL('../../lib/units/reaper/index.js',
    import.meta.url))).default
}
finally {
  mocks.forEach(restore => restore())
}

describe('reaper', function() {
  afterEach(function() {
    observers.splice(0).forEach(fn => fn())
    loadPresentDevices.reset()
    fatal.reset()
    send.reset()
  })

  function start() {
    startReaper({heartbeatTimeout: 20, endpoints: {sub: [], push: []}})
    return new Promise(resolve => setTimeout(resolve, 100))
  }

  it('reaps a device that was present at start and never reports', async function() {
    loadPresentDevices.resolves({toArray: async() => [{serial: 'silent'}]})
    await start()
    assert.equal(send.callCount, 1)
    assert.match(send.firstCall.args[0][1].toString(), /silent/)
    assert.equal(fatal.callCount, 0)
  })

  it('gives up when it cannot load the present devices', async function() {
    loadPresentDevices.resolves({toArray: async() => {
      throw new Error('db is down')
    }})
    await start()
    assert.equal(fatal.callCount, 1)
  })
})

describe('reaper usage sweep', function() {
  let clock: sinon.SinonFakeTimers

  beforeEach(function() {
    clock = sinon.useFakeTimers({now: new Date('2026-06-01T00:00:00Z'), toFake: [
      'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'
    ]})
    sweepDeviceUsage.reset()
    pruneDeviceUsage.reset()
    loadPresentDevices.reset()
    sweepDeviceUsage.resolves({closed: 0, opened: 0})
    pruneDeviceUsage.resolves({deleted: 0})
    loadPresentDevices.resolves({
      toArray: async() => []
    })
    observers.length = 0
  })

  afterEach(function() {
    observers.forEach(fn => fn())
    clock.restore()
  })

  function start(days: number) {
    startReaper({heartbeatTimeout: 30000, usageRetentionDays: days
      , endpoints: {sub: [], push: []}})
  }

  it('sweeps every five minutes with the heartbeat timeout', async function() {
    start(365)
    await clock.tickAsync(299999)
    assert.equal(sweepDeviceUsage.callCount, 0)
    await clock.tickAsync(1)
    assert.equal(sweepDeviceUsage.callCount, 1)
    assert.equal(sweepDeviceUsage.firstCall.args[0].getTime(), Date.now())
    assert.equal(sweepDeviceUsage.firstCall.args[1], 30000)
    await clock.tickAsync(300000)
    assert.equal(sweepDeviceUsage.callCount, 2)
  })

  it('prunes with the retention cutoff only when days is positive', async function() {
    start(10)
    await clock.tickAsync(300000)
    assert.equal(pruneDeviceUsage.callCount, 1)
    assert.equal(pruneDeviceUsage.firstCall.args[0].getTime(), Date.now() - 10 * 86400000)
    observers.forEach(fn => fn())
    observers.length = 0
    pruneDeviceUsage.reset()
    start(0)
    await clock.tickAsync(600000)
    assert.ok(sweepDeviceUsage.callCount > 1)
    assert.equal(pruneDeviceUsage.callCount, 0)
  })

  it('logs a rejected sweep and keeps ticking', async function() {
    sweepDeviceUsage.onFirstCall().rejects(new Error('db down'))
    start(365)
    await clock.tickAsync(300000)
    await clock.tickAsync(300000)
    assert.equal(sweepDeviceUsage.callCount, 2)
    assert.equal(pruneDeviceUsage.callCount, 2)
  })

  it('does not sweep after shutdown', async function() {
    start(365)
    await clock.tickAsync(1)
    observers.forEach(fn => fn())
    await clock.tickAsync(600000)
    assert.equal(sweepDeviceUsage.callCount, 0)
  })
})
