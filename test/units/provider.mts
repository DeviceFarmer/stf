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
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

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

describe('Provider', function() {
  var push: FakeSocket, sub: FakeSocket, procs: FakeProc[]
    , tracker: EventEmitter & {end: sinon.SinonSpy}
    , fork: sinon.SinonSpy, cleanup: (() => unknown) | null, slowKill: boolean
    , failFork: boolean, clock: sinon.SinonFakeTimers

  async function wait(ms: number) {
    await clock.tickAsync(ms)
    // A fake process that is killed exits in a real setImmediate
    await new Promise(resolve => setImmediate(resolve))
  }

  beforeEach(async function() {
    clock = sinon.useFakeTimers({
      now: Date.now(), toFake: ['setTimeout', 'clearTimeout', 'Date']
    })
    push = fakeSocket()
    sub = fakeSocket()
    tracker = Object.assign(new EventEmitter(), {end: sinon.spy()})
    procs = []
    cleanup = null
    slowKill = false
    failFork = false
    sinon.stub(zmqutil, 'socket').callsFake(function(type: string) {
      return (type === 'push' ? push : sub) as unknown as ReturnType<typeof zmqutil.socket>
    })
    sinon.stub(lifecycle, 'share')
    sinon.stub(lifecycle, 'observe').callsFake(function(fn) {
      cleanup = fn
    })
    sinon.stub(adbkit.Adb, 'createClient').returns({
      options: {}
    , trackDevices: function() {
        return Promise.resolve(tracker)
      }
    } as unknown as ReturnType<typeof adbkit.Adb.createClient>)
    fork = sinon.spy(function() {
      if (failFork) {
        throw new Error('cannot fork')
      }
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

    start()

    // Let the provider attach its listeners to the tracker
    await wait(10)
    tracker.emit('changeSet')
  })

  function start(endpoints: string[] = []) {
    provider({
      name: 'test-provider'
    , killTimeout: 1000
    , ports: [7400, 7401, 7402, 7403, 7404, 7405, 7406, 7407]
    , allowRemote: false
    , fork: fork
    , endpoints: {sub: endpoints, push: endpoints}
    , adbHost: '127.0.0.1'
    , adbPort: 5037
    })
  }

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
      expect(absences[0]!.providerChannel)
        .to.equal(sent(wire.DeviceIntroductionMessage)[0]!.provider.channel)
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

  it('should tell everyone about a release that the worker did not live to finish',
    async function() {
      const owner = {email: 'user@example.test', name: 'User', group: 'g', reservationId: 'r'}
      const message = wireutil.envelope(
        new wire.LeaveGroupMessage('serial1', owner, 'ungroup_request')).toString('base64')
      const leaves = () => sent(wire.LeaveGroupMessage)
        .map(leave => [leave.serial, leave.owner.reservationId, leave.reason])
      await online('serial1')
      procs[0]!.emit('message', {type: 'set farewell', message})
      expect(leaves()).to.eql([])
      procs[0]!.emit('exit', 1, null)
      await settle()
      expect(leaves()).to.eql([['serial1', 'r', 'ungroup_request']])

      // The next worker finishes its own
      await wait(1000)
      expect(procs).to.have.length(2)
      procs[1]!.emit('message', {type: 'set farewell', message})
      procs[1]!.emit('message', {type: 'set farewell', message: null})
      procs[1]!.emit('exit', 1, null)
      await settle()
      expect(leaves()).to.have.length(1)
    }
  )

  it('should give the next worker the session its device was not cleaned up after',
    async function() {
      const answers: unknown[] = []
      const ask = (index: number) => {
        const proc = Object.assign(procs[index]!, {send: (reply: unknown) => answers.push(reply)})
        proc.emit('message', {type: 'get session'})
      }
      const record = {owner: 'user@example.test', restorableUntil: 0}
      await online('serial1')
      ask(0)
      procs[0]!.emit('message', {type: 'set session', record})

      tracker.emit('remove', {id: 'serial1', type: 'device'})
      await settle()
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      await settle()
      ask(1)
      procs[1]!.emit('message', {type: 'set session', record: null})
      ask(1)

      expect(answers).to.deep.equal([null, record, null].map(function(saved) {
        return {type: 'session', record: saved}
      }))
    }
  )

  it('should limit how long a session can be given back from the end of the first worker',
    async function() {
      const session = async(index: number) => {
        let answer: {record: {restorableUntil: number | null}} | undefined
        Object.assign(procs[index]!, {send: (reply: typeof answer) => {
          answer = structuredClone(reply)
        }})
        procs[index]!.emit('message', {type: 'get session'})
        return answer!.record.restorableUntil
      }
      await online('serial1')
      procs[0]!.emit('message', {type: 'set session', record: {restorableUntil: null}})
      expect(await session(0)).to.equal(null)

      procs[0]!.emit('exit', null, 'SIGKILL')
      await wait(600)
      const until = await session(1)
      expect(until).to.be.within(Date.now() + 110000, Date.now() + 120000)

      procs[1]!.emit('exit', 1, null)
      await wait(1100)
      expect(await session(2)).to.equal(until)

      // Also when the provider stops the worker
      procs[2]!.emit('message', {type: 'set session', record: {restorableUntil: null}})
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await settle()
      expect(await session(3)).to.be.above(until!)
    }
  )

  describe('while a device has no worker that is ready', function() {
    const {ONLINE, OFFLINE, CONNECTING} = wire.DeviceStatus
    const statuses = () => sent(wire.DeviceStatusMessage).map(({status}) => status)

    async function served() {
      await online('serial1')
      procs[0]!.emit('message', 'ready')
      expect(statuses()).to.deep.equal([])
    }

    it('should not report it as online after the worker ended by itself', async function() {
      await served()
      procs[0]!.emit('exit', null, 'SIGKILL')
      await wait(600)
      expect(statuses()).to.deep.equal([CONNECTING])
      // The processor ignores it when another provider has the device by now
      expect(sent(wire.DeviceStatusMessage)[0]!.providerChannel)
        .to.equal(sent(wire.DeviceIntroductionMessage)[0]!.provider.channel)
      procs[1]!.emit('exit', 1, null)
      await wait(1100)
      expect(statuses()).to.deep.equal([CONNECTING, CONNECTING])
      procs[2]!.emit('message', 'ready')
      expect(statuses()).to.deep.equal([CONNECTING, CONNECTING, ONLINE])
      expect(sent(wire.DeviceAbsentMessage)).to.have.lengthOf(0)
    })

    it('should leave it to the next worker to report it after a cut off session', async function() {
      await served()
      const record = {restorableUntil: null, unavailable: false}
      procs[0]!.emit('message', {type: 'set session', record})
      procs[0]!.emit('exit', null, 'SIGKILL')
      await wait(600)
      const send = sinon.spy()
      Object.assign(procs[1]!, {send})
      procs[1]!.emit('message', {type: 'get session'})
      expect(send.firstCall.args[0].record.unavailable).to.equal(true)
      procs[1]!.emit('message', 'ready')
      expect(statuses()).to.deep.equal([CONNECTING])
    })

    it('should not report it as online when it comes back to adb', async function() {
      await served()
      slowKill = true
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await settle()
      // The old worker still shuts down
      expect(statuses()).to.deep.equal([OFFLINE, CONNECTING])
      procs[0]!.emit('exit', 0, null)
      await settle()
      expect(statuses()).to.deep.equal([OFFLINE, CONNECTING, CONNECTING])
      procs[1]!.emit('message', 'ready')
      expect(statuses().at(-1)).to.equal(ONLINE)
    })

    it('should not report it as online while somebody else stops its worker', async function() {
      await served()
      const send = sinon.spy()
      Object.assign(procs[0]!, {send})
      procs[0]!.emit('message', {type: 'stopping'})
      expect(statuses()).to.deep.equal([CONNECTING])
      expect(send.args.map(([reply]) => reply)).to.deep.equal([{type: 'stopping', restarts: true}])
      procs[0]!.emit('exit', 0, null)
      await wait(600)
      procs[1]!.emit('message', 'ready')
      expect(statuses()).to.deep.equal([CONNECTING, CONNECTING, ONLINE])
    })

    it('should not say that a worker which it stops itself starts again', async function() {
      await served()
      slowKill = true
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      const send = sinon.spy()
      Object.assign(procs[0]!, {send})
      procs[0]!.emit('message', {type: 'stopping'})
      expect(send.args.map(([reply]) => reply)).to.deep.equal([{type: 'stopping', restarts: false}])
      expect(statuses()).to.deep.equal([OFFLINE])
    })

    it('should not introduce it as online after a cut off session', async function() {
      await served()
      const record = {restorableUntil: null, unavailable: false}
      procs[0]!.emit('message', {type: 'set session', record})
      tracker.emit('remove', {id: 'serial1', type: 'device'})
      await settle()
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      await settle()
      const introduced = sent(wire.DeviceIntroductionMessage).map(({status}) => status)
      expect(introduced).to.deep.equal([ONLINE, CONNECTING])
      expect(record.unavailable).to.equal(true)
      // Another device has the serial now
      procs[1]!.emit('message', {type: 'set session', record: null})
      procs[1]!.emit('message', 'ready')
      expect(statuses()).to.deep.equal([ONLINE])
    })

    it('should not hide that adb lost it', async function() {
      await served()
      procs[0]!.emit('exit', 1, null)
      await wait(10)
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await settle()
      expect(statuses()).to.deep.equal([CONNECTING, OFFLINE])
    })
  })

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
      const channel = sent(wire.DeviceIntroductionMessage)[0]!.provider.channel
      expect(sent(wire.DeviceAbsentMessage).at(-1)!.providerChannel).to.equal(channel)
      await settle()
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(absences)

      // The new worker is the one the provider keeps track of
      slowKill = false
      await cleanup!()
      cleanup = null
      expect(sent(wire.DeviceAbsentMessage).slice(absences).map(event => event.providerChannel))
        .to.deep.equal([channel, channel])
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

  ;([
    ['crashed', proc => proc.emit('exit', 1, null)]
  , ['was killed', proc => proc.emit('exit', null, 'SIGKILL')]
  , ['exited without an error', proc => proc.emit('exit', 0, null)]
    // Without an exit, as there never was a process
  , ['could not be started', proc => {
      proc.exited = true
      proc.emit('error', new Error('spawn node EAGAIN'))
    }]
  ] as [string, (proc: FakeProc) => unknown][]).forEach(function([how, end]) {
    it('should start a worker again that ' + how, async function() {
      await online('serial1')

      end(procs[0]!)
      await wait(300)
      expect(fork.calledOnce).to.equal(true)
      await wait(400)

      expect(fork.calledTwice).to.equal(true)
      expect(alive()).to.deep.equal([procs[1]])
      expect(sent(wire.DeviceAbsentMessage)).to.have.length(0)
    })
  })

  it('should keep a worker through a lost device tracker', async function() {
    await online('serial1')
    tracker.emit('error', new Error('Connection closed'))
    tracker = Object.assign(new EventEmitter(), {end: sinon.spy()})
    await wait(600)
    tracker.emit('add', {id: 'serial1', type: 'device'})
    tracker.emit('changeSet')
    await settle()
    expect(fork.calledOnce).to.equal(true)
    expect(sent(wire.DeviceIntroductionMessage)).to.have.length(1)

    tracker.emit('remove', {id: 'serial1', type: 'device'})
    await settle()
    expect(alive()).to.have.length(0)
  })

  it('should not take a failed message to a worker for its end', async function() {
    await online('serial1')
    Object.assign(procs[0]!, {pid: 1234})
    procs[0]!.emit('error', new Error('write EPIPE'))
    await wait(700)
    expect(fork.calledOnce).to.equal(true)
  })

  describe('with a worker that keeps ending', function() {
    beforeEach(async function() {
      await online('serial1')
    })

    // How long it takes until the next worker starts, to 100 ms
    async function untilRestart() {
      const count = procs.length
      let waited = 0
      while (procs.length === count && waited < 200000) {
        await wait(100)
        waited += 100
      }
      return waited
    }

    async function endAndRestart() {
      procs.at(-1)!.emit('exit', 1, null)
      return untilRestart()
    }

    it('should wait longer each time, until one was ready for a while', async function() {
      const waits: number[] = []
      for (let i = 0; i < 9; i++) {
        // Ready is not enough, and neither is a start that takes long
        if (i % 2) {
          procs.at(-1)!.emit('message', 'ready')
        }
        else {
          await wait(70000)
        }
        waits.push(await endAndRestart())
      }
      expect(waits).to.eql([500, 1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000])

      procs.at(-1)!.emit('message', 'ready')
      await wait(60000)
      expect(await endAndRestart()).to.equal(500)
    })

    it('should count anew after a ready worker that the provider stopped', async function() {
      await endAndRestart()
      await endAndRestart()
      procs.at(-1)!.emit('message', 'ready')
      await wait(60000)
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await wait(200)
      procs.at(-1)!.emit('exit', 0, null)
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await untilRestart()
      expect(await endAndRestart()).to.equal(500)
    })

    it('should start one at once when the device comes back', async function() {
      for (let i = 0; i < 8; i++) {
        await endAndRestart()
      }
      procs.at(-1)!.emit('exit', 1, null)
      tracker.emit('change', {id: 'serial1', type: 'offline'})
      await wait(100000)
      expect(alive()).to.have.length(0)
      tracker.emit('change', {id: 'serial1', type: 'device'})
      expect(await untilRestart()).to.equal(100)

      procs.at(-1)!.emit('exit', 1, null)
      await wait(1000)
      tracker.emit('remove', {id: 'serial1', type: 'device'})
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      expect(await untilRestart()).to.equal(100)
      await wait(100000)
      expect(alive()).to.have.length(1)
    })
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

  it('should report its devices as absent around the stop of their workers', async function() {
    await online('serial1')
    tracker.emit('add', {id: 'serial2', type: 'offline'})
    tracker.emit('add', {id: 'serial3', type: 'device'})
    register('serial2')
    register('serial3')
    tracker.emit('remove', {id: 'serial3', type: 'device'})
    await settle()
    // Not acknowledged yet
    tracker.emit('add', {id: 'serial4', type: 'device'})
    push.send.resetHistory()

    const done = cleanup!()
    cleanup = null
    // The provider would exit before it kills a worker that hangs if it did this any later
    expect(procs[0]!.kill.calledWith('SIGTERM')).to.equal(true)
    const absences = () => sent(wire.DeviceAbsentMessage).map(({serial}) => serial)
    expect(absences()).to.deep.equal(['serial1', 'serial2'])
    expect(push.send.lastCall.calledBefore(procs[0]!.kill.firstCall)).to.equal(true)
    await done
    expect(absences()).to.deep.equal(['serial1', 'serial2', 'serial1', 'serial2'])
    // That would drop what is not sent yet
    expect(push.close.called).to.equal(false)
  })

  it('should send what is left before it shuts down without a worker', async function() {
    tracker.emit('add', {id: 'serial1', type: 'offline'})
    register('serial1')
    await settle()
    let flushed = false
    push.send = sinon.spy(() => setImmediate(() => {
      flushed = true
    }))
    await cleanup!()
    cleanup = null
    expect(flushed).to.equal(true)
  })

  it('should kill a worker that does not stop in time, and then forget it', async function() {
    await online('serial1')
    slowKill = true

    tracker.emit('change', {id: 'serial1', type: 'offline'})
    await wait(1300)
    expect(procs[0]!.kill.args).to.eql([['SIGTERM'], ['SIGKILL']])
    expect(sent(wire.DeviceAbsentMessage)).to.have.length(0)

    await wait(1000)
    expect(sent(wire.DeviceAbsentMessage)).to.have.length(1)
    tracker.emit('change', {id: 'serial1', type: 'device'})
    await settle()
    expect(fork.calledTwice).to.equal(true)
  })

  // One provider runs the workers of all its devices
  describe('when one device fails', function() {
    function failingSend(times: number) {
      var send = push.send
      var left = times
      push.send = sinon.spy(function(...args: unknown[]) {
        if (left-- > 0) {
          throw new Error('cannot send')
        }
        return send(...args)
      })
    }

    it('should survive an introduction that cannot be sent', async function() {
      expect(await unhandledRejections(async function() {
        failingSend(1)
        tracker.emit('add', {id: 'serial1', type: 'device'})
        tracker.emit('change', {id: 'serial1', type: 'offline'})
        await wait(10)
      })).to.eql([])
      await online('serial2')
    })

    it('should survive a change and a removal that cannot be sent', async function() {
      await online('serial1')
      expect(await unhandledRejections(async function() {
        failingSend(2)
        tracker.emit('change', {id: 'serial1', type: 'offline'})
        tracker.emit('remove', {id: 'serial1', type: 'offline'})
        await wait(10)
      })).to.eql([])
      expect(alive()).to.have.length(1)
    })

    it('should start a new worker when the end of the old one cannot be sent', async function() {
      await online('serial1')
      expect(await unhandledRejections(async function() {
        slowKill = true
        tracker.emit('change', {id: 'serial1', type: 'offline'})
        await settle()
        failingSend(1)
        procs[0]!.emit('exit', 0, null)
        await wait(700)
      })).to.eql([])
      // It was stopped on purpose
      expect(fork.calledOnce).to.equal(true)
      tracker.emit('change', {id: 'serial1', type: 'device'})
      await settle()
      expect(fork.calledTwice).to.equal(true)
    })

    it('should survive a worker that cannot be started, and keep its ports', async function() {
      failFork = true
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      await settle()
      expect(fork.calledOnce).to.equal(true)

      failFork = false
      await wait(500)
      expect(alive()).to.have.length(1)
      expect(fork.secondCall.args[1]).to.eql([7400, 7401, 7402, 7403])
    })

    it('should survive a restart that cannot fork', async function() {
      await online('serial1')
      expect(await unhandledRejections(async function() {
        failFork = true
        procs[0]!.emit('exit', 1, null)
        await wait(700)
      })).to.eql([])
      expect(fork.calledTwice).to.equal(true)
    })

    it('should survive a replugged device that cannot fork', async function() {
      await online('serial1')
      slowKill = true
      tracker.emit('remove', {id: 'serial1', type: 'device'})
      await wait(10)
      tracker.emit('add', {id: 'serial1', type: 'device'})
      register('serial1')
      await settle()
      expect(await unhandledRejections(async function() {
        failFork = true
        procs[0]!.emit('exit', null, 'SIGTERM')
        await wait(10)
      })).to.eql([])
      expect(fork.calledTwice).to.equal(true)
    })
  })

  it('should connect to its endpoints', async function() {
    start(['tcp://127.0.0.1:7150'])
    await wait(20)
    expect(push.connect.args).to.eql([['tcp://127.0.0.1:7150']])
    expect(sub.connect.args).to.eql([['tcp://127.0.0.1:7150']])
  })

  // The first is refused by the unit, the second makes the URL parser throw
  ;['no-protocol', 'tcp://%zz@a'].forEach(function(endpoint) {
    it('should give up on the invalid endpoint ' + endpoint, async function() {
      const fatal = sinon.stub(lifecycle, 'fatal')
      expect(await unhandledRejections(async function() {
        start([endpoint])
        await wait(20)
      })).to.eql([])
      expect(fatal.callCount).to.equal(2)
    })
  })
})
