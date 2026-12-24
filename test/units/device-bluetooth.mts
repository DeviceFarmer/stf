import {Duplex, PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import pathutil from '../../lib/util/pathutil.js'
import protobuf from '../../lib/wire/protobuf.js'
import ms from '../../lib/wire/messagestream.js'
import {TimeoutError} from '../../lib/util/timeout.js'
import serviceSyrup from '../../lib/units/device/plugins/service.js'

interface Envelope {
  id: number | null
  type: number
  message: Buffer
}

interface Wire {
  MessageType: Record<string, number>
  Envelope: {
    new(id: number | null, type: number, message: Buffer): {encode(): Buffer}
    decode(buffer: Buffer): Envelope
  }
  SetBluetoothEnabledRequest: {decode(buffer: Buffer): {enabled: boolean}}
  SetBluetoothEnabledResponse: {new(success: boolean): {encode(): Buffer}}
  GetBluetoothStatusResponse: {new(success: boolean, status: boolean): {encode(): Buffer}}
}

var built = protobuf.build(protobuf.load(pathutil.module(
  '@devicefarmer/stfservice-prebuilt/prebuilt/noarch/wire.proto'))) as unknown as
  {jp: {co: {cyberagent: {stf: {proto: Wire}}}}}
var wire = built.jp.co.cyberagent.stf.proto

interface Device {
  sdk: number
  bluetooth: boolean
  // Status reads after svc before the new state shows, or null if it never does
  settleAfter?: number | null
  // What the service itself answers to a toggle
  serviceToggles?: boolean
  // Whether svc never finishes
  svcHangs?: boolean
}

function ended(text: string) {
  var out = new PassThrough()
  out.end(text)
  return out
}

async function connect(device: Device) {
  var state = device.bluetooth
  var pending: boolean | null = null
  var reads = 0
  var agentRunning = false
  var shellCommands: string[] = []
  var svcStreams: PassThrough[] = []
  var requests: Envelope[] = []

  var received = new ms.DelimitedStream()
  var fromDevice = new ms.DelimitingStream()
  var conn = new Duplex({
    read: function() {
      // Pushed as the device answers
    }
  , write: function(chunk, encoding, callback) {
      received.write(chunk, encoding, callback)
    }
  })
  fromDevice.on('data', function(chunk: Buffer) {
    conn.push(chunk)
  })
  received.on('data', function(frame: Buffer) {
    var envelope = wire.Envelope.decode(frame)
    var message: {encode(): Buffer}
    requests.push(envelope)
    if (envelope.type === wire.MessageType.GET_BLUETOOTH_STATUS) {
      if (pending !== null && device.settleAfter !== null && reads++ >= (device.settleAfter ?? 0)) {
        state = pending
        pending = null
      }
      message = new wire.GetBluetoothStatusResponse(true, state)
    }
    else if (envelope.type === wire.MessageType.SET_BLUETOOTH_ENABLED) {
      if (device.serviceToggles) {
        state = wire.SetBluetoothEnabledRequest.decode(envelope.message).enabled
      }
      message = new wire.SetBluetoothEnabledResponse(Boolean(device.serviceToggles))
    }
    else {
      return
    }
    fromDevice.write(new wire.Envelope(envelope.id, envelope.type, message.encode()).encode())
  })

  var adb = {
    shell: function(serial: string, command: string | string[]) {
      var text = String(command)
      if (text.indexOf('app_process') !== -1) {
        agentRunning = true
        return Promise.resolve(new PassThrough())
      }
      if (text.indexOf('svc bluetooth') === 0) {
        shellCommands.push(text)
        pending = text === 'svc bluetooth enable'
        reads = 0
        if (device.svcHangs) {
          var hanging = new PassThrough()
          svcStreams.push(hanging)
          return Promise.resolve(hanging)
        }
      }
      return Promise.resolve(ended(text.indexOf('ps ') === 0 ? 'USER PID NAME\nroot 1 init\n' : ''))
    }
  , openLocal: function(serial: string, sock: string) {
      if (sock === 'localabstract:stfservice') {
        return Promise.resolve(conn)
      }
      // The agent has nothing to do with Bluetooth, so it never answers
      return agentRunning ?
        Promise.resolve(new Duplex({read: function() {}, write: function(c, e, cb) {
          cb()
        }})) :
        Promise.reject(new Error('closed'))
    }
  }
  var router = {
    on: function() {
      return router
    }
  }
  var plugin = await serviceSyrup.invoke(
    {serial: 'test-device'} as Parameters<typeof serviceSyrup.invoke>[0]
  , adb as unknown as Parameters<typeof serviceSyrup.invoke>[1]
  , router as unknown as Parameters<typeof serviceSyrup.invoke>[2]
  , {send: sinon.stub()} as unknown as Parameters<typeof serviceSyrup.invoke>[3]
  , {level: device.sdk}
  , {
      wire: wire
    , path: '/data/app/stf.apk'
    , main: 'jp.co.cyberagent.stf.Agent'
    , startIntent: {action: 'start', component: 'stf/.Service'}
    } as unknown as Parameters<typeof serviceSyrup.invoke>[5]
  )
  return {
    plugin: plugin
  , shellCommands: shellCommands
  , svcStreams: svcStreams
  , requests: requests
  , bluetooth: function() {
      return state
    }
  }
}

function failure(promise: PromiseLike<unknown>) {
  return Promise.resolve(promise).then(function() {
    return null
  }, function(err: Error) {
    return err
  })
}

function types(requests: Envelope[]) {
  return requests.map(function(envelope) {
    return envelope.type
  })
}

describe('device bluetooth', function() {
  afterEach(function() {
    sinon.restore()
  })

  it('should toggle Bluetooth from the shell on Android 12', async function() {
    var device = await connect({sdk: 31, bluetooth: true})

    await device.plugin.setBluetoothEnabled(false)
    expect(device.shellCommands).to.deep.equal(['svc bluetooth disable'])
    expect(device.bluetooth()).to.equal(false)
    expect(types(device.requests)).to.not.include(wire.MessageType.SET_BLUETOOTH_ENABLED)

    await device.plugin.setBluetoothEnabled(true)
    expect(device.shellCommands).to.deep.equal(['svc bluetooth disable', 'svc bluetooth enable'])
    expect(device.bluetooth()).to.equal(true)
  })

  it('should wait until the new state shows', async function() {
    var device = await connect({sdk: 36, bluetooth: false, settleAfter: 3})
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var done = false
    var toggled = device.plugin.setBluetoothEnabled(true).then(function() {
      done = true
    })

    for (var i = 0; i < 100 && !done; ++i) {
      await clock.tickAsync(100)
    }
    await toggled
    // Three reads still see it off, the fourth sees it on
    expect(types(device.requests).filter(function(type) {
      return type === wire.MessageType.GET_BLUETOOTH_STATUS
    })).to.have.length(4)
    expect(device.bluetooth()).to.equal(true)
    expect(device.shellCommands).to.have.length(1)
  })

  it('should fail when the state never changes', async function() {
    var device = await connect({sdk: 36, bluetooth: true, settleAfter: null})
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var settled = false
    var error = failure(device.plugin.setBluetoothEnabled(false)).then(function(err) {
      settled = true
      return err
    })

    for (var i = 0; i < 300 && !settled; ++i) {
      await clock.tickAsync(100)
    }
    expect(await error).to.have.property('message', 'Unable to set Bluetooth')
    // Every 500 ms for 10 s after svc is done, and once more at the deadline
    expect(types(device.requests).filter(function(type) {
      return type === wire.MessageType.GET_BLUETOOTH_STATUS
    })).to.have.length(21)
    expect(device.bluetooth()).to.equal(true)
  })

  it('should run overlapping toggles one after the other', async function() {
    var device = await connect({sdk: 34, bluetooth: true})

    var off = device.plugin.setBluetoothEnabled(false)
    var on = device.plugin.setBluetoothEnabled(true)
    await Promise.all([off, on])
    expect(device.shellCommands).to.deep.equal(['svc bluetooth disable', 'svc bluetooth enable'])
    expect(device.bluetooth()).to.equal(true)
  })

  it('should still toggle after a failed toggle', async function() {
    var device = await connect({sdk: 34, bluetooth: true, settleAfter: null})
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var first = failure(device.plugin.setBluetoothEnabled(false))
    var second = failure(device.plugin.setBluetoothEnabled(true))

    for (var i = 0; i < 200 && device.shellCommands.length < 2; ++i) {
      await clock.tickAsync(100)
    }
    expect(await first).to.have.property('message', 'Unable to set Bluetooth')
    // Bluetooth is already on, so the second one succeeds at once
    expect(await second).to.equal(null)
    expect(device.shellCommands).to.deep.equal(['svc bluetooth disable', 'svc bluetooth enable'])
  })

  it('should skip a toggle that waited past its deadline instead of running it late'
  , async function() {
    var device = await connect({sdk: 34, bluetooth: true, settleAfter: null})
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var started = Date.now()
    var settledAt: number[] = []
    // Each takes 10 s to fail, so the fourth would start after 30 s
    var errors = [1, 2, 3, 4].map(function() {
      return failure(device.plugin.setBluetoothEnabled(false)).then(function(err) {
        settledAt.push(Date.now() - started)
        return err
      })
    })

    for (var i = 0; i < 600; ++i) {
      await clock.tickAsync(100)
    }
    expect((await Promise.all(errors)).map(err => err?.message)).to.deep.equal([
      'Unable to set Bluetooth'
    , 'Unable to set Bluetooth'
    , 'Unable to set Bluetooth in time'
    , 'Unable to set Bluetooth in time'
    ])
    // Before the plugin asking for it gives up
    expect(Math.max(...settledAt)).to.be.below(30000)
    expect(device.shellCommands).to.have.length(3)

    // A later one still runs
    var later = failure(device.plugin.setBluetoothEnabled(true))
    for (var j = 0; j < 20; ++j) {
      await clock.tickAsync(100)
    }
    expect(await later).to.equal(null)
    expect(device.shellCommands).to.have.length(4)
  })

  it('should give up on a svc that never finishes and close its stream', async function() {
    var device = await connect({sdk: 34, bluetooth: true, svcHangs: true})
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var error = failure(device.plugin.setBluetoothEnabled(false))

    // First the command starts, then its output takes too long
    await clock.tickAsync(10)
    await clock.tickAsync(10000)
    expect(await error).to.be.an.instanceof(TimeoutError)
    expect(device.svcStreams[0]!.writableEnded).to.equal(true)
  })

  it('should keep asking the service before Android 12', async function() {
    var device = await connect({sdk: 30, bluetooth: true, serviceToggles: true})

    await device.plugin.setBluetoothEnabled(false)
    expect(device.shellCommands).to.have.length(0)
    expect(types(device.requests)).to.deep.equal([wire.MessageType.SET_BLUETOOTH_ENABLED])
    expect(device.bluetooth()).to.equal(false)
  })

  it('should report a failure from the service before Android 12', async function() {
    var device = await connect({sdk: 30, bluetooth: true, serviceToggles: false})

    expect(await failure(device.plugin.setBluetoothEnabled(false)))
      .to.have.property('message', 'Unable to set Bluetooth')
    expect(device.shellCommands).to.have.length(0)
  })

  describe('when the device is released', function() {
    const releasedError = new Error('released')
    const run = async(clock: sinon.SinonFakeTimers) => {
      for (let i = 0; i < 300; ++i) {
        await clock.tickAsync(100)
      }
    }

    it('should drop a toggle still waiting, and wait for the one under way', async function() {
      const device = await connect({sdk: 34, bluetooth: false, settleAfter: 4})
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
      const session = new AbortController()
      const under = failure(device.plugin.setBluetoothEnabled(true, session.signal))
      await clock.tickAsync(100)
      const waiting = failure(device.plugin.setBluetoothEnabled(false, session.signal))
      const again = failure(device.plugin.setBluetoothEnabled(true, session.signal))
      session.abort(releasedError)
      // Bluetooth still reads as off here, but is about to come on
      const cleanup = failure(device.plugin.disableBluetooth())
      await run(clock)
      expect(await Promise.all([under, waiting, again, cleanup])).to.deep.equal([
        null, releasedError, releasedError, null
      ])
      expect(device.shellCommands).to.deep.equal(['svc bluetooth enable', 'svc bluetooth disable'])
      expect(device.bluetooth()).to.equal(false)
    })

    it('should refuse a toggle', async function() {
      for (const sdk of [30, 31]) {
        const device = await connect({sdk, bluetooth: false, serviceToggles: true})
        expect(await failure(device.plugin.setBluetoothEnabled(
          true, AbortSignal.abort(releasedError)))).to.equal(releasedError)
        expect(device.shellCommands).to.deep.equal([])
        expect(device.requests).to.deep.equal([])
      }
    })

    it('should turn Bluetooth off before Android 12 only if it is on', async function() {
      for (const bluetooth of [true, false]) {
        const device = await connect({sdk: 30, bluetooth, serviceToggles: true})
        await device.plugin.disableBluetooth()
        expect(device.bluetooth()).to.equal(false)
        expect(types(device.requests).includes(wire.MessageType.SET_BLUETOOTH_ENABLED!))
          .to.equal(bluetooth)
      }
    })

    it('should turn Bluetooth off before Android 12 while it is still being turned on'
    , async function() {
        const device = await connect({sdk: 30, bluetooth: false})
        const {plugin} = device
        await failure(plugin.setBluetoothEnabled(true))
        // Turning it off does not count while it fails
        await failure(plugin.disableBluetooth())
        await failure(plugin.disableBluetooth())
        expect(types(device.requests)).to.deep.equal(
          Array(3).fill(wire.MessageType.SET_BLUETOOTH_ENABLED))
      })

    it('should ask for the status again before Android 12 once Bluetooth was turned off'
    , async function() {
        const device = await connect({sdk: 30, bluetooth: false, serviceToggles: true})
        const {plugin} = device
        await plugin.setBluetoothEnabled(true)
        await plugin.disableBluetooth()
        await plugin.disableBluetooth()
        expect(types(device.requests)).to.deep.equal([
          wire.MessageType.SET_BLUETOOTH_ENABLED!, wire.MessageType.SET_BLUETOOTH_ENABLED
        , wire.MessageType.GET_BLUETOOTH_STATUS
        ])
      })
  })
})
