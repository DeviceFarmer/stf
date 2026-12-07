import EventEmitter, {once} from 'node:events'
import {PassThrough} from 'node:stream'
import {setTimeout as delay} from 'node:timers/promises'
import Bluebird from 'bluebird'
import {expect} from 'chai'
import sinon from 'sinon'
import WebSocket from 'ws'
import lifecycle from '../../lib/util/lifecycle.js'
import BroadcastSet from '../../lib/units/device/plugins/screen/util/broadcastset.js'
import {matchesDisplayBanner} from '../../lib/units/device/plugins/screen/util/banner.js'
import screenPlugin, {
  handleScreenConnection
, type ScreenClient
} from '../../lib/units/device/plugins/screen/stream.js'

class MockWebSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  sent: Array<string | Buffer> = []

  send(data: string | Buffer, _options: unknown, callback?: (err?: Error) => void) {
    this.sent.push(data)
    this.emit('sent', data)
    if (callback) {
      callback()
    }
    return
  }

  close(code: number, reason: string) {
    this.readyState = WebSocket.CLOSING
    this.emit('closing', code, reason)
  }

  terminate() {
    this.readyState = WebSocket.CLOSED
    this.emit('close')
  }
}

describe('screen stream WebSocket error handling (#36)', function() {
  let clock: sinon.SinonFakeTimers

  beforeEach(function() {
    clock = sinon.useFakeTimers()
  })

  afterEach(function() {
    clock.restore()
  })

  it('accepts legacy size and forwards a revision only for a subscribed client', function() {
    const ws = new MockWebSocket()
    const broadcastSet = new BroadcastSet<ScreenClient>()
    const updateProjection = sinon.spy()
    handleScreenConnection(
      ws as unknown as WebSocket, broadcastSet, {banner: null, updateProjection}, 1000
    )

    ws.emit('message', 'SIZE 640x480')
    ws.emit('message', 'size 640X480')
    ws.emit('message', 'size 640x480')
    ws.emit('message', 'size primary-rev 800x480')
    expect(updateProjection.callCount).to.equal(1)
    expect(updateProjection.firstCall.args.slice(0, 2)).to.deep.equal([640, 480])
    expect(updateProjection.firstCall.args[2]).to.be.undefined

    ws.emit('message', 'on')
    ws.emit('message', 'size PRIMARY-REV 800x480')
    ws.emit('message', 'size primary-rev 800x480')
    expect(updateProjection.secondCall.args).to.deep.equal([800, 480, 'primary-rev'])
    ws.emit('message', 'off')
    ws.emit('message', 'size old-rev 900x480')
    expect(updateProjection.callCount).to.equal(2)
    ws.terminate()
  })

  it('handles ECONNRESET error without crashing and cleans up client and timer', function() {
    const ws = new MockWebSocket()
    const broadcastSet = new BroadcastSet<ScreenClient>()
    const frameProducer = {
      banner: {quirks: {alwaysUpright: false}}
    , updateProjection: () => {}
    }

    handleScreenConnection(
      ws as unknown as WebSocket
    , broadcastSet
    , frameProducer
    , 1000
    )

    // Client requests screen frames
    ws.emit('message', 'on')
    expect(broadcastSet.keys()).to.have.lengthOf(1)

    // Advance clock to verify ping is ticking
    clock.tick(1000)
    expect(ws.sent).to.include('ping')
    const sentCountBefore = ws.sent.length

    // Simulate browser refresh causing ECONNRESET
    const resetError = new Error('read ECONNRESET')
    expect(() => {
      ws.emit('error', resetError)
    }).to.not.throw()

    // Client should be removed from broadcastSet
    expect(broadcastSet.keys()).to.have.lengthOf(0)

    // Advancing clock should NOT trigger further pings (ping timer was cleared)
    clock.tick(5000)
    expect(ws.sent.length).to.equal(sentCountBefore)
  })

  it('handles client close cleanly and cleans up client and timer', function() {
    const ws = new MockWebSocket()
    const broadcastSet = new BroadcastSet<ScreenClient>()
    const frameProducer = {
      banner: {quirks: {alwaysUpright: false}}
    , updateProjection: () => {}
    }

    handleScreenConnection(
      ws as unknown as WebSocket
    , broadcastSet
    , frameProducer
    , 1000
    )

    ws.emit('message', 'on')
    expect(broadcastSet.keys()).to.have.lengthOf(1)

    clock.tick(1000)
    expect(ws.sent).to.include('ping')
    const sentCountBefore = ws.sent.length

    ws.emit('close')
    expect(broadcastSet.keys()).to.have.lengthOf(0)

    // Verify timer cancelled
    clock.tick(5000)
    expect(ws.sent.length).to.equal(sentCountBefore)
  })

  it('handles send error on start notifier without throwing unhandled rejection', async function() {
    const ws = new MockWebSocket()
    // Simulate send failure (e.g. socket destroyed immediately)
    ws.send = (_data: string | Buffer, _options: unknown, callback?: (err?: Error) => void) => {
      if (callback) {
        callback(new Error('write EPIPE'))
      }
      return
    }

    const broadcastSet = new BroadcastSet<ScreenClient>()
    const frameProducer = {
      banner: {quirks: {alwaysUpright: false}}
    , updateProjection: () => {}
    }

    handleScreenConnection(
      ws as unknown as WebSocket
    , broadcastSet
    , frameProducer
    , 1000
    )

    // Turning on triggers onStart -> wsStartNotifier()
    expect(() => {
      ws.emit('message', 'on')
    }).to.not.throw()

    const client = broadcastSet.get(broadcastSet.keys()[0]!)
    expect(client).to.exist
    // onStart should catch the send error and not reject
    let threw = false
    try {
      await client!.onStart()
    }
    catch {
      threw = true
    }
    expect(threw).to.be.false
  })

  it('rejects send cleanly without hanging when socket is closing or closed', async function() {
    const ws = new MockWebSocket()
    const broadcastSet = new BroadcastSet<ScreenClient>()
    const frameProducer = {
      banner: {quirks: {alwaysUpright: false}}
    , updateProjection: () => {}
    }

    handleScreenConnection(
      ws as unknown as WebSocket
    , broadcastSet
    , frameProducer
    , 1000
    )

    ws.emit('message', 'on')
    const client = broadcastSet.get(broadcastSet.keys()[0]!)
    expect(client).to.exist

    // Socket enters CLOSING state
    ws.readyState = WebSocket.CLOSING
    let closingError: Error | undefined
      , closedError: Error | undefined
    try {
      await client!.onFrame(Buffer.from('frame-closing'))
    }
    catch (err) {
      closingError = err as Error
    }
    expect(closingError).to.exist
    expect(closingError!.message).to.include('CLOSING')

    // Socket enters CLOSED state
    ws.readyState = WebSocket.CLOSED
    try {
      await client!.onFrame(Buffer.from('frame-closed'))
    }
    catch (err) {
      closedError = err as Error
    }
    expect(closedError).to.exist
    expect(closedError!.message).to.include('CLOSED')
    expect(broadcastSet.keys()).to.have.lengthOf(0)
  })
})

describe('Fold4 capture banner', function() {
  const display = {id: 0, width: 904, height: 2316, rotation: 0, revision: 'cover'}
  const banner = {
    version: 1, length: 24, pid: 1
  , realWidth: 904, realHeight: 2316, virtualWidth: 390, virtualHeight: 1000, orientation: 0
  , quirks: {alwaysUpright: true, dumb: false, tear: false}
  }

  it('matches the active physical panel and tolerates integer projection rounding', function() {
    expect(matchesDisplayBanner(banner, display)).to.equal(true)
    const wrongPanel = {...banner, realWidth: 1812, realHeight: 2176}
    expect(matchesDisplayBanner(wrongPanel, display)).to.equal(false)
    expect(matchesDisplayBanner({...banner, virtualWidth: 600}, display)).to.equal(false)
  })

  it('normalizes both minicap-apk landscape axes for an upright banner', function() {
    const rotated = {...banner, orientation: 90, realWidth: 2316, realHeight: 904
    , virtualWidth: 1000, virtualHeight: 390}
    const landscape = {...display, rotation: 90}
    expect(matchesDisplayBanner(rotated, landscape)).to.equal(true)
    expect(matchesDisplayBanner({...rotated, orientation: 0}, landscape)).to.equal(false)
  })
})

describe('Foldable capture recovery', function() {
  this.timeout(5000)

  const target = {id: 0, width: 904, height: 2316, rotation: 0, revision: 'cover'}
  let stopObservers: sinon.SinonStub
    , clients: MockWebSocket[]

  function shutdown() {
    const observers = stopObservers.args
    stopObservers.resetHistory()
    for (const [stop] of observers) {
      stop()
    }
  }

  beforeEach(function() {
    clients = []
    stopObservers = sinon.stub(lifecycle, 'observe')
    sinon.stub(lifecycle, 'fatal').throws(new Error('Capture mismatch killed the device worker'))
  })

  afterEach(function() {
    for (const client of clients) {
      client.terminate()
    }
    shutdown()
    sinon.restore()
  })

  function capture(width: number, frame: number) {
    const data = Buffer.alloc(29)
    data[0] = 1
    data[1] = 24
    data.writeUInt32LE(100, 2)
    data.writeUInt32LE(width, 6)
    data.writeUInt32LE(target.height, 10)
    data.writeUInt32LE(width, 14)
    data.writeUInt32LE(target.height, 18)
    data.writeUInt32LE(1, 24)
    data[28] = frame
    return data
  }

  function deferStop() {
    let finish!: () => void
    const pending = new Promise<void>(resolve => {
      finish = resolve
    })
    return {pending, finish}
  }

  async function setup(widths: Array<number | Promise<number>>, firstStop?: Promise<void>) {
    const display = Object.assign(new EventEmitter(), {
      target, properties: target, refresh: sinon.stub().resolves()
    })
    const events = new EventEmitter()
    let output: PassThrough
      , captureSocket: PassThrough
    let captures = 0
    let stops = 0
    const adb = {
      openLocal: () => {
        const width = widths[captures] ?? target.width
        const frame = ++captures
        events.emit('capture', frame)
        return Bluebird.resolve(width).then(value => {
          captureSocket = new PassThrough()
          captureSocket.write(capture(value, frame))
          return captureSocket
        })
      }
    , shell: () => {
        const stoppingOutput = output
        const stopped = ++stops === 1 ? firstStop : null
        events.emit('stopping')
        return Bluebird.resolve(stopped).then(() => {
          stoppingOutput.end()
        })
      }
    , util: {readAll: () => Bluebird.resolve(Buffer.alloc(0))}
    }
    const minicap = {
      grabber: 'minicap-apk'
    , run: () => {
        output = new PassThrough()
        output.write('PID: 100\n')
        return Bluebird.resolve(output)
      }
    }
    const posture = Object.assign(new EventEmitter(), {supported: true, mode: 'sensor'})
    const producer = await screenPlugin.invoke({
      serial: 'foldable', screenGrabber: 'auto', screenFrameRate: 0, screenJpegQuality: 80
    }, adb, minicap, display, {publicPort: 0}, new EventEmitter(), {on: () => {}}, {}, posture,
    {setRotationHandler: () => {}})

    function subscribe(ws = new MockWebSocket()) {
      clients.push(ws)
      handleScreenConnection(ws as unknown as WebSocket, producer.broadcastSet, producer, 60000)
      ws.emit('message', 'on')
      ws.emit('message', `size ${display.target.revision} ${target.width}x${target.height}`)
      return ws
    }

    function nextFrame(ws: MockWebSocket) {
      return new Promise<Buffer>(resolve => {
        function onSent(data: string | Buffer) {
          if (Buffer.isBuffer(data)) {
            ws.removeListener('sent', onSent)
            resolve(data)
          }
        }
        ws.on('sent', onSent)
      })
    }

    function pushFrames(...frames: number[]) {
      const payloads = frames.map(frame => capture(target.width, frame).subarray(24))
      captureSocket.write(Buffer.concat(payloads))
    }

    return {
      display, producer, subscribe, nextFrame, pushFrames, events, posture
    , socket: () => captureSocket, captures: () => captures
    }
  }

  function slowViewer() {
    const slow = new MockWebSocket()
    const finishWrites: Array<(err?: Error) => void> = []
    const send = slow.send.bind(slow)
    slow.send = (data, options, callback) => {
      if (Buffer.isBuffer(data) && callback) {
        finishWrites.push(callback)
        send(data, options)
      }
      else {
        send(data, options, callback)
      }
    }

    return {slow, finishWrites}
  }

  it('keeps draining JPEGs for fast viewers and sends the newest pending frame to a slow viewer'
  , async function() {
    const context = await setup([target.width])
    const {slow, finishWrites} = slowViewer()
    const fast = context.subscribe()
    const firstSlowFrame = context.nextFrame(slow)
    context.subscribe(slow)
    expect(await firstSlowFrame).to.deep.equal(Buffer.from([1]))

    let nextFastFrame = context.nextFrame(fast)
    context.pushFrames(2, 3)
    expect(await nextFastFrame).to.deep.equal(Buffer.from([3]))
    nextFastFrame = context.nextFrame(fast)
    context.pushFrames(4)
    expect(await nextFastFrame).to.deep.equal(Buffer.from([4]))
    expect(slow.sent.filter(Buffer.isBuffer)).to.deep.equal([Buffer.from([1])])

    const nextSlowFrame = context.nextFrame(slow)
    finishWrites.shift()!()
    expect(await nextSlowFrame).to.deep.equal(Buffer.from([4]))
    finishWrites.shift()!()
  })

  function slowViewer() {
    const ws = new MockWebSocket()
    const finishWrites: Array<(err?: Error) => void> = []
    const send = ws.send.bind(ws)
    ws.send = (data, options, callback) => {
      if (Buffer.isBuffer(data) && callback) {
        finishWrites.push(callback)
        send(data, options)
      }
      else {
        send(data, options, callback)
      }
    }
    return {ws, finishWrites}
  }

  it('leaves capture unread while every viewer is still writing', async function() {
    const context = await setup([target.width])
    const {ws, finishWrites} = slowViewer()
    const first = context.nextFrame(ws)
    context.subscribe(ws)
    expect(await first).to.deep.equal(Buffer.from([1]))
    context.pushFrames(2, 3, 4)
    await delay(20)
    expect(context.socket().readableLength).to.be.greaterThan(0)
    finishWrites.forEach(finish => finish())
  })

  it('keeps the pending frame across a posture change without a restart', async function() {
    const context = await setup([target.width])
    const {ws, finishWrites} = slowViewer()
    const first = context.nextFrame(ws)
    context.subscribe(ws)
    expect(await first).to.deep.equal(Buffer.from([1]))
    context.pushFrames(2)
    await delay(20)
    context.posture.mode = 'tabletop'
    context.posture.emit('change')
    const next = context.nextFrame(ws)
    finishWrites.shift()!()
    expect(await next).to.deep.equal(Buffer.from([2]))
  })

  it('keeps the pending frame across a posture transition without a restart', async function() {
    const context = await setup([target.width])
    const {ws, finishWrites} = slowViewer()
    const first = context.nextFrame(ws)
    context.subscribe(ws)
    expect(await first).to.deep.equal(Buffer.from([1]))
    context.pushFrames(2)
    await delay(20)
    context.producer.beginPostureTransition()
    context.producer.endPostureTransition()
    const next = context.nextFrame(ws)
    finishWrites.shift()!()
    expect(await next).to.deep.equal(Buffer.from([2]))
  })

  it('pauses capture while all viewers are busy and drains to the latest frame on resume'
  , async function() {
    const context = await setup([target.width])
    const {slow, finishWrites} = slowViewer()
    const firstFrame = context.nextFrame(slow)
    context.subscribe(slow)
    expect(await firstFrame).to.deep.equal(Buffer.from([1]))

    context.pushFrames(2, 3, 4)
    await new Promise(resolve => setImmediate(resolve))
    expect(context.socket().readableLength).to.equal(15)
    const nextFrame = context.nextFrame(slow)
    finishWrites.shift()!()
    expect(await nextFrame).to.deep.equal(Buffer.from([4]))
    finishWrites.shift()!()
  })

  it('resumes capture for a viewer joining while the existing viewer is busy', async function() {
    const context = await setup([target.width])
    const {slow, finishWrites} = slowViewer()
    const firstFrame = context.nextFrame(slow)
    context.subscribe(slow)
    await firstFrame

    context.pushFrames(2, 3)
    await new Promise(resolve => setImmediate(resolve))
    const fast = new MockWebSocket()
    const fastFrame = context.nextFrame(fast)
    context.subscribe(fast)
    expect(await fastFrame).to.deep.equal(Buffer.from([3]))
    expect(slow.sent.filter(Buffer.isBuffer)).to.deep.equal([Buffer.from([1])])
    const nextSlowFrame = context.nextFrame(slow)
    finishWrites.shift()!()
    expect(await nextSlowFrame).to.deep.equal(Buffer.from([3]))
    finishWrites.shift()!()
  })

  for (const notification of ['posture change', 'posture hold']) {
    it(`keeps a pending frame across a ${notification} without restarting capture`
    , async function() {
      const context = await setup([target.width])
      const {slow, finishWrites} = slowViewer()
      const fast = context.subscribe()
      const firstFrame = context.nextFrame(slow)
      context.subscribe(slow)
      await firstFrame

      const fastFrame = context.nextFrame(fast)
      context.pushFrames(2)
      expect(await fastFrame).to.deep.equal(Buffer.from([2]))
      const nextSlowFrame = context.nextFrame(slow)

      if (notification === 'posture hold') {
        context.producer.beginPostureTransition()
        const needFrame = context.producer.needFrame.bind(context.producer)
        await new Promise<void>(resolve => {
          sinon.stub(context.producer, 'needFrame').callsFake(() => {
            needFrame()
            resolve()
          })
          finishWrites.shift()!()
        })
        expect(slow.sent.filter(Buffer.isBuffer)).to.deep.equal([Buffer.from([1])])
        context.producer.endPostureTransition()
      }
      else {
        context.posture.mode = 'tabletop'
        context.posture.emit('change')
        finishWrites.shift()!()
      }

      expect(await nextSlowFrame).to.deep.equal(Buffer.from([2]))
      expect(context.captures()).to.equal(1)
      finishWrites.shift()!()
    })
  }

  it('drops two mismatched captures and publishes the matching frame', async function() {
    const context = await setup([1812, 1812, target.width])
    const ws = context.subscribe()
    expect(await context.nextFrame(ws)).to.deep.equal(Buffer.from([3]))
    expect(ws.sent.filter(Buffer.isBuffer)).to.have.length(1)
    expect(ws.sent.filter(message => typeof message === 'string' && message.startsWith('start ')))
      .to.have.length(1)
  })

  it('closes the exhausted subscription and starts again for a new viewer', async function() {
    const context = await setup([1812, 1812, 1812, target.width])
    const ws = context.subscribe()
    expect(await once(ws, 'closing')).to.deep.equal([1011, 'capture-unavailable'])
    expect(ws.readyState).to.equal(WebSocket.CLOSING)
    expect(ws.sent.filter(Buffer.isBuffer)).to.be.empty
    ws.emit('message', 'on')
    expect(context.producer.broadcastSet.count).to.equal(0)
    expect(context.captures()).to.equal(3)

    const next = context.subscribe()
    expect(await context.nextFrame(next)).to.deep.equal(Buffer.from([4]))
  })

  for (const change of ['display revision', 'projection size']) {
    it(`discards the previous retry when the ${change} changes`, async function() {
      const context = await setup([1812, target.width])
      const ws = context.subscribe()
      await new Promise<void>(resolve => context.producer.once('stop', resolve))
      await new Promise(resolve => setImmediate(resolve))
      const frame = context.nextFrame(ws)
      if (change === 'display revision') {
        context.display.target = {...target, revision: 'inner'}
        context.display.emit('change', context.display.target)
      }
      else {
        ws.emit('message', `size ${target.revision} 390x1000`)
      }

      expect(await frame).to.deep.equal(Buffer.from([2]))
      await delay(250)
      expect(context.captures()).to.equal(2)
      expect(ws.readyState).to.equal(WebSocket.OPEN)
    })

    it(`restarts for a new ${change} while the mismatched capture is stopping`, async function() {
      const firstStop = deferStop()
      const nextWidth = change === 'display revision' ? 1000 : target.width
      const context = await setup([1812, nextWidth], firstStop.pending)
      const ws = context.subscribe()
      await once(context.events, 'stopping')

      const frame = context.nextFrame(ws)
      if (change === 'display revision') {
        context.display.target = {...target, width: nextWidth, revision: 'inner'}
        context.display.emit('change', context.display.target)
        ws.emit('message', 'size inner 500x1158')
      }
      else {
        ws.emit('message', `size ${target.revision} 390x1000`)
      }
      firstStop.finish()

      expect(await frame).to.deep.equal(Buffer.from([2]))
      expect(ws.sent.filter(Buffer.isBuffer)).to.have.length(1)
      expect(context.captures()).to.equal(2)
      expect(ws.readyState).to.equal(WebSocket.OPEN)
    })
  }

  it('drops the queued restart when the last viewer leaves during teardown', async function() {
    const firstStop = deferStop()
    const context = await setup([1812, target.width], firstStop.pending)
    const ws = context.subscribe()
    await once(context.events, 'stopping')
    ws.emit('message', `size ${target.revision} 390x1000`)
    ws.emit('message', 'off')
    const stopped = new Promise<void>(resolve => {
      context.producer.once('stop', resolve)
    })
    firstStop.finish()

    await stopped
    await delay(250)
    expect(context.captures()).to.equal(1)
    expect(ws.sent.filter(Buffer.isBuffer)).to.be.empty
  })

  it('does not count a failed start after its projection was replaced', async function() {
    let rejectFirst!: (error: Error) => void
    const first = new Promise<number>((_resolve, reject) => {
      rejectFirst = reject
    })
    const context = await setup([first, target.width])
    const ws = context.subscribe()
    await once(context.events, 'capture')

    const frame = context.nextFrame(ws)
    ws.emit('message', `size ${target.revision} 390x1000`)
    rejectFirst(new Error('The previous capture socket failed'))
    expect(await frame).to.deep.equal(Buffer.from([2]))
    expect(context.producer.failCounter.values).to.be.empty
  })

  for (const action of ['unsubscribing', 'shutdown']) {
    it(`does not retry a pending capture after ${action}`, async function() {
      const context = await setup([1812, target.width])
      const ws = context.subscribe()
      await new Promise<void>(resolve => context.producer.once('stop', resolve))
      await new Promise(resolve => setImmediate(resolve))

      if (action === 'unsubscribing') {
        ws.emit('message', 'off')
      }
      else {
        shutdown()
      }
      await delay(250)
      expect(context.captures()).to.equal(1)
      expect(ws.sent.filter(Buffer.isBuffer)).to.be.empty
    })
  }
})
