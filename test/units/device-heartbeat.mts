import assert from 'node:assert/strict'
import sinon from 'sinon'
import syrup from '@devicefarmer/stf-syrup'
import wire from '../../lib/wire/index.js'
import {saveSession} from '../../lib/units/device/plugins/util/session-record.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

const push = {send: sinon.stub()}
const lifecycle = {ending: false, observe: sinon.stub(), graceful: sinon.stub()}

describe('device heartbeat', function() {
  const {send, connected} = process
  const added = () => (process.listeners('disconnect') as typeof listeners)
    .filter(listener => !listeners.includes(listener))
  const sent = () => push.send.args.map(([[, data]]) => wire.Envelope.decode(data).type)
  let mocks: Array<() => void>, listeners: Array<(...args: unknown[]) => void>

  before(function() {
    mocks = [
      mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: lifecycle})
    , mockModule(new URL('../../lib/units/device/support/push.js', import.meta.url), {
        default: syrup.serial().define(() => push)
      })
    ]
  })

  after(function() {
    mocks.forEach(restore => restore())
  })

  beforeEach(function() {
    listeners = process.listeners('disconnect') as typeof listeners
    lifecycle.ending = false
    lifecycle.observe.reset()
    lifecycle.graceful.reset()
    push.send.reset()
  })

  afterEach(function() {
    lifecycle.observe.firstCall?.args[0]()
    added().forEach(listener => process.removeListener('disconnect', listener))
    Object.assign(process, {send, connected})
    if (!send) {
      delete process.send
    }
  })

  async function start(parent: object) {
    Object.assign(process, parent)
    // Fresh, as syrup runs a plugin only once
    const {default: heartbeat} = await importFresh(
      new URL('../../lib/units/device/plugins/heartbeat.js', import.meta.url))
    await heartbeat.consume({serial: 'serial', heartbeatInterval: 100000})
  }

  it('should report the device as absent and stop when the provider is gone', async function() {
    await start({send: () => true, connected: true})
    assert.equal(lifecycle.graceful.callCount, 0)
    added().forEach(listener => listener())
    assert.deepEqual(sent(), [wire.DeviceAbsentMessage.$code])
    assert.equal(lifecycle.graceful.callCount, 1)
    assert.ok(push.send.calledBefore(lifecycle.graceful))
  })

  it('should stop if the provider was gone before it started', async function() {
    await start({send: () => true, connected: false})
    assert.deepEqual(sent(), [wire.DeviceAbsentMessage.$code])
    assert.equal(lifecycle.graceful.callCount, 1)
  })

  it('should not stop twice', async function() {
    await start({send: () => true, connected: true})
    lifecycle.ending = true
    added().forEach(listener => listener())
    assert.deepEqual(sent(), [])
    assert.equal(lifecycle.graceful.callCount, 0)
  })

  it('should run without a provider if it was started that way', async function() {
    await start({send: undefined, connected: false})
    assert.equal(added().length, 0)
    assert.equal(lifecycle.graceful.callCount, 0)
  })

  it('should not fail to save a session when the provider is gone', function() {
    const failing = sinon.stub()
    Object.assign(process, {send: failing})
    saveSession(null)
    // Without a callback the process gets an error event, and ends
    assert.equal(typeof failing.firstCall.args.at(-1), 'function')
  })
})
