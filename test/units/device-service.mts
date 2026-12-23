import {Duplex, PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import pathutil from '../../lib/util/pathutil.js'
import protobuf from '../../lib/wire/protobuf.js'
import ms from '../../lib/wire/messagestream.js'
import {delay as wait, withTimeout} from '../../lib/util/timeout.js'
import serviceSyrup from '../../lib/units/device/plugins/service.js'

interface Envelope {
  id: number | null
  type: number
  message: Buffer
}

interface Wire {
  MessageType: Record<string, number>
  RingerMode: Record<string, number>
  Envelope: {
    new(id: number | null, type: number, message: Buffer): {encode(): Buffer}
    decode(buffer: Buffer): Envelope
  }
  SetRingerModeRequest: {decode(buffer: Buffer): {mode: number}}
  SetRingerModeResponse: {new(success: boolean): {encode(): Buffer}}
  GetRingerModeResponse: {new(success: boolean, mode: number): {encode(): Buffer}}
}

var builder = protobuf.load(pathutil.module(
  '@devicefarmer/stfservice-prebuilt/prebuilt/noarch/wire.proto'))
var built = protobuf.build(builder) as unknown as
  {jp: {co: {cyberagent: {stf: {proto: Wire}}}}}
var wire = built.jp.co.cyberagent.stf.proto

var AUDIO_HELP_WITH_RINGER = 'Audio manager commands:\n' +
  '  set-ringer-mode NORMAL|SILENT|VIBRATE\n' +
  '    Sets the Ringer mode to one of NORMAL|SILENT|VIBRATE\n'

interface Device {
  sdk: number
  mode: string
  // What `cmd audio` prints
  audioHelp: string
  // Whether the service may switch to or from silent, as with Do Not Disturb access
  serviceHasAccess?: boolean
  // Whether the service drops the connection instead of answering a change to or from silent,
  // as STFService does on the SecurityException
  serviceDropsConnection?: boolean
  // Whether granting the service Do Not Disturb access from the shell has no effect
  grantIgnored?: boolean
  // How long the service takes to accept a connection again after dropping one
  relaunchDelay?: number
  // How long a shell command takes to start, and then again to finish, by command
  shellDelays?: Record<string, number>
  // How long the service takes to answer a read of the mode
  readDelay?: number
}

function ended(text: string) {
  var out = new PassThrough()
  out.end(text)
  return out
}

// Each step stays under the 10 s the device unit gives it
function shellResult(text: string, delay?: number) {
  if (!delay) {
    return Promise.resolve(ended(text))
  }
  return wait(delay).then(function() {
    var out = new PassThrough()
    setTimeout(function() {
      // Unless the device unit closed it first
      if (!out.writableEnded) {
        out.end(text)
      }
    }, delay)
    return out
  })
}

async function connect(device: Device) {
  var shellCommands: string[] = []
  var requests: Envelope[] = []
  var agentRunning = false
  var connections = 0

  function openServiceConnection() {
    connections += 1
    var received = new ms.DelimitedStream()
    var fromDevice = new ms.DelimitingStream()
    var dropped = false
    var conn: Duplex = new Duplex({
      read: function() {
        // Pushed as the device answers
      }
    , write: function(chunk, encoding, callback) {
        if (dropped) {
          // Lost, as on a real connection the service closed
          callback()
          return
        }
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
      if (envelope.type === wire.MessageType.GET_RINGER_MODE) {
        message = new wire.GetRingerModeResponse(true, wire.RingerMode[device.mode]!)
      }
      else if (envelope.type === wire.MessageType.SET_RINGER_MODE) {
        var mode = wire.SetRingerModeRequest.decode(envelope.message).mode
        var name = Object.keys(wire.RingerMode).find(key => wire.RingerMode[key] === mode)!
        var touchesSilent = name === 'SILENT' || device.mode === 'SILENT'
        if (touchesSilent && !device.serviceHasAccess) {
          if (device.serviceDropsConnection) {
            dropped = true
            conn.push(null)
            return
          }
          message = new wire.SetRingerModeResponse(false)
        }
        else {
          device.mode = name
          message = new wire.SetRingerModeResponse(true)
        }
      }
      else {
        return
      }
      var answer = new wire.Envelope(envelope.id, envelope.type, message.encode()).encode()
      if (envelope.type === wire.MessageType.GET_RINGER_MODE && device.readDelay) {
        setTimeout(function() {
          fromDevice.write(answer)
        }, device.readDelay)
        return
      }
      fromDevice.write(answer)
    })
    return conn
  }

  var adb = {
    shell: function(serial: string, command: string | string[]) {
      var text = String(command)
      if (text.indexOf('app_process') !== -1) {
        agentRunning = true
        return Promise.resolve(new PassThrough())
      }
      if (text.indexOf('cmd ') === 0) {
        shellCommands.push(text)
      }
      var delay = device.shellDelays && device.shellDelays[text]
      if (text === 'cmd audio') {
        return shellResult(device.audioHelp, delay)
      }
      var match = /^cmd audio set-ringer-mode (\w+)$/.exec(text)
      if (match) {
        device.mode = match[1]!
        return shellResult('', delay)
      }
      if (text === 'cmd notification allow_dnd jp.co.cyberagent.stf') {
        device.serviceHasAccess = !device.grantIgnored
        return shellResult('', delay)
      }
      return Promise.resolve(ended(text.indexOf('ps ') === 0 ? 'USER PID NAME\nroot 1 init\n' : ''))
    }
  , openLocal: function(serial: string, sock: string) {
      if (sock === 'localabstract:stfservice') {
        return connections > 0 && device.relaunchDelay ?
          wait(device.relaunchDelay).then(openServiceConnection) :
          Promise.resolve(openServiceConnection())
      }
      // The agent has nothing to do with the ringer, so it never answers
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
    , builder: builder
    , pkg: 'jp.co.cyberagent.stf'
    , path: '/data/app/stf.apk'
    , main: 'jp.co.cyberagent.stf.Agent'
    , startIntent: {action: 'start', component: 'stf/.Service'}
    } as unknown as Parameters<typeof serviceSyrup.invoke>[5]
  )
  return {
    plugin: plugin
  , shellCommands: shellCommands
  , requests: requests
  , connections: function() {
      return connections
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

describe('device ringer', function() {
  afterEach(function() {
    sinon.restore()
  })

  it('should set the mode from the shell where the shell has a command for it', async function() {
    var device = {sdk: 37, mode: 'NORMAL', audioHelp: AUDIO_HELP_WITH_RINGER}
    var connected = await connect(device)

    await connected.plugin.setRingerMode(wire.RingerMode.SILENT!)
    expect(device.mode).to.equal('SILENT')
    await connected.plugin.setRingerMode(wire.RingerMode.VIBRATE!)
    expect(device.mode).to.equal('VIBRATE')
    await connected.plugin.setRingerMode(wire.RingerMode.NORMAL!)
    expect(device.mode).to.equal('NORMAL')

    // The shell is asked once which way to go
    expect(connected.shellCommands).to.deep.equal([
      'cmd audio'
    , 'cmd audio set-ringer-mode SILENT'
    , 'cmd audio set-ringer-mode VIBRATE'
    , 'cmd audio set-ringer-mode NORMAL'
    ])
    expect(types(connected.requests)).to.not.include(wire.MessageType.SET_RINGER_MODE)
  })

  it('should grant the service Do Not Disturb access where the shell has no command'
  , async function() {
    var device = {sdk: 31, mode: 'NORMAL', audioHelp: 'No shell command implementation.\n'}
    var connected = await connect(device)

    await connected.plugin.setRingerMode(wire.RingerMode.SILENT!)
    expect(device.mode).to.equal('SILENT')
    await connected.plugin.setRingerMode(wire.RingerMode.NORMAL!)
    expect(device.mode).to.equal('NORMAL')

    expect(connected.shellCommands).to.deep.equal([
      'cmd audio'
    , 'cmd notification allow_dnd jp.co.cyberagent.stf'
    ])
    expect(types(connected.requests).filter(function(type) {
      return type === wire.MessageType.SET_RINGER_MODE
    })).to.have.length(2)
  })

  it('should leave the shell alone before Android 7', async function() {
    var device = {sdk: 23, mode: 'NORMAL', audioHelp: '', serviceHasAccess: true}
    var connected = await connect(device)

    await connected.plugin.setRingerMode(wire.RingerMode.SILENT!)
    expect(device.mode).to.equal('SILENT')
    expect(connected.shellCommands).to.have.length(0)
  })

  it('should fail when the mode never shows', async function() {
    var device = {sdk: 37, mode: 'NORMAL', audioHelp: AUDIO_HELP_WITH_RINGER}
    var connected = await connect(device)
    // A device without a vibrator, say, stays where it is
    connected.plugin.getRingerMode = function() {
      return Promise.resolve('NORMAL')
    }
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var settled = false
    var error = failure(connected.plugin.setRingerMode(wire.RingerMode.VIBRATE!))
      .then(function(err) {
        settled = true
        return err
      })

    for (var i = 0; i < 100 && !settled; ++i) {
      await clock.tickAsync(250)
    }
    expect(await error).to.have.property('message', 'Unable to set ringer mode')
  })
  it('should run changes made at once in the order they were made', async function() {
    var device = {sdk: 37, mode: 'NORMAL', audioHelp: AUDIO_HELP_WITH_RINGER}
    var connected = await connect(device)

    await Promise.all([
      connected.plugin.setRingerMode(wire.RingerMode.SILENT!)
    , connected.plugin.setRingerMode(wire.RingerMode.VIBRATE!)
    ])
    expect(device.mode).to.equal('VIBRATE')
    expect(connected.shellCommands).to.deep.equal([
      'cmd audio'
    , 'cmd audio set-ringer-mode SILENT'
    , 'cmd audio set-ringer-mode VIBRATE'
    ])
  })

  it('should keep working after a change times out while the setter is being found'
  , async function() {
    // The grant answers after the change has timed out
    var device = {
      sdk: 31
    , mode: 'NORMAL'
    , audioHelp: 'No shell command implementation.\n'
    , shellDelays: {
        'cmd audio': 9000
      , 'cmd notification allow_dnd jp.co.cyberagent.stf': 9000
      }
    }
    var connected = await connect(device)
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var started = Date.now()
    var settledAt = 0
    // As the ringer plugin asks
    var first = failure(withTimeout(connected.plugin.setRingerMode(wire.RingerMode.SILENT!), 30000))
      .then(function(err) {
        settledAt = Date.now()
        return err
      })
    // Made while the first waits on the grant, so it is skipped too
    await clock.tickAsync(10000)
    var second = failure(
      withTimeout(connected.plugin.setRingerMode(wire.RingerMode.VIBRATE!), 30000))

    for (var i = 0; i < 400 && !settledAt; ++i) {
      await clock.tickAsync(100)
    }
    expect(await first).to.have.property('message', 'Unable to set ringer mode in time')
    expect(settledAt - started).to.be.below(30000)
    // In small steps, so that a stream ends before a timer that follows it closely
    for (var k = 0; k < 300; ++k) {
      await clock.tickAsync(100)
    }
    expect(await second).to.have.property('message', 'Unable to set ringer mode in time')
    // Neither reached the service, not even once the grant answered
    expect(device.mode).to.equal('NORMAL')

    // A later change still goes through
    var third = withTimeout(connected.plugin.setRingerMode(wire.RingerMode.SILENT!), 30000)
    for (var j = 0; j < 400 && device.mode !== 'SILENT'; ++j) {
      await clock.tickAsync(100)
    }
    await third
    expect(device.mode).to.equal('SILENT')
    expect(connected.shellCommands.filter(function(command) {
      return command.indexOf('allow_dnd') !== -1
    })).to.have.length(1)
  })

  it('should skip a change that waited past its deadline instead of running it late'
  , async function() {
    var device = {
      sdk: 37
    , mode: 'NORMAL'
    , audioHelp: AUDIO_HELP_WITH_RINGER
    , shellDelays: {'cmd audio set-ringer-mode SILENT': 9000}
    , readDelay: 9000
    }
    var connected = await connect(device)
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var silent = failure(
      withTimeout(connected.plugin.setRingerMode(wire.RingerMode.SILENT!), 30000))
    var vibrate = failure(
      withTimeout(connected.plugin.setRingerMode(wire.RingerMode.VIBRATE!), 30000))

    for (var i = 0; i < 60; ++i) {
      await clock.tickAsync(1000)
    }
    expect(await silent).to.have.property('message', 'Unable to set ringer mode in time')
    expect(await vibrate).to.have.property('message', 'Unable to set ringer mode in time')
    // The command sent before the deadline still lands; the one after it never goes out
    expect(connected.shellCommands).to.not.include('cmd audio set-ringer-mode VIBRATE')
    expect(device.mode).to.equal('SILENT')
  })
})

describe('device service connection', function() {
  afterEach(function() {
    sinon.restore()
  })

  it('should fail at once when the service drops the connection instead of answering'
  , async function() {
    // As on a device where the grant did not take
    var device = {
      sdk: 31
    , mode: 'NORMAL'
    , audioHelp: 'No shell command implementation.\n'
    , serviceDropsConnection: true
    , grantIgnored: true
    }
    var connected = await connect(device)
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var settled = false
    var error = failure(connected.plugin.setRingerMode(wire.RingerMode.SILENT!))
      .then(function(err) {
        settled = true
        return err
      })

    // Well before the 10 s the request would otherwise time out in
    for (var i = 0; i < 20 && !settled; ++i) {
      await clock.tickAsync(10)
    }
    expect(settled).to.equal(true)
    expect(await error).to.have.property('message',
      'The service on the device closed the connection without answering')
    expect(device.mode).to.equal('NORMAL')
    // and the service is relaunched
    await clock.tickAsync(10)
    expect(connected.connections()).to.equal(2)
  })

  it('should hold a request made while the service is relaunched until it is back'
  , async function() {
    var device = {
      sdk: 31
    , mode: 'NORMAL'
    , audioHelp: 'No shell command implementation.\n'
    , serviceDropsConnection: true
    , grantIgnored: true
    , relaunchDelay: 1000
    }
    var connected = await connect(device)
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    var mode: PromiseLike<string> | null = null
    var error = failure(connected.plugin.setRingerMode(wire.RingerMode.SILENT!))
      .then(function(err) {
        // As the UI does to show the mode the device is left in
        mode = connected.plugin.getRingerMode()
        return err
      })

    for (var i = 0; i < 20 && !mode; ++i) {
      await clock.tickAsync(10)
    }
    expect(await error).to.have.property('message',
      'The service on the device closed the connection without answering')
    expect(connected.connections()).to.equal(1)
    await clock.tickAsync(1000)
    expect(await mode).to.equal('NORMAL')
    expect(connected.connections()).to.equal(2)
  })
})
