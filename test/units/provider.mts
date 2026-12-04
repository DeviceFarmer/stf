import EventEmitter from 'node:events'
import type {ChildProcess} from 'node:child_process'

import {expect} from 'chai'
import sinon from 'sinon'
import adbkit from '@devicefarmer/adbkit'

import provider from '../../lib/units/provider/index.js'
import lifecycle from '../../lib/util/lifecycle.js'
import zmqutil from '../../lib/util/zmqutil.js'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'

type FakeSocket = EventEmitter & {
  connect: sinon.SinonSpy
  subscribe: sinon.SinonSpy
  send: sinon.SinonSpy
  close: sinon.SinonSpy
}

type FakeProc = EventEmitter & {kill: sinon.SinonSpy, exited: boolean}

function fakeSocket() {
  var socket = new EventEmitter() as FakeSocket
  socket.connect = sinon.spy()
  socket.subscribe = sinon.spy()
  socket.send = sinon.spy()
  socket.close = sinon.spy()
  return socket
}

function wait(ms: number) {
  return new Promise(function(resolve) {
    setTimeout(resolve, ms)
  })
}

describe('Provider', function() {
  var push: FakeSocket, sub: FakeSocket, tracker: EventEmitter, procs: FakeProc[]
    , fork: sinon.SinonSpy, cleanup: (() => unknown) | null, slowKill: boolean

  beforeEach(async function() {
    push = fakeSocket()
    sub = fakeSocket()
    tracker = new EventEmitter()
    procs = []
    cleanup = null
    slowKill = false
    sinon.stub(zmqutil, 'socket').callsFake(function(type: string) {
      return (type === 'push' ? push : sub) as unknown as ReturnType<typeof zmqutil.socket>
    })
    sinon.stub(lifecycle, 'share')
    sinon.stub(lifecycle, 'observe').callsFake(function(fn) {
      cleanup = fn
    })
    sinon.stub(adbkit.Adb, 'createClient').returns({
      trackDevices: function() {
        return Promise.resolve(tracker)
      }
    } as unknown as ReturnType<typeof adbkit.Adb.createClient>)
    fork = sinon.spy(function() {
      var proc = new EventEmitter() as FakeProc
      proc.exited = false
      proc.on('exit', function() {
        proc.exited = true
      })
      proc.kill = sinon.spy(function(signal: NodeJS.Signals) {
        // A slow worker takes its time to shut down; the test makes it exit
        if (slowKill) {
          return
        }
        setImmediate(function() {
          proc.emit('exit', null, signal)
        })
      })
      procs.push(proc)
      return proc as unknown as ChildProcess
    })

    provider({
      name: 'test-provider'
    , killTimeout: 1000
    , ports: [7400, 7401, 7402, 7403, 7404, 7405, 7406, 7407]
    , allowRemote: false
    , fork: fork
    , endpoints: {sub: [], push: []}
    , adbHost: '127.0.0.1'
    , adbPort: 5037
    })

    // Let the provider attach its listeners to the tracker
    await wait(10)
  })

  afterEach(async function() {
    // Let workers that are still shutting down exit
    slowKill = false
    procs.forEach(function(proc) {
      if (!proc.exited && proc.kill.called) {
        proc.emit('exit', null, 'SIGTERM')
      }
    })
    if (cleanup) {
      await cleanup()
    }
    sinon.restore()
  })

  function sent<T>(type: {$code: number, decode(buffer: Uint8Array): T}): T[] {
    return push.send.args
      .map(function(args) {
        return wire.Envelope.decode(args[0][1])
      })
      .filter(function(envelope) {
        return envelope.type === type.$code
      })
      .map(function(envelope) {
        return type.decode(envelope.message)
      })
  }

  function register(serial: string) {
    sub.emit('message', 'channel', wireutil.envelope(new wire.DeviceRegisteredMessage(serial)))
  }

  // check() waits 100ms before it starts or stops a worker
  function settle() {
    return wait(200)
  }

  function alive() {
    return procs.filter(function(proc) {
      return !proc.exited
    })
  }

  async function online(serial: string) {
    tracker.emit('add', {id: serial, type: 'device'})
    register(serial)
    await settle()
    expect(fork.calledOnce).to.equal(true)
  }

  it('should introduce a device first seen in an unsupported adb state', async function() {
    tracker.emit('add', {id: 'serial1', type: 'recovery'})

    var introductions = sent(wire.DeviceIntroductionMessage)
    expect(introductions).to.have.length(1)
    expect(introductions[0]!.serial).to.equal('serial1')
    expect(introductions[0]!.status).to.equal(wire.DeviceStatus.OFFLINE)

    register('serial1')
    await settle()
    expect(fork.called).to.equal(false)

    tracker.emit('change', {id: 'serial1', type: 'device'})
    await settle()
    var statuses = sent(wire.DeviceStatusMessage)
    expect(statuses).to.have.length(1)
    expect(statuses[0]!.status).to.equal(wire.DeviceStatus.ONLINE)
    expect(fork.calledOnce).to.equal(true)
  })

  it('should forget a device that is removed while in an unsupported adb state',
    async function() {
      tracker.emit('add', {id: 'serial1', type: 'no permissions (missing udev rules)'})
      register('serial1')
      await settle()

      tracker.emit('remove', {id: 'serial1', type: 'no permissions (missing udev rules)'})
      await settle()

      var absences = sent(wire.DeviceAbsentMessage)
      expect(absences).to.have.length(1)
      expect(absences[0]!.serial).to.equal('serial1')
    }
  )

  it('should stop the worker when an online device switches to an unsupported adb state',
    async function() {
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      await settle()
      expect(fork.calledOnce).to.equal(true)

      tracker.emit('change', {id: 'serial1', type: 'recovery'})
      await settle()

      var statuses = sent(wire.DeviceStatusMessage)
      expect(statuses).to.have.length(1)
      expect(statuses[0]!.status).to.equal(wire.DeviceStatus.OFFLINE)
      expect(procs[0]!.kill.calledWith('SIGTERM')).to.equal(true)

      tracker.emit('change', {id: 'serial1', type: 'device'})
      await settle()

      // One worker again, the first one is gone
      expect(fork.calledTwice).to.equal(true)
      expect(procs[1]!.kill.called).to.equal(false)
    }
  )

  it('should keep the worker when a device flaps back online within the debounce window',
    async function() {
      await online('serial1')

      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await wait(20)
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await settle()

      expect(fork.calledOnce).to.equal(true)
      expect(procs[0]!.kill.called).to.equal(false)
      expect(alive()).to.have.length(1)
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(0)
    }
  )

  it('should not start a second worker when the device switches between online types',
    async function() {
      await online('serial1')

      tracker.emit('change', {id: 'serial1', type: 'emulator'})
      await settle()

      expect(fork.calledOnce).to.equal(true)
      expect(alive()).to.have.length(1)
    }
  )

  it('should wait for a stopping worker to exit before starting a new one',
    async function() {
      await online('serial1')
      slowKill = true

      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      expect(procs[0]!.kill.calledWith('SIGTERM')).to.equal(true)

      // Back online while the old worker is still shutting down
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await settle()
      expect(fork.calledOnce).to.equal(true)

      var absencesBefore = sent(wire.DeviceAbsentMessage).length
      procs[0]!.emit('exit', null, 'SIGTERM')
      await wait(10)

      // Exactly one live worker, the new one
      expect(fork.calledTwice).to.equal(true)
      expect(alive()).to.deep.equal([procs[1]])

      // The old worker's retirement is reported before the new one starts,
      // never while the new one runs
      var absences = sent(wire.DeviceAbsentMessage).length
      expect(absences).to.equal(absencesBefore + 1)
      await settle()
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(absences)

      // The new worker is the one the provider keeps track of
      slowKill = false
      await cleanup!()
      cleanup = null
      expect(procs[1]!.kill.calledWith('SIGTERM')).to.equal(true)
      expect(procs[0]!.kill.callCount).to.equal(1)
      expect(alive()).to.have.length(0)
    }
  )

  it('should not start a new worker when a stopping worker exits and the device stays offline',
    async function() {
      await online('serial1')
      slowKill = true

      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await wait(150)
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()

      procs[0]!.emit('exit', null, 'SIGTERM')
      await settle()

      expect(fork.calledOnce).to.equal(true)
      expect(alive()).to.have.length(0)
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(1)
    }
  )

  it('should restart a worker that crashed', async function() {
    await online('serial1')

    procs[0]!.emit('exit', 1, null)
    await wait(700)

    expect(fork.calledTwice).to.equal(true)
    expect(alive()).to.deep.equal([procs[1]])
    expect(sent(wire.DeviceAbsentMessage)).to.have.length(0)
  })

  it('should run one worker when the device flaps while a crashed worker restarts',
    async function() {
      await online('serial1')

      procs[0]!.emit('exit', 1, null)
      await wait(50)
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await wait(700)

      expect(fork.calledTwice).to.equal(true)
      expect(alive()).to.deep.equal([procs[1]])
    }
  )

  it('should wait for the old worker to exit when a device is unplugged and plugged back in',
    async function() {
      await online('serial1')
      slowKill = true

      tracker.emit('remove', {id: 'serial1', type: 'device'})
      await wait(50)
      expect(procs[0]!.kill.calledWith('SIGTERM')).to.equal(true)
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(1)

      // Plugged back in while the old worker is still shutting down
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      await settle()
      expect(fork.calledOnce).to.equal(true)

      procs[0]!.emit('exit', null, 'SIGTERM')
      await wait(10)

      // Exactly one live worker, the new one, and the removal was reported once
      expect(fork.calledTwice).to.equal(true)
      expect(alive()).to.deep.equal([procs[1]])
      await settle()
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(1)

      // The new worker is the one the provider keeps track of
      slowKill = false
      await cleanup!()
      cleanup = null
      expect(procs[1]!.kill.calledWith('SIGTERM')).to.equal(true)
      expect(procs[0]!.kill.callCount).to.equal(1)
      expect(alive()).to.have.length(0)
    }
  )

  it('should not let a crashed worker of an unplugged device restart or clean up after a replug',
    async function() {
      await online('serial1')

      procs[0]!.emit('exit', 1, null)
      await wait(50)
      tracker.emit('remove', {id: 'serial1', type: 'device'})
      await wait(10)
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      await wait(700)

      // One new worker, started once the crashed one was released
      expect(fork.calledTwice).to.equal(true)
      expect(alive()).to.deep.equal([procs[1]])
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(1)

      // The new worker is the one the provider keeps track of
      await cleanup!()
      cleanup = null
      expect(procs[1]!.kill.calledWith('SIGTERM')).to.equal(true)
      expect(alive()).to.have.length(0)
    }
  )

  it('should not kill a stopping worker twice when the device flaps offline again',
    async function() {
      await online('serial1')
      slowKill = true

      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await settle()
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()

      expect(procs[0]!.kill.callCount).to.equal(1)

      procs[0]!.emit('exit', null, 'SIGTERM')
      await settle()
      expect(fork.calledOnce).to.equal(true)
      expect(alive()).to.have.length(0)
    }
  )

  it('should not restart a crashed worker after the provider shuts down', async function() {
    await online('serial1')

    procs[0]!.emit('exit', 1, null)
    await wait(50)
    await cleanup!()
    cleanup = null
    await wait(700)

    expect(fork.calledOnce).to.equal(true)
    expect(alive()).to.have.length(0)
  })
})
