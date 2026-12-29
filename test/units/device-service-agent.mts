import {PassThrough, Readable} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import protobuf from '../../lib/wire/protobuf.js'
import pathutil from '../../lib/util/pathutil.js'
import devutil from '../../lib/util/devutil.js'
import lifecycle from '../../lib/util/lifecycle.js'
import {delay} from '../../lib/util/timeout.js'
import wire from '../../lib/wire/index.js'
import messageStream from '../../lib/wire/messagestream.js'
import service from '../../lib/units/device/plugins/service.js'
import type {ServicePlugin} from '../../lib/types/device-plugins.js'

const builder = protobuf.load(pathutil.module(
  '@devicefarmer/stfservice-prebuilt/prebuilt/noarch/wire.proto'))
const proto = (protobuf.build(builder) as any).jp.co.cyberagent.stf.proto

interface FakeConn extends PassThrough {
  sock?: string
  written: Buffer[]
}

function fakeConn(): FakeConn {
  const conn = Object.assign(new PassThrough(), {written: [] as Buffer[]})
  conn.on('data', (chunk: Buffer) => conn.written.push(chunk))
  return conn
}

function endedStream() {
  const out = new PassThrough()
  out.end()
  return out
}

async function setup(options = {}) {
  const sockets: Record<string, FakeConn[]> = {
    'localabstract:stfagent': []
  , 'localabstract:stfservice': []
  }
  const killed = sinon.stub(devutil, 'killProcsByComm').callsFake(
    (() => Promise.resolve()) as any)
  sinon.stub(devutil, 'ensureUnusedLocalSocket').callsFake(
    ((_adb: unknown, _serial: string, sock: string) => Promise.resolve(sock)) as any)
  sinon.stub(devutil, 'waitForLocalSocket').callsFake(((
    _adb: unknown, _serial: string, sock: string
  ) => {
    const conn = fakeConn()
    conn.sock = sock
    sockets[sock]!.push(conn)
    return Promise.resolve(conn)
  }) as any)
  const shell = sinon.stub().callsFake(() => Promise.resolve(endedStream()))
  const deviceShell = sinon.stub()
  const adb = {
    shell, Keycode: {KEYCODE_V: 50}, client: {getDevice: () => ({shell: deviceShell})}
  }
  type Handler = (channel: string, message: unknown) => void
  const handlers = new Map<number, Handler>()
  const router = {on: (type: {$code: number}, handler: Handler) => {
    handlers.set(type.$code, handler)
    return router
  }}
  const push = {send: sinon.spy()}
  const apk = {
    path: '/data/app/stf.apk'
  , main: 'jp.co.cyberagent.stf.Agent'
  , wire: proto
  , startIntent: {action: 'jp.co.cyberagent.stf.ACTION_START'
    , component: 'jp.co.cyberagent.stf/.Service'}
  }
  const plugin = await (service as any).invoke(
    {serial: 'emulator-5554', ...options}, adb, router, push, {level: 30}, apk
  ) as ServicePlugin
  return {plugin, sockets, killed, shell, deviceShell, handlers}
}

// For asserting that something did NOT happen, or until the plugin uses a connection it just got.
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

async function until(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) {
    await new Promise(resolve => setImmediate(resolve))
  }
  expect(condition()).to.equal(true, 'Condition was not met in time')
}

describe('Device service plugin agent connection', function() {
  let fatal: sinon.SinonStub

  beforeEach(function() {
    sinon.stub(lifecycle, 'observe')
    fatal = sinon.stub(lifecycle, 'fatal')
  })

  afterEach(function() {
    sinon.restore()
  })

  it('relaunches the agent, not the service, when the agent connection ends', async function() {
    const {plugin, sockets, killed, shell} = await setup()
    const agents = sockets['localabstract:stfagent']!
    expect(agents).to.have.length(1)
    expect(sockets['localabstract:stfservice']).to.have.length(1)
    const serviceStarts = shell.getCalls().filter(call => /\bam\b/.test(String(call.args[1])))
    expect(serviceStarts).to.have.length(1)

    agents[0]!.emit('end')
    await until(() => agents.length === 2)

    expect(fatal.called).to.equal(false)
    expect(killed.callCount).to.equal(2, 'The stale agent is stopped before relaunching')
    expect(agents).to.have.length(2)
    expect(sockets['localabstract:stfservice']).to.have.length(1)
    expect(shell.getCalls().filter(call => /\bam\b/.test(String(call.args[1]))))
      .to.have.length(1, 'The service is not restarted')

    await settle()
    plugin.type('after relaunch')
    await until(() => agents[1]!.written.length > 0)
  })

  it('takes no keys, text or rotation of an owner once the release begins', async function() {
    const {plugin, sockets, handlers} = await setup()
    const [agent] = sockets['localabstract:stfagent']!
    const send = (type: {$code: number}, message: object) => handlers.get(type.$code)!('', message)
    const all = () => {
      send(wire.KeyPressMessage, {key: 'back'})
      send(wire.KeyDownMessage, {key: 'home'})
      send(wire.KeyUpMessage, {key: 'home'})
      send(wire.TypeMessage, {text: 'late'})
      send(wire.RotateMessage, {rotation: 90})
    }
    const {DOWN, UP, PRESS} = proto.KeyEvent
    const {DO_KEYEVENT, DO_TYPE, SET_ROTATION} = proto.MessageType
    const requests = new messageStream.DelimitedStream()
    const seen: number[][] = []
    agent!.pipe(requests).on('data', data => {
      const {type, message} = proto.Envelope.decode(data)
      seen.push(type === DO_KEYEVENT ? [type, proto.KeyEventRequest.decode(message).event] : [type])
    })
    const written = () => seen.splice(0)
    all()
    await settle()
    expect(written()).to.eql(
      [[DO_KEYEVENT, PRESS], [DO_KEYEVENT, DOWN], [DO_KEYEVENT, UP], [DO_TYPE], [SET_ROTATION]])
    await delay(250)
    written()

    // The owner still holds a key, and would let go of it too late
    send(wire.KeyDownMessage, {key: 'volume_up'})
    plugin.setInputEnabled(false)
    all()
    await settle()
    expect(written()).to.eql([[DO_KEYEVENT, DOWN], [DO_KEYEVENT, UP]])
    // STF itself still can, to reset the screen
    plugin.pressKey('home')
    await settle()
    expect(written()).to.eql([[DO_KEYEVENT, PRESS]])

    plugin.setInputEnabled(true, 'two')
    send(wire.KeyPressMessage, {key: 'back'})
    await settle()
    expect(written()).to.eql([[DO_KEYEVENT, PRESS]])
    // Sent for the reservation before
    send(wire.KeyPressMessage, {key: 'back', reservationId: 'one'})
    send(wire.TypeMessage, {text: 'late', reservationId: 'one'})
    await settle()
    expect(written()).to.eql([])
    send(wire.KeyPressMessage, {key: 'back', reservationId: 'two'})
    send(wire.TypeMessage, {text: 'now', reservationId: 'two'})
    await settle()
    expect(written()).to.eql([[DO_KEYEVENT, PRESS], [DO_TYPE]])
  })

  it('drops commands while the agent is being relaunched', async function() {
    const {plugin, sockets} = await setup()
    const agents = sockets['localabstract:stfagent']!
    const before = agents[0]!.written.length
    // Keep the relaunch pending so commands arrive while there is no agent.
    let release!: () => void
    ;(devutil.killProcsByComm as sinon.SinonStub).callsFake(() =>
      new Promise<void>(resolve => {
        release = resolve
      }))

    agents[0]!.emit('end')
    expect(() => plugin.type('lost')).not.to.throw()
    expect(() => plugin.pressKey('home')).not.to.throw()
    agents[0]!.emit('error', new Error('This socket has been ended by the other party'))
    await settle()
    expect(agents[0]!.written.length).to.equal(before, 'Nothing is written to the dead agent')
    expect(fatal.called).to.equal(false)

    release()
    await until(() => agents.length === 2)
    await settle()
    plugin.type('back')
    await until(() => agents[1]!.written.length > 0)
  })

  it('relaunches only once for repeated end events', async function() {
    const {sockets} = await setup()
    const agents = sockets['localabstract:stfagent']!
    agents[0]!.emit('end')
    agents[0]!.emit('end')
    await until(() => agents.length === 2)
    await settle()
    expect(agents).to.have.length(2)
  })

  it('asks the service for the clipboard while the agent is being relaunched', async function() {
    const {plugin, sockets} = await setup()
    let release!: () => void
    ;(devutil.killProcsByComm as sinon.SinonStub).callsFake(() =>
      new Promise<void>(resolve => {
        release = resolve
      }))
    const services = sockets['localabstract:stfservice']!
    sockets['localabstract:stfagent']![0]!.emit('end')
    const before = services[0]!.written.length

    const copied = plugin.getClipboard().catch(() => null)
    await until(() => services[0]!.written.length > before)
    // Ends the wait for an answer
    services[0]!.emit('end')
    await copied
    // A relaunch left waiting would end the test process once it runs out of time
    release()
    await until(() => services.length === 2 && sockets['localabstract:stfagent']!.length === 2)
    await settle()
    expect(fatal.called).to.equal(false)
  })

  it('is fatal when the relaunch fails', async function() {
    const {sockets} = await setup()
    ;(devutil.killProcsByComm as sinon.SinonStub).callsFake(
      () => Promise.reject(new Error('device offline')))

    sockets['localabstract:stfagent']![0]!.emit('end')
    await until(() => fatal.calledOnce)
    expect(sockets['localabstract:stfagent']).to.have.length(1)
  })

  describe('with a stuck relaunch', function() {
    let clock: sinon.SinonFakeTimers

    afterEach(function() {
      clock.restore()
    })

    it('is fatal once a relaunch step hangs past its own limit', async function() {
      const {sockets} = await setup()
      ;(devutil.killProcsByComm as sinon.SinonStub).callsFake(() => new Promise<void>(() => {}))
      clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})

      sockets['localabstract:stfagent']![0]!.emit('end')
      await clock.tickAsync(14000)
      expect(fatal.called).to.equal(false)
      await clock.tickAsync(2000)
      expect(fatal.calledOnce).to.equal(true)
    })

    it('does not cut short a slow relaunch that stays within every step limit', async function() {
      const {sockets, shell} = await setup()
      ;(devutil.killProcsByComm as sinon.SinonStub).callsFake(() => delay(14900))
      shell.callsFake(() => delay(9900).then(endedStream))
      ;(devutil.ensureUnusedLocalSocket as sinon.SinonStub).callsFake(
        (_adb: unknown, _serial: string, sock: string) => delay(9900).then(() => sock))
      const wait = devutil.waitForLocalSocket as sinon.SinonStub
      wait.callsFake((_adb: unknown, _serial: string, sock: string) =>
        delay(9900).then(() => {
          const conn = fakeConn()
          conn.sock = sock
          sockets[sock]!.push(conn)
          return conn as any
        }))
      clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})

      sockets['localabstract:stfagent']![0]!.emit('end')
      await clock.tickAsync(60000)
      expect(fatal.called).to.equal(false)
      expect(sockets['localabstract:stfagent']).to.have.length(2)
    })
  })

  describe('rotation', function() {
    let clock: sinon.SinonFakeTimers

    afterEach(function() {
      clock.restore()
    })

    async function rotation(options = {}) {
      const {plugin, sockets, handlers, deviceShell} = await setup(options)
      clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
      // [rotation, lock] of every request the agent got
      async function requests(written = sockets['localabstract:stfagent']!.at(-1)!.written) {
        await clock.tickAsync(0)
        await new Promise(resolve => setImmediate(resolve))
        const bytes = Buffer.concat(written)
        const found: [number, boolean][] = []
        for (let at = 0; at < bytes.length; at += 1 + bytes[at]!) {
          const {message} = proto.Envelope.decode(bytes.subarray(at + 1, at + 1 + bytes[at]!))
          const request = proto.SetRotationRequest.decode(message)
          found.push([request.rotation, request.lock])
        }
        return found
      }
      const rotate = (degrees: number) =>
        handlers.get(wire.RotateMessage.$code)!('channel', new wire.RotateMessage(degrees))
      return {plugin, requests, rotate, sockets, deviceShell}
    }

    it('locks the new rotation and unlocks it only a while later', async function() {
      const {requests, rotate} = await rotation()
      rotate(90)
      await clock.tickAsync(199)
      expect(await requests()).to.eql([[90, true]])
      await clock.tickAsync(1)
      expect(await requests()).to.eql([[90, true], [90, false]])
    })

    // What the device answers when asked for its rotation
    const answers = (deviceShell: sinon.SinonStub, index: string) => deviceShell.callsFake(
      () => Promise.resolve(Readable.from([Buffer.from(`${index}\n`)])))

    it('locks once more for longer when the old rotation came back', async function() {
      const {plugin, deviceShell, requests, rotate} = await rotation()
      answers(deviceShell, '0')
      rotate(90)
      await clock.tickAsync(200 + 300)
      expect(await requests()).to.eql([[90, true], [90, false], [90, true]])
      await clock.tickAsync(799)
      expect(await requests()).to.have.length(3)
      await clock.tickAsync(1)
      await plugin.waitForRotation()
      expect(await requests()).to.eql([[90, true], [90, false], [90, true], [90, false]])
      expect(deviceShell.callCount).to.equal(1)
    })

    async function expectOneLock(index: string) {
      const {plugin, deviceShell, requests, rotate} = await rotation()
      answers(deviceShell, index)
      rotate(90)
      await clock.tickAsync(500)
      await plugin.waitForRotation()
      expect(await requests()).to.eql([[90, true], [90, false]])
    }

    it('does not lock again when the rotation was kept', () => expectOneLock('1'))

    it('does not lock again when the rotation is not known', () => expectOneLock('null'))

    it('does not lock an old rotation again when a newer one came', async function() {
      const {deviceShell, requests, rotate} = await rotation()
      let answer!: (stream: Readable) => void
      deviceShell.onFirstCall().returns(new Promise(resolve => {
        answer = resolve
      }))
      rotate(90)
      await clock.tickAsync(500)
      rotate(0)
      answer(Readable.from([Buffer.from('0\n')]))
      await clock.tickAsync(5000)
      expect(await requests()).to.eql([[90, true], [90, false], [0, true], [0, false]])
    })

    it('unlocks once, at the last rotation, when another one comes meanwhile', async function() {
      const {requests, rotate} = await rotation()
      rotate(90)
      await clock.tickAsync(150)
      rotate(0)
      await clock.tickAsync(150)
      expect(await requests()).to.eql([[90, true], [0, true]])
      await clock.tickAsync(500)
      expect(await requests()).to.eql([[90, true], [0, true], [0, false]])
    })

    it('leaves the rotation locked when it is locked meanwhile', async function() {
      const {plugin, requests, rotate} = await rotation()
      rotate(90)
      plugin.freezeRotation(180)
      await plugin.waitForRotation()
      await clock.tickAsync(500)
      expect(await requests()).to.eql([[90, true], [180, true]])
    })

    it('never unlocks a rotation with --lock-rotation', async function() {
      const {plugin, requests, rotate} = await rotation({lockRotation: true})
      rotate(90)
      await plugin.waitForRotation()
      await clock.tickAsync(500)
      expect(await requests()).to.eql([[90, true]])
    })

    // What the relaunched agent gets when its connection ends right after a rotation
    async function afterRelaunch(next: number[]) {
      const {plugin, requests, rotate, sockets} = await rotation()
      const agents = sockets['localabstract:stfagent']!
      let release!: () => void
      ;(devutil.killProcsByComm as sinon.SinonStub).callsFake(() => new Promise<void>(resolve => {
        release = resolve
      }))
      rotate(90)
      agents[0]!.emit('end')
      next.forEach(rotate)
      let done = false
      const waiting = plugin.waitForRotation().then(() => {
        done = true
      })
      await clock.tickAsync(1000)
      expect(done).to.equal(false)
      release()
      await clock.tickAsync(200 + 300)
      await waiting
      expect(agents).to.have.length(2)
      expect(await requests(agents[0]!.written)).to.eql([[90, true]])
      return requests()
    }

    it('sends the pending unlock after a relaunch of the agent', async function() {
      expect(await afterRelaunch([])).to.eql([[90, false]])
    })

    it('sends only the last rotation after a relaunch of the agent', async function() {
      expect(await afterRelaunch([0, 180])).to.eql([[180, true], [180, false]])
    })

    it('checks whether the settings are back only after the unlock', async function() {
      const {plugin, deviceShell} = await rotation()
      deviceShell.callsFake(() => Promise.resolve(Readable.from([Buffer.from('ok\n')])))
      plugin.thawRotation(90)
      const cleared = plugin.clearRotationBaseline(
        {auto: true, rotation: 90}, new AbortController().signal)
      await clock.tickAsync(199)
      expect(deviceShell.callCount).to.equal(0)
      await clock.tickAsync(1 + 300)
      await cleared
      // The check of the rotation, then the settings
      expect(deviceShell.callCount).to.equal(2)
    })

    it('waits for the unlock of the last rotation', async function() {
      const {plugin, requests} = await rotation()
      plugin.thawRotation(90)
      let done = false
      const waiting = plugin.waitForRotation().then(() => {
        done = true
      })
      await clock.tickAsync(100)
      plugin.thawRotation()
      await clock.tickAsync(199)
      expect(done).to.equal(false)
      await clock.tickAsync(1 + 300)
      await waiting
      expect(await requests()).to.eql([[90, true], [0, true], [0, false]])
    })
  })

  it('reads the device rotation settings in one shell call', async function() {
    const {plugin, deviceShell} = await setup()
    const out = new PassThrough()
    out.end('\n--\n0\n1\n')
    deviceShell.resolves(out)
    const signal = new AbortController().signal
    expect(await plugin.getRotationState(signal)).to.eql({
      saved: null, live: {auto: false, rotation: 90}
    })
    expect(deviceShell.calledOnceWithExactly(
      'cat /data/local/tmp/stf-rotation-baseline-v1 2>/dev/null; echo; echo --; ' +
      'settings get system accelerometer_rotation; settings get system user_rotation', {signal}
    )).to.equal(true)
  })

  it('still treats an error on the live agent connection as fatal', async function() {
    const {sockets} = await setup()
    sockets['localabstract:stfagent']![0]!.emit('error', new Error('boom'))
    expect(fatal.calledOnce).to.equal(true)
  })
})
