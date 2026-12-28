import EventEmitter from 'node:events'
import net, {type AddressInfo} from 'node:net'
import {Duplex, PassThrough} from 'node:stream'

import adbkit from '@devicefarmer/adbkit'
import {expect} from 'chai'
import sinon from 'sinon'

import {unhandledRejections} from '../helpers/unhandled-rejections.mts'
import adbutil from '../../lib/util/adbutil.js'
import lifecycle from '../../lib/util/lifecycle.js'
import touchPlugin from '../../lib/units/device/plugins/touch/index.js'
import screenPlugin from '../../lib/units/device/plugins/screen/stream.js'
import capturePlugin from '../../lib/units/device/plugins/screen/capture.js'
import wire from '../../lib/wire/index.js'
import createRouter from '../../lib/wire/router.js'
import wireutil from '../../lib/wire/util.js'

const pid = 4242
const target = {id: 0, width: 100, height: 200, rotation: 0, revision: 'only'}

function minicapBanner() {
  const data = Buffer.alloc(24)
  data[0] = 1
  data[1] = 24
  data.writeUInt32LE(pid, 2)
  for (const [i, size] of [100, 200, 100, 200].entries()) {
    data.writeUInt32LE(size, 6 + i * 4)
  }
  return data
}

// The service on the phone: a shell that keeps it running and the socket it listens on
function service(name: 'minitouch' | 'minicap') {
  const banner = name === 'minitouch' ? `v 1\n^ 10 100 200 255\n$ ${pid}\n` : minicapBanner()
  const state = {
    outputs: [] as PassThrough[]
  , sockets: [] as Array<Duplex & {written: string}>
  , kills: [] as string[]
  , connects: 0
  , banner: banner as string | Buffer | null
  , run: async() => {
      const output = new PassThrough()
      if (name === 'minicap') {
        output.write(`PID: ${pid}\n`)
      }
      state.outputs.push(output)
      return output
    }
  , connect: async(): Promise<Duplex> => {
      const socket = Object.assign(new Duplex({
        read() {}
      , write(chunk, _encoding, done) {
          socket.written += chunk
          done()
        }
      , final(done) {
          socket.push(null)
          done()
        }
      }), {written: ''})
      if (state.banner) {
        socket.push(state.banner)
      }
      state.sockets.push(socket)
      return socket
    }
  , kill: async(_signal: string): Promise<void> => {
      state.outputs.at(-1)!.end()
    }
  }
  const adb = {
    Parser: adbkit.Parser
  , util: {readAll: async() => Buffer.from('gone')}
  , openLocal: (_serial: string, path: string) => {
      expect(path).to.equal('localabstract:' + name)
      state.connects += 1
      return state.connect()
    }
  , shell: (_serial: string, args: string | unknown[]) => {
      const command = [args].flat().join(' ')
      if (command.includes('[ -e /proc/')) {
        return Promise.resolve()
      }
      state.kills.push(command)
      return state.kill(command)
    }
  }
  return {state, adb}
}

describe('Screen and touch services on the device', function() {
  let clock: sinon.SinonFakeTimers
    , fatal: sinon.SinonStub
    , observers: sinon.SinonStub

  beforeEach(function() {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    fatal = sinon.stub(lifecycle, 'fatal')
    observers = sinon.stub(lifecycle, 'observe')
  })

  afterEach(async function() {
    for (const [stop] of observers.args) {
      stop()
    }
    await pass(20000)
    sinon.restore()
    clock.restore()
  })

  // Streams need real turns of the event loop between the timers
  async function pass(ms: number) {
    for (let i = 0; i < 12; ++i) {
      await new Promise(resolve => setImmediate(resolve))
    }
    await clock.tickAsync(ms)
    for (let i = 0; i < 12; ++i) {
      await new Promise(resolve => setImmediate(resolve))
    }
  }

  // For tests with real connections, where the clock has to follow the real time. On Linux, for
  // example, a banner arrives 40 ms after the answer before it, once that is acknowledged.
  async function until(done: () => boolean, server: net.Server) {
    const began = performance.now()
    let passed = 0
    while (!done() && server.listening && passed < 10000) {
      await new Promise(resolve => setImmediate(resolve))
      const now = Math.floor(performance.now() - began)
      await clock.tickAsync(now - passed)
      passed = now
    }
    expect(done()).to.equal(true)
  }

  // Without a server to connect to, the client would start one
  function adbClient(server: net.Server) {
    const adb = adbutil({adbHost: '127.0.0.1', adbPort: (server.address() as AddressInfo).port})
    Object.assign((adb.client as any).options, {bin: 'false'})
    return adb
  }

  function startTouch(
    {state, adb}: ReturnType<typeof service>, router: unknown = new EventEmitter()
  , group = new EventEmitter(), posture = {supported: true}
  , display = Object.assign(new EventEmitter(), {properties: target, target})
  ) {
    return (touchPlugin as any).invoke({serial: 'test'}, adb, router
    , {run: () => state.run()}, {get: (_flag: string, value: string) => value}
    , group, display, posture)
  }

  async function startScreen({state, adb}: ReturnType<typeof service>, grabber = 'minicap-apk') {
    const grabbers: string[] = []
    const display = Object.assign(new EventEmitter(), {
      properties: target, target, refresh: async() => {}
    })
    const producer = await (screenPlugin as any).invoke({
      serial: 'test', screenGrabber: 'auto', screenFrameRate: 0, screenJpegQuality: 80
    }, adb, {grabber, run: (mode: string) => {
      grabbers.push(mode)
      return state.run()
    }}, display, {publicPort: 0}, new EventEmitter(), {on: () => {}}, {}
    , Object.assign(new EventEmitter(), {supported: false}), {setRotationHandler: () => {}}
    , {path: null, available: false}, {level: 30})
    return Object.assign(producer, {grabbers})
  }

  async function failure(promise: Promise<unknown>) {
    return promise.then(() => 'started', (err: Error) => err.message)
  }

  describe('touch', function() {
    it('sends what was queued during a restart to the new connection', async function() {
      const device = service('minitouch')
      const touch = await startTouch(device)
      touch.tap({contact: 0, x: 0.5, y: 0.5, pressure: 1})
      expect(device.state.sockets[0]!.written).to.contain('d 0 50 100 255\nc\n')
      touch.restart()
      touch.tap({contact: 1, x: 0.1, y: 0.1, pressure: 1})
      await pass(0)
      expect(device.state.kills).to.deep.equal([`kill -15 ${pid}`])
      expect(device.state.sockets).to.have.length(2)
      expect(device.state.sockets[1]!.written).to.contain('d 1 10 20 255\nc\n')
      expect(device.state.sockets[0]!.written).not.to.contain('d 1 ')
      sinon.assert.notCalled(fatal)
    })

    it('knows the panel when "wm size" is in effect at the start', async function() {
      const device = service('minitouch')
      device.adb.util.readAll = async() =>
        Buffer.from('Physical size: 1000x2000\nOverride size: 1000x1000\n')
      device.state.kill = async() => {}
      const override = {...target, width: 1000, height: 1000}
      const display = Object.assign(new EventEmitter(), {properties: override, target: override})
      const touch = await startTouch(device, undefined, undefined, {supported: false}, display)
      // The square picture is in the middle half of the panel
      touch.tap({contact: 0, x: 0.5, y: 0, pressure: 1})
      expect(device.state.sockets[0]!.written).to.contain('d 0 50 50 255\n')
      // After "wm size reset", it fills the panel
      display.target = {...target, width: 1000, height: 2000}
      touch.tap({contact: 0, x: 0.5, y: 0, pressure: 1})
      expect(device.state.sockets[0]!.written).to.contain('d 0 50 0 255\n')
    })

    it('takes no gestures of the owner once the release begins', async function() {
      const device = service('minitouch')
      const router = createRouter()
      const group = new EventEmitter()
      await startTouch(device, router, group)
      let gestures = 0
      const gesture = () => {
        const source = '01234567-89ab-cdef-0123-456789abcdef'
        const identity = {gestureId: `${source}:${++gestures}:${Date.now()}`, reservationId: 'r'}
        const messages = [new wire.GestureStartMessage({seq: 0, ...identity})
        , new wire.TouchDownMessage({seq: 1, contact: 0, x: 0.5, y: 0.5, ...identity})
        , new wire.TouchCommitMessage({seq: 2, ...identity})
        , new wire.TouchUpMessage({seq: 3, contact: 0, ...identity})
        , new wire.TouchCommitMessage({seq: 4, ...identity})
        , new wire.GestureStopMessage({seq: 5, ...identity})]
        messages.forEach(message => router.handler()('', wireutil.envelope(message)))
        return device.state.sockets[0]!.written.split('d 0 50 100').length - 1
      }
      group.emit('join', {reservationId: 'r'})
      expect(gesture()).to.equal(1)
      group.emit('leaving')
      expect(gesture()).to.equal(1)
      group.emit('join', {reservationId: 'r'})
      expect(gesture()).to.equal(2)
    })

    it('waits longer each time while the service is not listening yet', async function() {
      const device = service('minitouch')
      const connect = device.state.connect
      device.state.connect = () => device.state.connects < 4 ?
        Promise.reject(new Error('closed')) : connect()
      const started = startTouch(device)
      const connects = []
      for (const ms of [99, 1, 199, 1, 399, 1]) {
        await pass(ms)
        connects.push(device.state.connects)
      }
      expect(connects).to.deep.equal([1, 2, 2, 3, 3, 4])
      await started
    })

    it('gives up after 7 attempts to connect', async function() {
      const device = service('minitouch')
      device.state.connect = () => Promise.reject(new Error('closed'))
      const started = failure(startTouch(device))
      await pass(6300)
      expect(await started).to.equal('closed')
      expect(device.state.connects).to.equal(7)
    })

    it('does not try again after another error', async function() {
      const device = service('minitouch')
      device.state.connect = () => Promise.reject(new Error('device offline'))
      expect(await failure(startTouch(device))).to.equal('device offline')
      expect(device.state.connects).to.equal(1)
    })

    for (const [what, ms, change] of [
      ['launch', 10000, (state: any) => {
        state.run = () => new Promise(() => {})
      }]
    , ['connection', 10000, (state: any) => {
        state.connect = () => new Promise(() => {})
      }]
    , ['banner', 2000, (state: any) => {
        state.banner = null
      }]
    ] as const) {
      it(`gives up when the ${what} takes too long`, async function() {
        const device = service('minitouch')
        change(device.state)
        let message: string | undefined
        const unhandled = await unhandledRejections(async() => {
          const started = failure(startTouch(device)).then(reason => {
            message = reason
          })
          await pass(ms - 1)
          expect(message).to.equal(undefined)
          await pass(1)
          await started
        })
        expect(message).to.equal('operation timed out')
        expect(unhandled).to.have.length(0)
        expect(device.state.outputs.every(output => output.writableEnded)).to.equal(true)
      })
    }

    it('kills a service that ignores the request to stop, then ends its shell', async function() {
      const device = service('minitouch')
      const touch = await startTouch(device)
      device.state.kill = async() => {}
      touch.restart()
      await pass(1999)
      expect(device.state.kills).to.deep.equal([`kill -15 ${pid}`])
      await pass(1)
      expect(device.state.kills).to.deep.equal([`kill -15 ${pid}`, `kill -9 ${pid}`])
      expect(device.state.outputs[0]!.writableEnded).to.equal(false)
      await pass(2000)
      expect(device.state.outputs[0]!.writableEnded).to.equal(true)
      expect(device.state.sockets).to.have.length(2)
      sinon.assert.notCalled(fatal)
    })

    it('ends the shell at once when the kill command fails', async function() {
      const device = service('minitouch')
      const touch = await startTouch(device)
      device.state.kill = () => Promise.reject(new Error('device offline'))
      const unhandled = await unhandledRejections(async() => {
        touch.restart()
        await pass(0)
      })
      expect(unhandled).to.have.length(0)
      expect(device.state.kills).to.have.length(1)
      expect(device.state.sockets).to.have.length(2)
    })

    it('is fatal when the connection can not be closed', async function() {
      const device = service('minitouch')
      const touch = await startTouch(device)
      device.state.sockets[0]!._final = () => {}
      touch.restart()
      await pass(1999)
      sinon.assert.notCalled(fatal)
      await pass(1)
      sinon.assert.calledOnce(fatal)
    })

    describe('when minitouch dies', function() {
      type Device = ReturnType<typeof service>
      const down = {contact: 0, x: 0.5, y: 0.5, pressure: 1}

      // The next connections are to the minitouch that is going away: they end without a banner
      function dying({state}: Device, times: number) {
        const {connect} = state
        const from = state.connects
        state.connect = async() => {
          const {banner} = state
          const early = state.connects <= from + times
          state.banner = early ? null : banner
          const socket = await connect()
          state.banner = banner
          if (early) {
            socket.push(null)
          }
          return socket
        }
      }

      it('connects again when the first connection ends without a banner', async function() {
        const device = service('minitouch')
        await startTouch(device)
        dying(device, 1)
        device.state.outputs[0]!.end()
        await pass(99)
        expect(device.state.connects).to.equal(2)
        await pass(1)
        expect(device.state.connects).to.equal(3)
        await pass(20000)
        // One new minitouch, and no other restart because of the connection that ended
        expect(device.state.outputs).to.have.length(2)
        expect(device.state.connects).to.equal(3)
        expect(device.state.sockets[1]!.destroyed).to.equal(true)
        expect(device.state.kills).to.have.length(0)
        sinon.assert.notCalled(fatal)
      })

      it('sends what was queued meanwhile once, after several failures', async function() {
        const device = service('minitouch')
        const touch = await startTouch(device)
        dying(device, 4)
        device.state.outputs[0]!.end()
        await pass(0)
        touch.tap(down)
        await pass(1499)
        expect(device.state.sockets).to.have.length(5)
        await pass(1)
        expect(device.state.sockets).to.have.length(6)
        expect(device.state.sockets.slice(0, 5).map(socket => socket.written).join('')).to.equal('')
        expect(device.state.sockets[5]!.written).to.equal('d 0 50 100 255\nc\nu 0\nc\n')
        sinon.assert.notCalled(fatal)
      })

      it('launches minitouch again when the new one could not listen yet', async function() {
        const device = service('minitouch')
        const touch = await startTouch(device)
        dying(device, 1)
        device.state.outputs[0]!.end()
        await pass(0)
        expect(device.state.outputs).to.have.length(2)
        device.state.outputs[1]!.end('binding socket: Address already in use\n')
        await pass(100)
        expect(device.state.outputs).to.have.length(3)
        touch.tap(down)
        expect(device.state.sockets.at(-1)!.written).to.contain('d 0 ')
        await pass(20000)
        expect(device.state.outputs).to.have.length(3)
        sinon.assert.notCalled(fatal)
      })

      it('launches minitouch again when it exits while another one answers', async function() {
        const device = service('minitouch')
        const {run} = device.state
        device.state.run = async() => {
          const output = await run()
          if (device.state.outputs.length === 1) {
            output.end()
            output.resume()
          }
          return output
        }
        const started = startTouch(device)
        await pass(100)
        await started
        expect(device.state.outputs).to.have.length(2)
        expect(device.state.sockets).to.have.length(2)
        expect(device.state.sockets[0]!.destroyed).to.equal(true)
      })

      it('counts one failure for each death', async function() {
        const device = service('minitouch')
        await startTouch(device)
        for (let i = 1; i <= 3; ++i) {
          dying(device, 2)
          device.state.outputs.at(-1)!.end()
          await pass(300)
          expect(device.state.outputs).to.have.length(i + 1)
        }
        sinon.assert.notCalled(fatal)
      })

      it('is fatal when no new minitouch ever answers', async function() {
        const device = service('minitouch')
        await startTouch(device)
        dying(device, Infinity)
        device.state.outputs[0]!.end()
        await pass(6299)
        sinon.assert.notCalled(fatal)
        await pass(1)
        sinon.assert.calledOnce(fatal)
        expect(device.state.connects).to.equal(8)
        await pass(20000)
        expect(device.state.connects).to.equal(8)
        expect(device.state.outputs).to.have.length(2)
        sinon.assert.calledOnce(fatal)
      })

      it('starts every later touch with a down after a finger was down', async function() {
        const device = service('minitouch')
        const touch = await startTouch(device)
        touch.touchDown(down)
        touch.touchCommit()
        dying(device, 1)
        device.state.outputs[0]!.end()
        await pass(0)
        touch.touchMove({...down, y: 0.6})
        touch.touchCommit()
        touch.touchUp(down)
        touch.touchCommit()
        touch.tap(down)
        await pass(100)
        expect(device.state.sockets.at(-1)!.written).to.match(/(^|\n)d 0 50 100 255\nc\nu 0\nc\n$/)
      })

      it('drops the touches of a user who leaves before it is back', async function() {
        const device = service('minitouch')
        const group = new EventEmitter()
        const touch = await startTouch(device, new EventEmitter(), group)
        group.emit('join', {reservationId: 'first'})
        dying(device, 2)
        device.state.outputs[0]!.end()
        await pass(0)
        touch.tap(down)
        group.emit('leaving')
        group.emit('join', {reservationId: 'second'})
        touch.tap({...down, x: 0.1})
        await pass(300)
        const {written} = device.state.sockets.at(-1)!
        expect(written).not.to.contain('d 0 50 ')
        expect(written).to.contain('d 0 10 100 255\nc\nu 0\nc\n')
      })

      it('stops trying when the worker shuts down', async function() {
        const device = service('minitouch')
        await startTouch(device)
        dying(device, Infinity)
        device.state.outputs[0]!.end()
        await pass(100)
        expect(device.state.connects).to.equal(3)
        sinon.stub(lifecycle, 'ending').value(true)
        await pass(20000)
        expect(device.state.connects).to.equal(4)
        expect(device.state.outputs).to.have.length(2)
        sinon.assert.notCalled(fatal)
      })
    })

    describe('when a connection to the adb server is reset', function() {
      this.timeout(30000)

      let server: net.Server
        , connections: net.Socket[]
        , log: string[]
        , sockets: Record<string, net.Socket[]>
        , resetEarly: number
        , silentResets: number
        , shellResets: number
        , touch: any

      // Speaks enough of the adb protocol for the real client. minitouch stays alive on the phone
      // when its shell is reset, until it is killed.
      beforeEach(async function() {
        log = []
        connections = []
        sockets = {touch: [], shell: []}
        resetEarly = silentResets = shellResets = 0
        touch = null
        server = net.createServer(socket => {
          let received = ''
          connections.push(socket)
          socket.on('error', () => {})
          socket.on('data', data => {
            received += data
            let size
            while (/^[0-9a-f]{4}/i.test(received) &&
                received.length >= 4 + (size = parseInt(received.slice(0, 4), 16))) {
              const command = received.slice(4, 4 + size)
              received = received.slice(4 + size)
              if (!command.startsWith('host:')) {
                log.push(command)
              }
              if (command === 'localabstract:minitouch') {
                if (silentResets-- > 0) {
                  socket.resetAndDestroy()
                  return
                }
                if (sockets.shell!.at(-1)!.destroyed) {
                  socket.end('FAIL0006closed')
                  return
                }
              }
              socket.write('OKAY')
              if (command === 'localabstract:minitouch') {
                sockets.touch!.push(socket)
                if (resetEarly-- > 0) {
                  setImmediate(() => socket.resetAndDestroy())
                  return
                }
                socket.write(`v 1\n^ 10 100 200 255\n$ ${pid}\n`)
              }
              else if (command === 'shell:minitouch') {
                sockets.shell!.push(socket)
                if (shellResets-- > 0) {
                  setImmediate(() => socket.resetAndDestroy())
                }
              }
              else if (command.startsWith('shell:')) {
                sockets.shell!.at(-1)!.end()
                socket.end()
              }
            }
            if (/d 0 50 100/.test(received)) {
              log.push('touch')
              received = ''
            }
          })
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      })

      afterEach(async function() {
        try {
          if (touch) {
            touch.stop()
            await until(() => sockets.shell!.at(-1)!.writableEnded, server)
          }
        }
        finally {
          // An open server would keep the test process running
          await new Promise(resolve => {
            server.close(resolve)
            connections.forEach(socket => socket.destroy())
          })
        }
      })

      async function start() {
        const adb = adbClient(server)
        const state = {run: () => adb.shell('test', 'minitouch')}
        touch = await startTouch({state, adb} as any)
      }

      async function startWhile(done: () => boolean) {
        await Promise.all([start(), until(done, server)])
      }

      async function resetWhileRunning(name: string) {
        await startWhile(() => sockets.touch!.length === 1)
        log = []
        sockets[name]![0]!.resetAndDestroy()
        await until(() => sockets.touch!.length === 2, server)
        touch.tap({contact: 0, x: 0.5, y: 0.5, pressure: 1})
        await until(() => log.includes('touch'), server)
        expect(log).to.deep.equal([
          `shell:'kill' -15 ${pid}`, 'shell:minitouch', 'localabstract:minitouch', 'touch'
        ])
        sinon.assert.notCalled(fatal)
      }

      it('connects again after a reset of the touch connection', () => resetWhileRunning('touch'))

      it('replaces minitouch after a reset of its shell', () => resetWhileRunning('shell'))

      it('launches minitouch again when an early reset of its shell ends it', async function() {
        shellResets = 1
        await startWhile(() => sockets.touch!.length === 1)
        expect(log).to.deep.equal(['shell:minitouch', 'localabstract:minitouch'
        , 'shell:minitouch', 'localabstract:minitouch'])
        sinon.assert.notCalled(fatal)
      })

      it('tries again after a reset before the answer of the adb server', async function() {
        silentResets = 2
        await startWhile(() => sockets.touch!.length === 1)
        expect(sockets.shell).to.have.length(1)
        sinon.assert.notCalled(fatal)
      })

      it('tries again after a reset before the banner', async function() {
        resetEarly = 2
        await startWhile(() => sockets.touch!.length === 3)
        expect(sockets.shell).to.have.length(1)
        sinon.assert.notCalled(fatal)
      })
    })

    it('is fatal when the service keeps ending', async function() {
      const device = service('minitouch')
      await startTouch(device)
      for (let i = 1; i <= 3; ++i) {
        device.state.outputs.at(-1)!.end()
        await pass(0)
        expect(device.state.sockets).to.have.length(i + 1)
        sinon.assert.notCalled(fatal)
      }
      device.state.outputs.at(-1)!.end()
      await pass(0)
      sinon.assert.called(fatal)
    })
  })

  describe('screen', function() {
    const viewer = () => ({onStart: sinon.stub().resolves(), onFrame: sinon.stub().resolves()})

    it('starts for the first viewer and stops after the last one', async function() {
      const device = service('minicap')
      const producer = await startScreen(device)
      const client = viewer()
      producer.broadcastSet.insert('a', client)
      await pass(0)
      sinon.assert.calledOnce(client.onStart)
      expect(producer.banner.virtualWidth).to.equal(100)
      device.state.sockets[0]!.push(Buffer.from([1, 0, 0, 0, 77]))
      await pass(0)
      sinon.assert.calledOnceWithExactly(client.onFrame, Buffer.from([77]))
      producer.broadcastSet.remove('a')
      await pass(0)
      expect(device.state.kills).to.deep.equal([`kill -15 ${pid}`])
      expect(producer.banner).to.equal(null)
      sinon.assert.notCalled(fatal)
    })

    async function crash(end: (state: any) => void) {
      const device = service('minicap')
      const producer = await startScreen(device)
      const client = viewer()
      producer.broadcastSet.insert('a', client)
      await pass(0)
      end(device.state)
      await pass(0)
      expect(device.state.sockets).to.have.length(2)
      sinon.assert.calledTwice(client.onStart)
      sinon.assert.notCalled(fatal)
    }

    it('starts again when the connection ends', async function() {
      await crash(state => state.sockets[0].push(null))
    })

    it('starts again when the shell ends', async function() {
      await crash(state => state.outputs[0].end())
    })

    it('starts again for a viewer who comes while it stops', async function() {
      const device = service('minicap')
      const producer = await startScreen(device)
      producer.broadcastSet.insert('a', viewer())
      await pass(0)
      producer.broadcastSet.remove('a')
      const client = viewer()
      producer.broadcastSet.insert('b', client)
      await pass(0)
      expect(device.state.sockets).to.have.length(2)
      sinon.assert.calledOnce(client.onStart)
    })

    describe('when a connection to the adb server is reset', function() {
      this.timeout(30000)

      type When = 'before the answer' | 'after the answer' | 'as a normal end'

      let server: net.Server
        , connections: net.Socket[]
        , log: string[]
        , sockets: Record<string, net.Socket[]>
        , resets: Array<[name: string, when: When]>
        , alive: Map<number, net.Socket>
        , exitTime: number
        , ignored: string[]
        , killResets: number
        , silentEnds: number
        , endShellOnKill: boolean
        , offline: number
        , producer: any
        , client: ReturnType<typeof viewer>

      // Node 22 can report a reset that comes together with data as a normal end, so the client has
      // to read the data first. It does between two turns of the event loop.
      function resetLater(socket: net.Socket) {
        setTimeout(() => setImmediate(() => setImmediate(() => socket.resetAndDestroy())), 20)
      }

      // Speaks enough of the adb protocol for the real client. minicap stays alive on the phone
      // when its shell is reset, until it is killed, and only one can listen at a time.
      function answer(socket: net.Socket, command: string) {
        const names: Record<string, string> = {
          'localabstract:minicap': 'screen', 'shell:minicap': 'shell'
        }
        const name = names[command] ?? ''
        const reset = resets[0]?.[0] === name ? resets.shift()![1] : null
        if (name) {
          sockets[name]!.push(socket)
        }
        if (name === 'shell' && sockets.shell!.length > 1 && offline-- > 0) {
          socket.end('FAIL000edevice offline')
          return
        }
        if (name === 'shell' && silentEnds-- > 0) {
          alive.set(pid + sockets.shell!.length, socket)
          socket.end()
          return
        }
        if (reset === 'before the answer') {
          if (name === 'shell') {
            alive.set(pid + sockets.shell!.length, socket)
          }
          socket.resetAndDestroy()
          return
        }
        if (name === 'screen' && !alive.size) {
          socket.end('FAIL0006closed')
          return
        }
        // Otherwise the reset can overtake the answer
        socket.setNoDelay(Boolean(reset) || killResets > 0)
        socket.write('OKAY')
        if (name === 'shell') {
          if (alive.size) {
            socket.end('ERROR: unable to bind socket\n')
            return
          }
          const id = pid + sockets.shell!.length
          alive.set(id, socket)
          if (!reset) {
            socket.write(`PID: ${id}\n`)
          }
        }
        else if (name === 'screen' && !reset) {
          socket.write(minicapBanner())
        }
        if (reset === 'as a normal end') {
          socket.end()
        }
        else if (reset) {
          resetLater(socket)
        }
        if (name) {
          return
        }
        const exists = /\/proc\/(\d+) /.exec(command)
        const kill = /'kill' (-\d+) (\d+)/.exec(command)
        if (exists) {
          socket.end(alive.has(Number(exists[1])) ? '' : 'gone\n')
          return
        }
        if (killResets-- > 0) {
          resetLater(socket)
          return
        }
        if (!kill && !alive.size) {
          socket.end('gone\n')
          return
        }
        log.push(kill ? `kill ${kill[1]}` : command.replace(/.*(pgrep).*(kill -9).*/, '$1, $2'))
        if (!kill || !ignored.includes(kill[1]!)) {
          const killed = [...alive]
          if (endShellOnKill) {
            killed.forEach(([, shell]) => shell.end())
          }
          setTimeout(() => killed.forEach(([id, shell]) => {
            shell.end()
            alive.delete(id)
          }), exitTime)
        }
        socket.end()
      }

      beforeEach(async function() {
        log = []
        connections = []
        sockets = {screen: [], shell: []}
        resets = []
        alive = new Map()
        exitTime = killResets = silentEnds = offline = 0
        endShellOnKill = false
        ignored = []
        client = viewer()
        server = net.createServer(socket => {
          let received = ''
          connections.push(socket)
          socket.on('error', () => {})
          socket.on('data', data => {
            received += data
            let size
            while (received.length >= 4 + (size = parseInt(received.slice(0, 4), 16))) {
              const command = received.slice(4, 4 + size)
              received = received.slice(4 + size)
              if (command.startsWith('host:')) {
                socket.write('OKAY')
              }
              else {
                answer(socket, command)
              }
            }
          })
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        const adb = adbClient(server)
        producer = await startScreen(
          {state: {run: () => adb.shell('test', 'minicap')}, adb} as any, 'minicap-bin')
      })

      afterEach(async function() {
        try {
          ignored = []
          producer.broadcastSet.remove('a')
          await until(() => !alive.size, server)
        }
        finally {
          // An open server would keep the test process running
          await new Promise(resolve => {
            server.close(resolve)
            connections.forEach(socket => socket.destroy())
          })
        }
      })

      async function pictures(count: number) {
        await until(() => client.onStart.callCount === count, server)
        sinon.assert.notCalled(fatal)
        expect(alive.size).to.equal(1)
      }

      async function watch() {
        producer.broadcastSet.insert('a', client)
        await pictures(1)
      }

      const reset = (...names: string[]) => names.forEach(
        name => sockets[name]!.at(-1)!.resetAndDestroy())

      async function resetWhileRunning(names: string[]) {
        await watch()
        exitTime = 300
        reset(...names)
        await pictures(2)
        expect(log).to.deep.equal(['kill -15'])
        expect(sockets.shell).to.have.length(2)
        expect(sockets.screen).to.have.length(2)
      }

      for (const names of [['screen'], ['shell'], ['screen', 'shell'], ['shell', 'screen']]) {
        it(`shows the picture again after a reset of: ${names.join(', ')}`,
          () => resetWhileRunning(names))
      }

      it('kills a minicap that goes on after a reset of its shell', async function() {
        await watch()
        ignored = ['-15']
        reset('shell')
        await pictures(2)
        expect(log).to.deep.equal(['kill -15', 'kill -9'])
      })

      it('kills a minicap that has lost its shell when the kill command is reset too'
      , async function() {
        await watch()
        killResets = 2
        reset('shell')
        await pictures(2)
        expect(log).to.deep.equal(['pgrep, kill -9'])
      })

      it('kills a minicap that still has its shell when the kill command is reset too'
      , async function() {
        await watch()
        killResets = 1
        exitTime = 300
        reset('screen')
        await pictures(2)
        expect(log).to.include('pgrep, kill -9')
      })

      async function loseShellWhileStarting(when: When) {
        exitTime = 50
        resets = [['shell', when]]
        await watch()
        expect(sockets.shell).to.have.length(2)
      }

      for (const when of ['after the answer', 'as a normal end'] as const) {
        it(`waits for a minicap that did not tell its pid, lost ${when}`,
          () => loseShellWhileStarting(when))
      }

      it('kills a minicap when the launch gets no answer', async function() {
        exitTime = 50
        silentEnds = 1
        await watch()
        expect(sockets.shell).to.have.length(2)
        expect(new Set(log)).to.deep.equal(new Set(['pgrep, kill -9']))
        expect(new Set(producer.grabbers)).to.deep.equal(new Set(['minicap-bin']))
      })

      it('waits for a minicap whose shell ends before it does', async function() {
        await watch()
        exitTime = 300
        endShellOnKill = true
        reset('screen')
        await pictures(2)
        expect(log).to.deep.equal(['kill -15'])
      })

      it('kills a minicap that goes on after a normal end of its shell', async function() {
        await watch()
        exitTime = 300
        sockets.shell![0]!.end()
        await pictures(2)
        expect(new Set(log)).to.deep.equal(new Set(['pgrep, kill -9']))
      })

      it('kills a minicap that ignores the viewer leaving when no kill command arrives'
      , async function() {
        await watch()
        killResets = 1
        producer.broadcastSet.remove('a')
        await until(() => log.includes('pgrep, kill -9') && !alive.size, server)
      })

      it('goes on trying when the device is offline after a reset', async function() {
        await watch()
        offline = 2
        reset('screen')
        await pictures(2)
        expect(producer.grabbers).to.deep.equal(Array(4).fill('minicap-bin'))
      })

      it('goes on trying for a viewer who reloads the page meanwhile', async function() {
        await watch()
        offline = 2
        reset('screen')
        await until(() => sockets.shell!.length === 2, server)
        producer.broadcastSet.remove('a')
        client = viewer()
        producer.broadcastSet.insert('a', client)
        await until(() => alive.size === 1 && client.onStart.callCount > 0, server)
        expect(new Set(producer.grabbers)).to.deep.equal(new Set(['minicap-bin']))
      })

      it('kills a minicap that has lost its shell when the viewer leaves', async function() {
        await watch()
        killResets = 2
        reset('shell')
        await until(() => sockets.shell![0]!.destroyed, server)
        producer.broadcastSet.remove('a')
        await until(() => !alive.size, server)
        expect(log).to.deep.equal(['pgrep, kill -9'])
      })

      it('is fatal when the device stays offline after a reset', async function() {
        await watch()
        offline = Infinity
        reset('screen')
        await until(() => fatal.called, server)
      })

      it('is fatal when each start after a reset takes too long', async function() {
        const device = service('minicap')
        const slow = await startScreen(device)
        slow.broadcastSet.insert('a', viewer())
        await pass(0)
        device.state.run = async() => {
          device.state.outputs.push(new PassThrough())
          return device.state.outputs.at(-1)!
        }
        device.state.sockets[0]!.emit('error', new Error('read ECONNRESET'))
        await pass(0)
        for (let i = 2; i <= 5; ++i) {
          expect(device.state.outputs).to.have.length(i)
          sinon.assert.notCalled(fatal)
          await pass(5000)
        }
        sinon.assert.called(fatal)
      })

      it('is fatal when each start is reset late', async function() {
        const device = service('minicap')
        const slow = await startScreen(device)
        device.state.kill = async() => {}
        device.state.run = () => new Promise((_resolve, reject) => {
          setTimeout(() => reject(Object.assign(new Error('reset'), {code: 'ECONNRESET'})), 4000)
        })
        slow.broadcastSet.insert('a', viewer())
        for (let i = 0; i < 3; ++i) {
          await pass(4000)
        }
        sinon.assert.notCalled(fatal)
        await pass(4000)
        sinon.assert.calledOnce(fatal)
      })

      it('counts a reset of both connections as one failure', async function() {
        await watch()
        for (let i = 2; i <= 4; ++i) {
          reset('screen', 'shell')
          await pictures(i)
        }
      })

      async function resetWhileStarting(name: string, when: When, kill: string) {
        resets = [[name, when], [name, when]]
        await watch()
        expect(log).to.deep.equal([kill, kill])
        expect(sockets.shell).to.have.length(3)
        // The connection is to blame, not the grabber
        expect(producer.grabbers).to.deep.equal(['minicap-bin', 'minicap-bin', 'minicap-bin'])
        // Without waiting 2 seconds for each banner that can not come any more
        expect(Date.now()).to.be.below(4000)
      }

      async function resetAlways(name: string, when: When) {
        resets = Array.from({length: 9}, () => [name, when])
        producer.broadcastSet.insert('a', client)
        await until(() => fatal.called, server)
        expect(resets).to.have.length(5)
        sinon.assert.notCalled(client.onStart)
      }

      for (const [name, kill] of [['shell', 'pgrep, kill -9'], ['screen', 'kill -15']] as const) {
        for (const when of ['before the answer', 'after the answer'] as const) {
          it(`starts again after resets of the ${name} connection ${when}`,
            () => resetWhileStarting(name, when, kill))

          it(`is fatal when the ${name} connection is always reset ${when}`,
            () => resetAlways(name, when))
        }
      }
    })

    it('waits longer each time while the service is not listening yet', async function() {
      const device = service('minicap')
      device.state.connect = () => Promise.reject(new Error('closed'))
      const producer = await startScreen(device)
      producer.broadcastSet.insert('a', viewer())
      const connects = []
      for (const ms of [99, 1, 199, 1, 399, 1, 799, 1, 5000]) {
        await pass(ms)
        connects.push(device.state.connects)
      }
      expect(connects).to.deep.equal([1, 2, 2, 3, 3, 4, 4, 5, 5])
    })

    for (const [what, change] of [
      ['launch', (state: any) => {
        state.run = () => {
          state.outputs.push(new PassThrough().end())
          return new Promise(() => {})
        }
      }]
    , ['connection', (state: any) => {
        state.connect = () => new Promise(() => {})
      }]
    ] as const) {
      it(`gives up when the ${what} takes 10 seconds`, async function() {
        const device = service('minicap')
        change(device.state)
        const producer = await startScreen(device)
        const stopped = sinon.spy()
        producer.on('stop', stopped)
        producer.broadcastSet.insert('a', viewer())
        await pass(9999)
        sinon.assert.notCalled(stopped)
        await pass(1)
        sinon.assert.calledOnce(stopped)
      })
    }

    it('is fatal when it keeps failing to start', async function() {
      const device = service('minicap')
      device.state.run = () => Promise.reject(new Error('no such file'))
      const producer = await startScreen(device)
      for (let i = 1; i <= 4; ++i) {
        sinon.assert.notCalled(fatal)
        producer.broadcastSet.insert('a', viewer())
        await pass(0)
        producer.broadcastSet.remove('a')
        await pass(0)
      }
      sinon.assert.calledOnce(fatal)
    })

    it('ends the shell at once when the kill command fails', async function() {
      const device = service('minicap')
      const producer = await startScreen(device)
      producer.broadcastSet.insert('a', viewer())
      await pass(0)
      device.state.kill = () => Promise.reject(new Error('device offline'))
      producer.broadcastSet.remove('a')
      await pass(0)
      expect(device.state.kills[0]).to.equal(`kill -15 ${pid}`)
      expect(device.state.kills[1]).to.contain('pgrep')
      expect(device.state.outputs[0]!.writableEnded).to.equal(true)
    })

    it('kills a service that ignores the request to stop, then ends its shell', async function() {
      const device = service('minicap')
      const producer = await startScreen(device)
      producer.broadcastSet.insert('a', viewer())
      await pass(0)
      device.state.kill = async() => {}
      producer.broadcastSet.remove('a')
      await pass(2000)
      expect(device.state.kills).to.deep.equal([`kill -15 ${pid}`, `kill -9 ${pid}`])
      expect(device.state.outputs[0]!.writableEnded).to.equal(false)
      await pass(2000)
      expect(device.state.outputs[0]!.writableEnded).to.equal(true)
      expect(device.state.kills[2]).to.contain('pgrep')
      sinon.assert.notCalled(fatal)
    })

    it('ends the shell when the service never told its pid', async function() {
      const device = service('minicap')
      device.state.run = async() => {
        device.state.outputs.push(new PassThrough())
        return device.state.outputs.at(-1)!
      }
      const producer = await startScreen(device)
      producer.broadcastSet.insert('a', viewer())
      await pass(4999)
      expect(device.state.outputs[0]!.writableEnded).to.equal(false)
      await pass(1)
      expect(device.state.outputs[0]!.writableEnded).to.equal(true)
      expect(device.state.kills).to.have.length(1)
      expect(device.state.kills[0]).to.contain('pgrep')
      expect(device.state.connects).to.equal(0)
      expect(producer.listenerCount('pid')).to.equal(0)
    })

    it('still closes the connection when the banner stops halfway', async function() {
      const device = service('minicap')
      device.state.banner = minicapBanner().subarray(0, 10)
      const producer = await startScreen(device)
      producer.broadcastSet.insert('a', viewer())
      await pass(1999)
      expect(device.state.kills).to.have.length(0)
      const [socket] = device.state.sockets
      await pass(1)
      expect(socket!.listenerCount('readable')).to.equal(0)
      expect(socket!.readableEnded).to.equal(true)
      expect(device.state.kills).to.deep.equal([`kill -15 ${pid}`])
      sinon.assert.notCalled(fatal)
    })

    it('falls back to the other grabber when the first does not start', async function() {
      const device = service('minicap')
      const run = device.state.run
      device.state.run = () => {
        device.state.run = run
        return Promise.reject(new Error('no such file'))
      }
      const producer = await startScreen(device, 'minicap-bin')
      const client = viewer()
      producer.broadcastSet.insert('a', client)
      await pass(0)
      producer.broadcastSet.remove('a')
      producer.broadcastSet.insert('a', client)
      await pass(0)
      expect(producer.grabbers).to.deep.equal(['minicap-bin', 'minicap-apk'])
      sinon.assert.calledOnce(client.onStart)
    })

    it('is fatal when the connection can not be closed', async function() {
      const device = service('minicap')
      const producer = await startScreen(device)
      producer.broadcastSet.insert('a', viewer())
      await pass(0)
      device.state.sockets[0]!._final = () => {}
      producer.broadcastSet.remove('a')
      await pass(1999)
      sinon.assert.notCalled(fatal)
      await pass(1)
      sinon.assert.calledOnce(fatal)
    })
  })

  describe('screenshot', function() {
    async function capture({size = 5, store = async() => ({id: 'file'}) as unknown
    , remove = async() => {}} = {}) {
      const commands: string[] = []
      const router = new EventEmitter()
      const sent = new Promise<any>(resolve => {
        const adb = {
          util: {readAll: async() => Buffer.alloc(0)}
        , pull: async() => new PassThrough().end(Buffer.alloc(size))
        , shell: async(_serial: string, args: string[]) => {
            commands.push(args.slice(0, 2).join(' '))
            await remove()
            return new PassThrough()
          }
        }
        ;(capturePlugin as any).invoke({serial: 'test'}, adb, router
        , {send: ([, data]: [string, Buffer]) => resolve(data)}, {store}
        , {run: async() => new PassThrough()}, {properties: target})
        router.emit(wire.ScreenCaptureMessage as any, 'channel')
      })
      const {success, data, body} = wire.TransactionDoneMessage.decode(
        wire.Envelope.decode(await sent).message)
      return {success, data, body, commands}
    }

    it('stores the picture and removes it from the device', async function() {
      expect(await capture()).to.deep.equal({
        success: true, data: 'success', body: '{"id":"file"}', commands: ['rm -f']
      })
    })

    it('removes the picture when it is empty or can not be stored', async function() {
      const empty = await capture({size: 0})
      expect(empty.data).to.equal('Empty screenshot; possibly secure screen?')
      const full = await capture({store: () => Promise.reject(new Error('Storage is full'))})
      expect(full.data).to.equal('Storage is full')
      expect([...empty.commands, ...full.commands]).to.deep.equal(['rm -f', 'rm -f'])
    })

    it('reports a picture that can not be removed', async function() {
      const left = await capture({remove: () => Promise.reject(new Error('device offline'))})
      expect(left.success).to.equal(false)
      expect(left.data).to.equal('device offline')
    })
  })
})
