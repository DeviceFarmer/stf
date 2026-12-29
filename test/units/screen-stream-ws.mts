import EventEmitter, {once} from 'node:events'
import {PassThrough} from 'node:stream'
import {setTimeout as delay} from 'node:timers/promises'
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
import {H264Producer} from '../../lib/units/device/plugins/screen/h264/producer.js'
import {createH264Session} from '../../lib/units/device/plugins/screen/h264/session.js'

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
        return Promise.resolve(width).then(value => {
          captureSocket = new PassThrough()
          captureSocket.write(capture(value, frame))
          return captureSocket
        })
      }
    , shell: (_serial: string, command: string | unknown[]) => {
        if (typeof command === 'string') {
          // Asks whether minicap is gone
          return Promise.resolve()
        }
        const stoppingOutput = output
        const stopped = ++stops === 1 ? firstStop : null
        events.emit('stopping')
        return Promise.resolve(stopped).then(() => {
          stoppingOutput.end()
        })
      }
    , util: {readAll: () => Promise.resolve(Buffer.from('gone'))}
    }
    const minicap = {
      grabber: 'minicap-apk'
    , run: () => {
        output = new PassThrough()
        output.write('PID: 100\n')
        return Promise.resolve(output)
      }
    }
    const posture = Object.assign(new EventEmitter(), {supported: true, mode: 'sensor'})
    const producer = await screenPlugin.invoke({
      serial: 'foldable', screenGrabber: 'auto', screenFrameRate: 0, screenJpegQuality: 80
    }, adb, minicap, display, {publicPort: 0}, new EventEmitter(), {on: () => {}}, {}, posture,
    {setRotationHandler: () => {}}, {path: null, available: false}, {level: 30})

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

  it('sends a frame that arrived during a posture hold when the hold ends', async function() {
    const context = await setup([target.width])
    const ws = context.subscribe()
    await context.nextFrame(ws)

    context.producer.beginPostureTransition()
    context.pushFrames(2)
    await delay(20)
    expect(ws.sent.filter(Buffer.isBuffer)).to.deep.equal([Buffer.from([1])])
    context.producer.endPostureTransition()
    await delay(20)
    expect(ws.sent.filter(Buffer.isBuffer)).to.deep.equal([Buffer.from([1]), Buffer.from([2])])
    expect(context.captures()).to.equal(1)
  })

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

describe('H.264 screen negotiation', function() {
  const target = {id: 0, width: 1080, height: 2400, rotation: 90, revision: 'primary'}
  let clock: sinon.SinonFakeTimers

  beforeEach(function() {
    clock = sinon.useFakeTimers()
  })

  afterEach(function() {
    clock.restore()
  })

  class FakeProducer extends EventEmitter {
    available = true
    start = sinon.stub().resolves()
    stop = sinon.stub().resolves()
    restart = sinon.stub().resolves()
    requestKeyframe = sinon.spy()
  }

  function setup({enabled = true, log = {info: () => {}, warn: () => {}}} = {}) {
    const producer = new FakeProducer()
    const session = createH264Session({
      producer: producer as any
    , display: {target}
    , enabled
    , log
    })
    const jpegSet = new BroadcastSet<ScreenClient>()
    const frameProducer = {banner: {jpeg: true}, updateProjection: sinon.spy()}
    function connect() {
      const ws = new MockWebSocket()
      handleScreenConnection(ws as unknown as WebSocket, jpegSet, frameProducer, 60000, session)
      return ws
    }
    return {producer, session, jpegSet, frameProducer, connect}
  }

  function texts(ws: MockWebSocket) {
    return ws.sent.filter((data): data is string => typeof data === 'string')
  }

  it('h264 before on joins h264 set', function() {
    const {producer, session, jpegSet, connect} = setup()
    const ws = connect()
    // ws delivers messages as Buffers
    ws.emit('message', Buffer.from('h264'))
    ws.emit('message', Buffer.from('on'))
    expect(session.set.count).to.equal(1)
    expect(jpegSet.count).to.equal(0)
    expect(producer.start.called).to.be.false

    ws.emit('message', Buffer.from('size primary 1200x600'))
    expect(producer.start.calledOnceWith(1200)).to.be.true

    producer.emit('header', {codec: 'avc1.640028', width: 1200, height: 540})
    const [start, header] = texts(ws)
    expect(start).to.match(/^start /)
    expect(JSON.parse(start!.slice(6))).to.deep.equal({
      version: 1, realWidth: 1200, realHeight: 540, virtualWidth: 1200, virtualHeight: 540
    , orientation: 90, quirks: {dumb: false, alwaysUpright: true, tear: false}, display: target
    })
    expect(header).to.equal('h264 {"codec":"avc1.640028","width":1200,"height":540}')

    producer.emit('frame', 2, Buffer.from([0, 0, 0, 1, 0x65]))
    expect(ws.sent.filter(Buffer.isBuffer)).to.deep.equal([Buffer.from([2, 0, 0, 0, 1, 0x65])])

    ws.emit('message', 'h264 keyframe')
    expect(producer.requestKeyframe.callCount).to.equal(2)
  })

  it('replays banner and header to a viewer joining a running stream', function() {
    const {producer, connect} = setup()
    const first = connect()
    first.emit('message', 'h264')
    first.emit('message', 'on')
    first.emit('message', 'size 1200x600')
    producer.emit('header', {codec: 'avc1.640028', width: 1200, height: 540})
    producer.emit('frame', 2, Buffer.from([1]))

    const second = connect()
    second.emit('message', 'h264')
    second.emit('message', 'on')
    expect(texts(second).map(text => text.split(' ')[0])).to.deep.equal(['start', 'h264'])
    expect(producer.requestKeyframe.callCount).to.equal(2)
    producer.emit('frame', 1, Buffer.from([2]))
    expect(second.sent.filter(Buffer.isBuffer)).to.be.empty
    producer.emit('frame', 0, Buffer.from([3]))
    expect(second.sent.filter(Buffer.isBuffer)).to.deep.equal([Buffer.from([2, 3])])
    expect(producer.start.callCount).to.equal(1)
  })

  it('jpeg after h264 moves client to jpeg set', function() {
    const {producer, session, jpegSet, frameProducer, connect} = setup()
    const ws = connect()
    ws.emit('message', 'h264')
    ws.emit('message', 'on')
    ws.emit('message', 'size primary 1200x600')
    expect(frameProducer.updateProjection.called).to.be.false

    ws.emit('message', 'jpeg')
    expect(session.set.count).to.equal(0)
    expect(producer.stop.calledOnce).to.be.true
    expect(jpegSet.count).to.equal(0)

    ws.emit('message', 'on')
    expect(jpegSet.count).to.equal(1)
    expect(session.set.count).to.equal(0)
    // the size given while on H.264 now shapes the JPEG projection
    expect(frameProducer.updateProjection.calledOnceWith(1200, 600, 'primary')).to.be.true
  })

  const fallbacks: Array<[string, string[]]> = [
    ['off, jpeg, on', ['off', 'jpeg', 'on']]
  , ['jpeg, off, on', ['jpeg', 'off', 'on']]
  , ['producer unavailable, jpeg, off, on', ['unavailable', 'jpeg', 'off', 'on']]
  ]
  for (const [name, steps] of fallbacks) {
    it(`replays the last size to minicap once after h264, on, size, ${name}`, function() {
      const {producer, session, jpegSet, frameProducer, connect} = setup()
      const ws = connect()
      ws.emit('message', 'h264')
      ws.emit('message', 'on')
      ws.emit('message', 'size primary 1200x600')
      for (const step of steps) {
        if (step === 'unavailable') {
          producer.available = false
          producer.emit('unavailable', 'scrcpy-server failed 3 times')
        }
        else {
          ws.emit('message', step)
        }
      }
      expect(session.set.count).to.equal(0)
      expect(jpegSet.count).to.equal(1)
      expect(frameProducer.updateProjection.args).to.deep.equal([[1200, 600, 'primary']])
      ws.emit('message', 'off')
      ws.emit('message', 'on')
      expect(frameProducer.updateProjection.callCount).to.equal(1)
    })
  }

  it('a size sent between h264 and on does not resize the shared minicap stream', function() {
    const {producer, session, frameProducer, connect} = setup()
    const jpegViewer = connect()
    jpegViewer.emit('message', 'on')
    jpegViewer.emit('message', 'size 400x800')
    expect(frameProducer.updateProjection.calledOnceWith(400, 800)).to.be.true

    const ws = connect()
    ws.emit('message', 'h264')
    ws.emit('message', 'size 1200x600')
    expect(frameProducer.updateProjection.callCount).to.equal(1)
    ws.emit('message', 'on')
    expect(session.set.count).to.equal(1)
    expect(producer.start.calledOnceWith(1200)).to.be.true
  })

  it('a size sent between h264 and on reaches minicap when h264 is refused on on', function() {
    const {producer, jpegSet, frameProducer, connect} = setup()
    const ws = connect()
    ws.emit('message', 'h264')
    ws.emit('message', 'size 1200x600')
    producer.available = false
    ws.emit('message', 'on')
    expect(jpegSet.count).to.equal(1)
    expect(frameProducer.updateProjection.calledOnceWith(1200, 600)).to.be.true
  })

  it('a size sent after the producer gave up reaches minicap on the fallback', function() {
    const {producer, jpegSet, frameProducer, connect} = setup()
    const ws = connect()
    ws.emit('message', 'h264')
    ws.emit('message', 'on')
    ws.emit('message', 'size primary 1200x600')
    producer.available = false
    producer.emit('unavailable', 'no frame within 6 s')
    ws.emit('message', 'size primary 900x500')
    for (const step of ['jpeg', 'off', 'on']) {
      ws.emit('message', step)
    }
    expect(jpegSet.count).to.equal(1)
    expect(frameProducer.updateProjection.lastCall.args).to.deep.equal([900, 500, 'primary'])
  })

  for (const withHeader of [true, false]) {
    it(`moves the viewer to minicap itself when the producer gives up (${withHeader ?
      'after a header' : 'before any header'})`, async function() {
      const {producer, session, jpegSet, frameProducer, connect} = setup()
      const ws = connect()
      ws.emit('message', 'h264')
      ws.emit('message', 'on')
      ws.emit('message', 'size primary 1200x600')
      if (withHeader) {
        producer.emit('header', {codec: 'avc1.640028', width: 1200, height: 540})
        producer.emit('frame', 2, Buffer.from([1]))
      }
      producer.available = false
      producer.emit('unavailable', 'scrcpy-server failed 3 times')
      expect(texts(ws)).to.include('h264 unavailable')
      expect(session.set.count).to.equal(0)
      expect(jpegSet.count).to.equal(1)
      expect(frameProducer.updateProjection.args).to.deep.equal([[1200, 600, 'primary']])

      const jpeg = Buffer.from([0xff, 0xd8, 1])
      await jpegSet.values()[0]!.onFrame(jpeg)
      expect(ws.sent.filter(Buffer.isBuffer).at(-1)).to.deep.equal(jpeg)

      // the browser answers with `jpeg` only: minicap keeps running for it
      let removed = 0
      jpegSet.on('remove', () => removed++)
      ws.emit('message', 'jpeg')
      expect(jpegSet.count).to.equal(1)
      expect(removed).to.equal(0)
      expect(frameProducer.updateProjection.callCount).to.equal(1)
    })
  }

  for (const refusedAt of ['h264', 'on']) {
    it(`a refusal at ${refusedAt} leaves the viewer on minicap without a restart`, function() {
      const {producer, session, jpegSet, connect} = setup()
      let removed = 0
      jpegSet.on('remove', () => removed++)
      const ws = connect()
      if (refusedAt === 'h264') {
        producer.available = false
      }
      ws.emit('message', 'h264')
      producer.available = false
      ws.emit('message', 'on')
      expect(texts(ws)).to.deep.equal(['h264 unavailable'])
      ws.emit('message', 'jpeg')
      expect(session.set.count).to.equal(0)
      expect(jpegSet.count).to.equal(1)
      expect(removed).to.equal(0)
    })
  }

  it('answers h264 unavailable on on when the producer failed after h264', function() {
    const {producer, session, jpegSet, connect} = setup()
    const ws = connect()
    ws.emit('message', 'h264')
    producer.available = false
    ws.emit('message', 'on')
    expect(texts(ws)).to.deep.equal(['h264 unavailable'])
    expect(session.set.count).to.equal(0)
    expect(jpegSet.count).to.equal(1)
    expect(producer.start.called).to.be.false
  })

  const tick = (ms: number) => clock.tickAsync(ms)
  for (const leave of ['none', 'off', 'jpeg', 'close']) {
    it(`a backpressure drop asks for a keyframe 2.5 s later unless the viewer left (${leave})`,
      async function() {
        const {producer, connect} = setup()
        const ws = connect()
        ws.emit('message', 'h264')
        ws.emit('message', 'on')
        ws.emit('message', 'size primary 1200x600')
        producer.emit('header', {codec: 'avc1.640028', width: 1200, height: 540})
        producer.emit('frame', 2, Buffer.from([1]))
        Object.assign(ws, {bufferedAmount: 2 * 1024 * 1024})
        producer.emit('frame', 1, Buffer.from([2]))
        expect(ws.sent.filter(Buffer.isBuffer)).to.have.length(1)
        const requests = producer.requestKeyframe.callCount
        if (leave === 'close') {
          ws.terminate()
        }
        else if (leave !== 'none') {
          ws.emit('message', leave)
        }
        Object.assign(ws, {bufferedAmount: 0})
        await tick(2500)
        expect(producer.requestKeyframe.callCount).to.equal(requests + (leave === 'none' ? 1 : 0))
      })
  }

  it('ignores h264 keyframe from a client not on h264', function() {
    const {producer, connect} = setup()
    const ws = connect()
    ws.emit('message', 'on')
    ws.emit('message', 'h264 keyframe')
    expect(producer.requestKeyframe.called).to.be.false
  })

  it('h264 with screenCodec=jpeg replies unavailable', function() {
    const {producer, session, jpegSet, connect} = setup({enabled: false})
    const ws = connect()
    ws.emit('message', 'h264')
    expect(texts(ws)).to.deep.equal(['h264 unavailable'])
    ws.emit('message', 'on')
    expect(jpegSet.count).to.equal(1)
    expect(session.set.count).to.equal(0)
    expect(producer.start.called).to.be.false
  })

  it('h264 unavailable falls back', function() {
    const {producer, session, jpegSet, connect} = setup()
    const ws = connect()
    ws.emit('message', 'h264')
    ws.emit('message', 'on')
    ws.emit('message', 'size 1200x600')

    producer.available = false
    producer.emit('unavailable', 'scrcpy-server failed 3 times')
    expect(texts(ws)).to.deep.equal(['h264 unavailable'])
    expect(session.set.count).to.equal(0)

    ws.emit('message', 'jpeg')
    ws.emit('message', 'on')
    expect(jpegSet.count).to.equal(1)

    const next = connect()
    next.emit('message', 'h264')
    expect(texts(next)).to.deep.equal(['h264 unavailable'])
  })

  it('legacy client without h264 unchanged', function() {
    const {producer, session, jpegSet, frameProducer, connect} = setup()
    const ws = connect()
    ws.emit('message', 'on')
    ws.emit('message', 'size primary 1200x600')
    expect(jpegSet.count).to.equal(1)
    expect(session.set.count).to.equal(0)
    expect(frameProducer.updateProjection.calledOnceWith(1200, 600, 'primary')).to.be.true
    producer.emit('header', {codec: 'avc1.640028', width: 1200, height: 540})
    producer.emit('frame', 2, Buffer.from([1]))
    expect(ws.sent).to.be.empty
    expect(producer.start.called).to.be.false
    // h264 after on is ignored, also for later reconnections
    ws.emit('message', 'h264')
    ws.emit('message', 'on')
    expect(session.set.count).to.equal(0)
    ws.emit('message', 'off')
    ws.emit('message', 'on')
    expect(session.set.count).to.equal(0)
    expect(jpegSet.count).to.equal(1)
    ws.emit('message', 'off')
    expect(jpegSet.count).to.equal(0)
  })

  it('size change under 20% does not restart', function() {
    const {producer, connect} = setup()
    const ws = connect()
    ws.emit('message', 'h264')
    ws.emit('message', 'on')
    ws.emit('message', 'size 1000x500')
    expect(producer.start.calledOnceWith(1000)).to.be.true

    ws.emit('message', 'size 1150x500')
    clock.tick(2000)
    expect(producer.restart.called).to.be.false

    ws.emit('message', 'size 1300x500')
    clock.tick(500)
    ws.emit('message', 'size 1400x500')
    clock.tick(999)
    expect(producer.restart.called).to.be.false
    clock.tick(1)
    expect(producer.restart.calledOnceWith(1400)).to.be.true
  })

  it('starts with the display size when the viewer sends none', function() {
    const {producer, connect} = setup()
    const ws = connect()
    ws.emit('message', 'h264')
    ws.emit('message', 'on')
    clock.tick(999)
    expect(producer.start.called).to.be.false
    clock.tick(1)
    expect(producer.start.calledOnceWith(2400)).to.be.true
  })

  it('stops the producer when the last h264 viewer leaves', function() {
    const log = {info: sinon.spy(), warn: sinon.spy()}
    const {producer, session, connect} = setup({log})
    const first = connect()
    const second = connect()
    for (const ws of [first, second]) {
      ws.emit('message', 'h264')
      ws.emit('message', 'on')
      ws.emit('message', 'size 1000x500')
    }
    first.emit('message', 'off')
    expect(producer.stop.called).to.be.false
    // a retry teardown emits stop without removing viewers
    producer.emit('stop')
    expect(session.set.count).to.equal(1)
    second.emit('close')
    expect(producer.stop.calledOnce).to.be.true
    // operators read start and stop of scrcpy-server from the provider log
    expect(log.info.calledWith('Stopping H.264 screen, no viewers left')).to.be.true
  })
})

describe('display polling with H.264 viewers', function() {
  const target = {id: 0, width: 904, height: 2316, rotation: 0, revision: 'cover'}
  let clock: sinon.SinonFakeTimers
    , observe: sinon.SinonStub

  beforeEach(function() {
    observe = sinon.stub(lifecycle, 'observe')
    sinon.stub(H264Producer.prototype, 'start').resolves()
    sinon.stub(H264Producer.prototype, 'stop').resolves()
    sinon.stub(H264Producer.prototype, 'available').get(() => true)
  })

  afterEach(function() {
    for (const [stop] of observe.args) {
      stop()
    }
    clock?.restore()
    sinon.restore()
  })

  it('shutdown waits for the H.264 screen to stop', async function() {
    let stopped!: () => void
    ;(H264Producer.prototype.stop as sinon.SinonStub).returns(new Promise<void>(resolve => {
      stopped = resolve
    }))
    const display = Object.assign(new EventEmitter(), {
      target, properties: target, refresh: sinon.stub().resolves()
    })
    const posture = Object.assign(new EventEmitter(), {supported: true, mode: 'sensor'})
    await screenPlugin.invoke({
      serial: 'foldable', screenGrabber: 'auto', screenFrameRate: 0, screenJpegQuality: 80
    , screenCodec: 'auto', screenH264BitRate: 4000000, screenH264MaxFps: 60
    , screenH264KeyframeInterval: 2
    }, {}, {grabber: 'minicap-apk'}, display, {publicPort: 0}, new EventEmitter()
    , {on: () => {}}, {}, posture, {setRotationHandler: () => {}}
    , {path: '/data/local/tmp/stf-scrcpy-server.jar', available: true}, {level: 30})
    const observers = observe.args.map(([fn]) => fn)
    observe.resetHistory()
    let settled = false
    const settling = Promise.all(observers.map(fn => fn())).then(() => {
      settled = true
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(settled).to.be.false
    stopped()
    await settling
    expect(settled).to.be.true
  })

  it('display polling runs with only h264 viewers', async function() {
    const display = Object.assign(new EventEmitter(), {
      target, properties: target, refresh: sinon.stub().resolves()
    })
    const posture = Object.assign(new EventEmitter(), {supported: true, mode: 'sensor'})
    const producer = await screenPlugin.invoke({
      serial: 'foldable', screenGrabber: 'auto', screenFrameRate: 0, screenJpegQuality: 80
    , screenCodec: 'auto', screenH264BitRate: 4000000, screenH264MaxFps: 60
    , screenH264KeyframeInterval: 2
    }, {}, {grabber: 'minicap-apk'}, display, {publicPort: 0}, new EventEmitter()
    , {on: () => {}}, {}, posture, {setRotationHandler: () => {}}
    , {path: '/data/local/tmp/stf-scrcpy-server.jar', available: true}, {level: 30})
    const startMinicap = sinon.stub(producer, 'start')
    // after invoke: the server and syrup need real timers to come up
    clock = sinon.useFakeTimers()

    const ws = new MockWebSocket()
    handleScreenConnection(ws as unknown as WebSocket, producer.broadcastSet, producer, 60000
    , producer.h264)
    ws.emit('message', 'h264')
    ws.emit('message', 'on')
    expect(producer.h264.set.count).to.equal(1)
    expect(producer.broadcastSet.count).to.equal(0)
    expect(startMinicap.called).to.be.false
    expect(display.refresh.callCount).to.equal(1)
    clock.tick(4000)
    expect(display.refresh.callCount).to.equal(3)

    ws.emit('message', 'off')
    clock.tick(4000)
    expect(display.refresh.callCount).to.equal(3)
    ws.terminate()
  })
})

describe('sound over the screen WebSocket', function() {
  const producer = {banner: null, updateProjection() {}}
  function connect(audio?: unknown) {
    const ws = new MockWebSocket()
    handleScreenConnection(ws as unknown as WebSocket, new BroadcastSet<ScreenClient>(), producer
    , 60000, undefined, audio as never)
    return ws
  }

  it('is offered on connect only when it is available', function() {
    for (const audio of [undefined, {available: () => false, leave() {}}]) {
      const ws = connect(audio)
      expect(ws.sent).to.eql([])
      ws.terminate()
    }
    const ws = connect({available: () => true, leave() {}})
    expect(ws.sent).to.eql(['audio available'])
    ws.terminate()
  })

  it('joins, confirms, and leaves when the socket closes', function() {
    const audio = {
      available: () => true, join: sinon.spy(), confirm: sinon.spy(), leave: sinon.spy()
    }
    const ws = connect(audio)
    ws.emit('message', 'audio mp3')
    expect(audio.join.called).to.equal(false)
    ws.emit('message', 'audio raw')
    const [id, listener] = audio.join.firstCall.args
    expect(listener.codec).to.equal('raw')
    listener.start('raw')
    listener.packet(Buffer.from('pcm'))
    listener.unavailable()
    expect(ws.sent.map(String)).to.eql(['audio available', 'audio raw', 'pcm', 'audio unavailable'])
    ws.emit('message', 'audio ack')
    expect(audio.confirm.args).to.eql([[id]])
    ws.terminate()
    expect(audio.leave.args).to.eql([[id]])
  })
})
