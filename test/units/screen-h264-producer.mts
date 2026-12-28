import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Duplex, PassThrough} from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sinon from 'sinon'
import {H264Producer} from '../../lib/units/device/plugins/screen/h264/producer.js'
import {killCommand} from '../../lib/units/device/plugins/screen/util/scrcpy-server.js'
import scrcpyResource, {
  pushJar, resolveScrcpyJar, sha256File
} from '../../lib/units/device/resources/scrcpy.js'

class FakeSocket extends Duplex {
  written: Buffer[] = []
  ended = false
  _read() {}
  _write(chunk: Buffer, _enc: string, cb: () => void) {
    this.written.push(chunk)
    cb()
  }
  _final(cb: () => void) {
    this.ended = true
    cb()
  }
}

type OpenScript = (path: string) => Promise<Duplex>

function fakeAdb() {
  const adb = {
    shells: [] as (string | string[])[]
    , shellStreams: [] as PassThrough[]
    , opened: [] as string[]
    , sockets: [] as FakeSocket[]
    , script: [] as OpenScript[]
    // server start held until the test resolves it; pkill never answering
    , heldShells: [] as (() => void)[]
    , holdServerShell: false
    , hangPkill: false
    // what dumpsys power says
    , wakefulness: 'Awake'
    , shell(_serial: string, cmd: string | string[]) {
      adb.shells.push(cmd)
      if (Array.isArray(cmd) && adb.hangPkill) {
        return new Promise<PassThrough>(() => {})
      }
      const out = new PassThrough()
      adb.shellStreams.push(out)
      if (Array.isArray(cmd)) {
        out.end(cmd[0] === 'dumpsys' ? `  mWakefulness=${adb.wakefulness}\r\n` : '')
      }
      if (!Array.isArray(cmd) && adb.holdServerShell) {
        return new Promise<PassThrough>(resolve => adb.heldShells.push(() => resolve(out)))
      }
      return Promise.resolve(out)
    }
    , openLocal(_serial: string, path: string) {
      adb.opened.push(path)
      const next = adb.script.shift()
      if (next) {
        return next(path)
      }
      const socket = new FakeSocket()
      adb.sockets.push(socket)
      return Promise.resolve(socket)
    }
  }
  return adb
}

const noop = () => {}
const log = {debug: noop, info: noop, warn: noop, error: noop}
const SPS = Buffer.from([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xac])
const PPS = Buffer.from([0, 0, 0, 1, 0x68, 0xee])
const CONFIG = Buffer.concat([SPS, PPS])

function header(flags: bigint, size: number) {
  const b = Buffer.alloc(12)
  b.writeBigUInt64BE(flags)
  b.writeUInt32BE(size, 8)
  return b
}

function session(width: number, height: number) {
  const b = Buffer.alloc(12)
  b.writeUInt32BE(0x80000000, 0)
  b.writeUInt32BE(width, 4)
  b.writeUInt32BE(height, 8)
  return b
}

const packet = (flags: bigint, data: Buffer) => Buffer.concat([header(flags, data.length), data])
const configPacket = () => packet(1n << 62n, CONFIG)
const keyPacket = (data: Buffer) => packet(1n << 61n, data)
const deltaPacket = (data: Buffer) => packet(0n, data)

// dummy byte + codec id + session + config + key, as scrcpy sends it
function streamStart(width = 1080, height = 2400, key = Buffer.from([0, 0, 0, 1, 0x65, 1])) {
  return Buffer.concat([
    Buffer.from([0]), Buffer.from([0x68, 0x32, 0x36, 0x34])
    , session(width, height), configPacket(), keyPacket(key)
  ])
}

// dummy byte + codec id + session + config, then the encoder stalls
function configOnly() {
  return Buffer.concat([
    Buffer.from([0]), Buffer.from([0x68, 0x32, 0x36, 0x34]), session(1080, 2400), configPacket()
  ])
}

// what a reset brings: a new session with its own config and key
function newSession() {
  return Buffer.concat([
    session(1080, 2400), configPacket(), keyPacket(Buffer.from([0, 0, 0, 1, 0x65, 2]))
  ])
}

const RESET = Buffer.from([0x11])

function sock(adb: ReturnType<typeof fakeAdb>, i: number) {
  const socket = adb.sockets[i]
  assert.ok(socket, `no socket ${i}`)
  return socket
}

const flush = () => new Promise(resolve => setImmediate(resolve))

function makeProducer(adb: ReturnType<typeof fakeAdb>, overrides: Record<string, unknown> = {}) {
  const ensured = {count: 0}
  const producer = new H264Producer({
    adb
    , serial: 'emulator-5554'
    , jar: {
      path: '/data/local/tmp/stf-scrcpy-server.jar'
      , available: true
      , ensure: () => {
        ensured.count++
        return Promise.resolve()
      }
    }
    , sdk: 34
    , bitRate: 4000000
    , maxFps: 60
    , log
    , ...overrides
  })
  const events = {
    headers: [] as {codec: string; width: number; height: number}[]
    , frames: [] as {kind: number; data: Buffer}[]
    , unavailable: [] as string[]
    , stops: 0
  }
  producer.on('header', h => events.headers.push(h))
  producer.on('frame', (kind, data) => events.frames.push({kind, data}))
  producer.on('unavailable', r => events.unavailable.push(r))
  producer.on('stop', () => events.stops++)
  return {producer, events, ensured}
}

function scidOf(cmd: string | string[]) {
  const m = /scid=([0-9a-f]{8}) /.exec(String(cmd))
  assert.ok(m, `no scid in ${cmd}`)
  return m[1]!
}

describe('H264Producer', () => {
  let clock: sinon.SinonFakeTimers | null = null
  let producer: H264Producer | null = null

  afterEach(async() => {
    if (producer) {
      const stopped = producer.stop()
      if (clock) {
        await clock.tickAsync(10)
      }
      await stopped
      producer = null
    }
    if (clock) {
      clock.restore()
      clock = null
    }
  })

  it('prepends config to key and emits header with avc1 codec and session size', async() => {
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)

    assert.equal(adb.shells.length, 1)
    const cmd = String(adb.shells[0])
    const scid = scidOf(cmd)
    assert.ok(cmd.startsWith(
      'CLASSPATH=/data/local/tmp/stf-scrcpy-server.jar app_process / ' +
      'com.genymobile.scrcpy.Server 5.0.1 '))
    assert.ok(cmd.endsWith(
      `scid=${scid} log_level=info tunnel_forward=true audio=false ` +
      'clipboard_autosync=false cleanup=false power_on=false ' +
      'send_device_meta=false max_size=1920 video_bit_rate=4000000 max_fps=60'))
    assert.deepEqual(adb.opened, [`localabstract:scrcpy_${scid}`, `localabstract:scrcpy_${scid}`])

    const video = sock(adb, 0)
    const key = Buffer.from([0, 0, 0, 1, 0x65, 1])
    video.push(streamStart(1080, 2400, key))
    video.push(deltaPacket(Buffer.from([7])))
    video.push(keyPacket(Buffer.from([8])))
    await flush()

    assert.deepEqual(p.events.headers, [{codec: 'avc1.640028', width: 1080, height: 2400}])
    assert.deepEqual(p.events.frames.map(f => f.kind), [2, 1, 0])
    assert.deepEqual(p.events.frames[0]!.data, Buffer.concat([CONFIG, key]))
    assert.deepEqual(p.events.frames[1]!.data, Buffer.from([7]))
    assert.deepEqual(p.events.frames[2]!.data, Buffer.concat([CONFIG, Buffer.from([8])]))

    // a new session (rotation, reset) emits a new header and a kind 2 key
    video.push(Buffer.concat([session(2400, 1080), configPacket(), keyPacket(Buffer.from([9]))]))
    await flush()
    assert.deepEqual(p.events.headers[1], {codec: 'avc1.640028', width: 2400, height: 1080})
    assert.equal(p.events.frames[3]!.kind, 2)
  })

  it('passes the keyframe interval as a codec option only when set', async() => {
    const adb = fakeAdb()
    const p = makeProducer(adb, {keyframeInterval: 2})
    producer = p.producer
    await producer.start(1920)
    assert.ok(String(adb.shells[0]).endsWith(
      'max_fps=60 video_codec_options=i-frame-interval:int=2'))
  })

  // SM-A530F (Android 9) aborts in ACodec::setupVideoEncoder when
  // /proc/self/cmdline is longer than about 250 bytes; 234 measured fine.
  it('keeps the scrcpy-server command line within 240 bytes', async() => {
    const adb = fakeAdb()
    const p = makeProducer(adb, {bitRate: 99999999, maxFps: 120})
    producer = p.producer
    await producer.start(9999)
    const cmdline = String(adb.shells[0]).replace(/^CLASSPATH=\S+ /, '')
    assert.ok(cmdline.length <= 240, `${cmdline.length} bytes: ${cmdline}`)
  })

  // a producer whose stream has started, and its video and control sockets
  async function streaming() {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    producer.requestKeyframe() // not started: no-op
    await producer.start(1920)
    const video = sock(adb, 0)
    video.push(streamStart())
    await clock.tickAsync(1000)
    return {...p, adb, clock, video, control: sock(adb, 1)}
  }

  // In small steps: what dumpsys says arrives in real time, between the ticks.
  async function pass(ms: number) {
    for (let left = ms; left > 0; left -= 50) {
      await clock!.tickAsync(Math.min(50, left))
    }
  }

  const servers = (adb: ReturnType<typeof fakeAdb>) =>
    adb.shells.filter(c => !Array.isArray(c)).length

  it('rate-limits keyframe requests to one per second', async() => {
    const {producer: p, clock: c, video, control} = await streaming()
    p.requestKeyframe()
    assert.deepEqual(control.written, [RESET])
    video.push(newSession())
    await c.tickAsync(1500)
    p.requestKeyframe()
    assert.equal(control.written.length, 2)
  })

  it('sends a keyframe request made inside the 1 s window once the window ends', async() => {
    const {producer: p, clock: c, video, control} = await streaming()
    p.requestKeyframe()
    video.push(newSession())
    await c.tickAsync(400)
    // a viewer joining now still needs a key: one request, sent at 1 s
    p.requestKeyframe()
    p.requestKeyframe()
    assert.equal(control.written.length, 1)
    await c.tickAsync(599)
    assert.equal(control.written.length, 1)
    await c.tickAsync(1)
    assert.deepEqual(control.written, [RESET, RESET])
    video.push(newSession())
    await c.tickAsync(5000)
    assert.equal(control.written.length, 2)
  })

  it('drops a delayed keyframe request when the producer stops', async() => {
    const {producer: p, clock: c, video, control} = await streaming()
    p.requestKeyframe()
    video.push(newSession())
    await c.tickAsync(0)
    p.requestKeyframe()
    const stopped = p.stop()
    await c.tickAsync(0)
    await stopped
    await c.tickAsync(5000)
    assert.equal(control.written.length, 1)
  })

  // The browser asks as soon as its decoder is ready, often between the header and
  // the first key. A reset that early can hang the encoder of Android 6 to 7.1.
  it('sends no reset while the first key of the stream is on its way', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    producer.requestKeyframe()
    sock(adb, 0).push(configOnly())
    await clock.tickAsync(0)
    assert.equal(p.events.headers.length, 1)
    producer.requestKeyframe()
    sock(adb, 0).push(keyPacket(Buffer.from([0, 0, 0, 1, 0x65, 1])))
    await clock.tickAsync(5000)
    assert.deepEqual(p.events.frames.map(f => f.kind), [2])
    assert.deepEqual(sock(adb, 1).written, [])
    producer.requestKeyframe()
    assert.deepEqual(sock(adb, 1).written, [RESET])
  })

  it('delays a request that arrives just after the first key of the stream', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    producer = makeProducer(adb).producer
    await producer.start(1920)
    sock(adb, 0).push(streamStart())
    await clock.tickAsync(100)
    producer.requestKeyframe()
    await clock.tickAsync(899)
    assert.deepEqual(sock(adb, 1).written, [])
    await clock.tickAsync(1)
    assert.deepEqual(sock(adb, 1).written, [RESET])
  })

  // scrcpy starts a new session by itself when the screen rotates
  it('sends no reset while the first key after a rotation is on its way', async() => {
    const {producer: p, adb, video, control, events} = await streaming()
    video.push(Buffer.concat([session(2400, 1080), configPacket()]))
    await clock!.tickAsync(0)
    p.requestKeyframe()
    assert.deepEqual(control.written, [])
    video.push(keyPacket(Buffer.from([0, 0, 0, 1, 0x65, 4])))
    await pass(10000)
    assert.deepEqual(control.written, [])
    assert.equal(events.stops, 0)
    // and it does not wait forever for that key
    video.push(Buffer.concat([session(1080, 2400), configPacket()]))
    await pass(4500)
    assert.equal(events.stops, 1)
    assert.equal(servers(adb), 2)
  })

  it('waits for the key while the screen is off, and a while after it turns on', async() => {
    const {producer: p, adb, video, events} = await streaming()
    adb.wakefulness = 'Asleep'
    p.requestKeyframe()
    await pass(60000)
    assert.equal(events.stops, 0)
    adb.wakefulness = 'Awake'
    await pass(3000)
    assert.equal(events.stops, 0)
    video.push(newSession())
    await pass(10000)
    assert.equal(events.stops, 0)
    assert.equal(events.unavailable.length, 0)
  })

  it('waits longer while packets still arrive, but not forever', async() => {
    const {producer: p, video, events} = await streaming()
    const deltas = async(seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        video.push(deltaPacket(Buffer.from([0, 0, 0, 1, 0x41])))
        await pass(1000)
      }
    }
    p.requestKeyframe()
    await deltas(10)
    assert.equal(events.stops, 0)
    video.push(newSession())
    await pass(5000)
    assert.equal(events.stops, 0)
    p.requestKeyframe()
    await deltas(16)
    assert.equal(events.stops, 1)
  })

  it('gives up on H.264 after three resets in a row without an answer', async() => {
    const {producer: p, adb, events} = await streaming()
    const hang = async(servers: number) => {
      p.requestKeyframe()
      await pass(4500)
      if (adb.sockets[servers * 2]) {
        sock(adb, servers * 2).push(streamStart())
        await pass(1000)
      }
    }
    await hang(1)
    await hang(2)
    // an answered reset starts the count again
    p.requestKeyframe()
    sock(adb, 4).push(newSession())
    await pass(1000)
    await hang(3)
    await hang(4)
    assert.equal(p.available, true)
    assert.equal(events.unavailable.length, 0)
    await hang(5)
    assert.equal(p.available, false)
    assert.equal(events.unavailable.length, 1)
  })

  it('sends no second reset while the key of the last one is on its way', async() => {
    const {producer: p, clock: c, video, control} = await streaming()
    p.requestKeyframe()
    // a key of the old session does not answer the reset
    video.push(keyPacket(Buffer.from([0, 0, 0, 1, 0x65, 3])))
    await c.tickAsync(1500)
    p.requestKeyframe()
    video.push(session(1080, 2400))
    await c.tickAsync(500)
    p.requestKeyframe()
    assert.equal(control.written.length, 1)
  })

  it('restarts scrcpy when a reset brings no new session', async() => {
    const {producer: p, adb, video, events} = await streaming()
    p.requestKeyframe()
    video.push(deltaPacket(Buffer.from([0, 0, 0, 1, 0x41])))
    await pass(2950)
    assert.equal(events.stops, 0)
    await pass(100)
    assert.equal(events.stops, 1)
    await pass(1000)
    assert.equal(servers(adb), 2)
    sock(adb, 2).push(streamStart())
    await pass(10000)
    assert.equal(events.frames.at(-1)!.kind, 2)
    assert.equal(events.unavailable.length, 0)
    assert.equal(events.stops, 1)
  })

  it('leaves scrcpy alone when a reset is answered, or the producer stops first', async() => {
    const {producer: p, clock: c, adb, video, events} = await streaming()
    p.requestKeyframe()
    await c.tickAsync(2000)
    video.push(newSession())
    await c.tickAsync(10000)
    assert.equal(events.stops, 0)
    p.requestKeyframe()
    const stopped = p.stop()
    await c.tickAsync(0)
    await stopped
    await c.tickAsync(10000)
    assert.equal(servers(adb), 1)
    assert.equal(events.unavailable.length, 0)
  })

  it('no jar → unavailable without touching adb', async() => {
    const adb = new Proxy({}, {
      get() {
        throw new Error('adb touched')
      }
    })
    for (const overrides of [
      {jar: {path: null, available: false}}
      , {sdk: 20}
    ]) {
      const p = makeProducer(adb as ReturnType<typeof fakeAdb>, overrides)
      assert.equal(p.producer.available, false)
      await p.producer.start(1920)
      assert.equal(p.events.unavailable.length, 1)
      p.producer.requestKeyframe()
      await p.producer.stop()
    }
  })

  it('three failures → unavailable, two failures then success → available', async() => {
    clock = sinon.useFakeTimers()

    // three failures: no frame in 6 s, socket end, parser error
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    await clock.tickAsync(6000)
    assert.equal(p.events.unavailable.length, 0)
    await clock.tickAsync(1000)
    assert.equal(adb.shells.filter(c => !Array.isArray(c)).length, 2)
    sock(adb, 2).push(null)
    await clock.tickAsync(0)
    assert.equal(p.events.unavailable.length, 0)
    await clock.tickAsync(5000)
    assert.equal(adb.shells.filter(c => !Array.isArray(c)).length, 3)
    sock(adb, 4).push(Buffer.from([0, 0, 0, 0, 1])) // codec id 1 → error
    await clock.tickAsync(0)
    assert.equal(p.events.unavailable.length, 1)
    assert.equal(producer.available, false)
    await clock.tickAsync(60000)
    assert.equal(adb.shells.filter(c => !Array.isArray(c)).length, 3)
    await producer.start(1920)
    assert.equal(p.events.unavailable.length, 2)

    // two failures (one while connecting), then success
    const adb2 = fakeAdb()
    adb2.script.push(() => Promise.reject(new Error('device not found')))
    const p2 = makeProducer(adb2)
    producer = p2.producer
    await producer.start(1920)
    await clock.tickAsync(1000)
    sock(adb2, 0).push(null)
    await clock.tickAsync(5000)
    sock(adb2, 2).push(streamStart())
    await clock.tickAsync(0)
    assert.equal(p2.events.headers.length, 1)
    assert.equal(p2.events.unavailable.length, 0)
    assert.equal(producer.available, true)

    // the first frame reset the count: the next failure retries after 1 s
    sock(adb2, 2).push(null)
    await clock.tickAsync(1000)
    assert.equal(p2.events.unavailable.length, 0)
    assert.equal(adb2.shells.filter(c => !Array.isArray(c)).length, 4)
  })

  it('a header without frames does not reset the failure count', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    for (const [i, retry] of [[0, 1000], [2, 5000]] as const) {
      sock(adb, i).push(configOnly())
      await clock.tickAsync(6000)
      await clock.tickAsync(retry)
    }
    sock(adb, 4).push(configOnly())
    await clock.tickAsync(6000)
    assert.equal(p.events.headers.length, 3)
    assert.equal(p.events.frames.length, 0)
    assert.equal(p.events.unavailable.length, 1)
    assert.equal(producer.available, false)
  })

  describe('recovery deadline after a mid-stream failure', () => {
    const servers = (adb: ReturnType<typeof fakeAdb>) =>
      adb.shells.filter(c => !Array.isArray(c)).length

    async function streaming() {
      clock = sinon.useFakeTimers()
      const adb = fakeAdb()
      const p = makeProducer(adb)
      producer = p.producer
      await producer.start(1920)
      await clock.tickAsync(0)
      sock(adb, 0).push(streamStart())
      await clock.tickAsync(0)
      assert.equal(p.events.frames.length, 1)
      return {adb, p}
    }

    it('gives up 6 s after the failure when no restart delivers a frame', async() => {
      const {adb, p} = await streaming()
      sock(adb, 0).push(null)
      await clock!.tickAsync(1000)
      assert.equal(servers(adb), 2, 'retried in place')
      await clock!.tickAsync(4999)
      assert.equal(p.events.unavailable.length, 0)
      await clock!.tickAsync(1)
      assert.equal(p.events.unavailable.length, 1)
      // nothing is left running or scheduled
      await clock!.tickAsync(60000)
      assert.equal(servers(adb), 2)
      assert.equal(p.events.unavailable.length, 1)
    })

    it('a frame within 6 s keeps H.264, and a later failure gets a fresh deadline', async() => {
      const {adb, p} = await streaming()
      sock(adb, 0).push(null)
      await clock!.tickAsync(1000)
      sock(adb, 2).push(streamStart())
      await clock!.tickAsync(0)
      assert.equal(p.events.frames.length, 2)
      await clock!.tickAsync(30000)
      assert.equal(p.events.unavailable.length, 0)

      sock(adb, 2).push(null)
      await clock!.tickAsync(5999)
      assert.equal(p.events.unavailable.length, 0)
      await clock!.tickAsync(1)
      assert.equal(p.events.unavailable.length, 1)
    })

    it('stop during recovery emits no unavailable', async() => {
      const {adb, p} = await streaming()
      sock(adb, 0).push(null)
      await clock!.tickAsync(1500)
      const stopped = producer!.stop()
      await clock!.tickAsync(10)
      await stopped
      await clock!.tickAsync(60000)
      assert.equal(p.events.unavailable.length, 0)
      assert.equal(servers(adb), 2)
    })

    // restart waits for the kill, which needs the fake clock to run
    async function restarted(maxSize: number) {
      const done = producer!.restart(maxSize)
      await clock!.tickAsync(0)
      await done
    }

    it('a restart of a streaming producer keeps the 6 s bound', async() => {
      const {adb, p} = await streaming()
      await restarted(1280)
      assert.equal(servers(adb), 2)
      const scid = scidOf(adb.shells.filter(c => !Array.isArray(c)).at(-1)!)
      const stops = p.events.stops
      // the restarted server never sends a header
      await clock!.tickAsync(5999)
      assert.equal(p.events.unavailable.length, 0)
      await clock!.tickAsync(1)
      assert.equal(p.events.unavailable.length, 1)
      // the give-up stops and kills the in-flight server, without a strike
      assert.equal(p.events.stops, stops + 1)
      assert.deepEqual(adb.shells.at(-1), killCommand(scid))
      assert.equal(producer!.available, true)
      await clock!.tickAsync(60000)
      assert.equal(servers(adb), 2)
      await producer!.start(1920)
      assert.equal(servers(adb), 3)
    })

    it('a restart during recovery does not extend the deadline', async() => {
      const {adb, p} = await streaming()
      sock(adb, 0).push(null)
      await clock!.tickAsync(2000)
      assert.equal(servers(adb), 2, 'retried in place')
      await restarted(1280)
      await clock!.tickAsync(3999)
      assert.equal(p.events.unavailable.length, 0)
      await clock!.tickAsync(1)
      assert.equal(p.events.unavailable.length, 1)
    })

    it('a second restart while the first is stopping keeps the 6 s bound', async() => {
      const {p} = await streaming()
      const first = producer!.restart(1280)
      const second = producer!.restart(1024)
      await clock!.tickAsync(0)
      await Promise.all([first, second])
      // neither restarted server sends a header
      await clock!.tickAsync(5999)
      assert.equal(p.events.unavailable.length, 0)
      await clock!.tickAsync(1)
      assert.equal(p.events.unavailable.length, 1)
    })

    it('a stop between restarts drops the pending bound', async() => {
      const {p} = await streaming()
      const restarting = producer!.restart(1280)
      const stopping = producer!.stop()
      await clock!.tickAsync(0)
      await Promise.all([restarting, stopping])
      // a cold start after the stop follows the cold-start rules
      await producer!.restart(1024)
      await clock!.tickAsync(6000)
      assert.equal(p.events.unavailable.length, 0)
    })

    it('a restart before any frame keeps the cold-start rules', async() => {
      clock = sinon.useFakeTimers()
      const adb = fakeAdb()
      const p = makeProducer(adb)
      producer = p.producer
      await producer.start(1920)
      await restarted(1280)
      await clock.tickAsync(6000)
      assert.equal(p.events.unavailable.length, 0)
    })
  })

  it('stop waits for the kill of a server that just failed', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    sock(adb, 0).push(streamStart())
    await clock.tickAsync(0)
    adb.hangPkill = true
    sock(adb, 0).push(null)
    await clock.tickAsync(0)
    assert.equal(p.events.stops, 1)
    let stopped = false
    const stopping = producer.stop().then(() => {
      stopped = true
    })
    await clock.tickAsync(4999)
    assert.equal(stopped, false)
    await clock.tickAsync(1)
    await stopping
    assert.equal(stopped, true)
    adb.hangPkill = false
  })

  it('stop waits for the late kill of a server that started after a stop', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    adb.holdServerShell = true
    const p = makeProducer(adb)
    producer = p.producer
    const started = producer.start(1920)
    await clock.tickAsync(0)
    const firstStop = producer.stop()
    await clock.tickAsync(0)
    await firstStop
    adb.hangPkill = true
    adb.heldShells[0]!()
    await clock.tickAsync(0)
    let stopped = false
    const stopping = producer.stop().then(() => {
      stopped = true
    })
    await clock.tickAsync(4999)
    assert.equal(stopped, false)
    await clock.tickAsync(1)
    await Promise.all([stopping, started])
    assert.equal(stopped, true)
    adb.hangPkill = false
  })

  it('retries openLocal while the server socket is not listening yet', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const closed = () => Promise.reject(new Error('closed'))
    adb.script.push(closed, closed)
    const p = makeProducer(adb)
    producer = p.producer
    const started = producer.start(1920)
    await clock.tickAsync(300)
    await started
    assert.equal(adb.opened.length, 4)
    assert.equal(adb.sockets.length, 2)
  })

  it('keeps retrying openLocal on a slow device until the start budget runs out', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const closed = () => Promise.reject(new Error('closed'))
    // a cold app_process (API 21-23, a fresh jar) can take seconds to listen
    // 100 + 200 + 400 + 5 × 500 ms: 3.2 s, past the old 1.5 s budget
    adb.script.push(...Array.from({length: 8}, () => closed))
    const p = makeProducer(adb)
    producer = p.producer
    const started = producer.start(1920)
    await clock.tickAsync(4000)
    await started
    assert.equal(adb.sockets.length, 2)
    assert.equal(p.events.stops, 0, 'the slow start counted no failure')
  })

  it('stops retrying openLocal when the start budget runs out', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const closed = () => Promise.reject(new Error('closed'))
    adb.script.push(...Array.from({length: 1000}, () => closed))
    const p = makeProducer(adb)
    producer = p.producer
    const started = producer.start(1920)
    await clock.tickAsync(5999)
    assert.equal(p.events.stops, 0, 'still retrying within the 6 s budget')
    // the watchdog fails the attempt; the loop ends after its current wait
    await clock.tickAsync(501)
    await started
    assert.equal(p.events.stops, 1)
    const opened = adb.opened.length
    // nothing opens again before the 1 s backoff retry
    await clock.tickAsync(400)
    assert.equal(adb.opened.length, opened)
  })

  it('stop kills by scid', async() => {
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    const scid = scidOf(adb.shells[0]!)
    await producer.stop()
    assert.deepEqual(adb.shells[1], killCommand(scid))
    assert.ok(adb.sockets.every(s => s.ended))
    assert.ok(adb.shellStreams[0]!.writableEnded)
    assert.equal(p.events.stops, 1)
    assert.equal(p.events.unavailable.length, 0)
  })

  it('kills with pkill, or by a /proc scan where pkill is missing (SDK 21-22)', () => {
    const [sh, c, script] = killCommand('0abc1234')
    assert.equal(sh, 'sh')
    assert.equal(c, '-c')
    // the bracket keeps the pattern from matching the script's own command line
    assert.equal(script,
      "pkill -f 'scid=[0]abc1234'; [ $? != 127 ] || " +
      'for p in /proc/[0-9]*; do ' +
      'case "$(cat $p/cmdline 2>/dev/null)" in *scid=[0]abc1234*) kill ${p#/proc/};; esac; ' +
      'done')
  })

  it('stop during pending shell kills late server', async() => {
    const adb = fakeAdb()
    adb.holdServerShell = true
    const p = makeProducer(adb)
    producer = p.producer
    const started = producer.start(1920)
    await flush()
    const scid = scidOf(adb.shells[0]!)
    await producer.stop()
    const killsBefore = adb.shells.filter(Array.isArray).length
    adb.heldShells[0]!()
    await started
    await flush()
    const kills = adb.shells.filter(Array.isArray)
    assert.equal(kills.length, killsBefore + 1)
    assert.deepEqual(kills.at(-1), killCommand(scid))
    assert.ok(adb.shellStreams[0]!.destroyed)
    assert.equal(adb.opened.length, 0)
  })

  it('late socket error after stop does not throw', async() => {
    const adb = fakeAdb()
    let resolveSocket: (s: Duplex) => void = () => {}
    adb.script.push(() => new Promise<Duplex>(resolve => {
      resolveSocket = resolve
    }))
    const p = makeProducer(adb)
    producer = p.producer
    const started = producer.start(1920)
    await flush()
    await producer.stop()
    const late = new FakeSocket()
    resolveSocket(late)
    await started
    await flush()
    assert.ok(late.destroyed)
    assert.doesNotThrow(() => late.emit('error', new Error('ECONNRESET')))
    assert.equal(p.events.unavailable.length, 0)
  })

  it('stop resolves when pkill hangs', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    adb.hangPkill = true
    let stopped = false
    const stopping = producer.stop().then(() => {
      stopped = true
    })
    await clock.tickAsync(4999)
    assert.equal(stopped, false)
    await clock.tickAsync(1)
    await stopping
    assert.equal(stopped, true)
    assert.equal(p.events.stops, 1)
    // a start right after works again
    adb.hangPkill = false
    await producer.start(1920)
    assert.equal(adb.shells.filter(c => !Array.isArray(c)).length, 2)
  })

  it('a start waiting for a stop does not launch when another stop follows', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    adb.hangPkill = true
    const firstStop = producer.stop()
    const started = producer.start(1920)
    const secondStop = producer.stop()
    await clock.tickAsync(5000)
    await Promise.all([firstStop, started, secondStop])
    adb.hangPkill = false
    await clock.tickAsync(10000)
    assert.equal(adb.shells.filter(c => !Array.isArray(c)).length, 1)
  })

  it('a restart does not launch when a stop arrives while it is stopping', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    adb.hangPkill = true
    const restarted = producer.restart(1280)
    const stopped = producer.stop()
    await clock.tickAsync(5000)
    await Promise.all([restarted, stopped])
    adb.hangPkill = false
    await clock.tickAsync(10000)
    assert.equal(adb.shells.filter(c => !Array.isArray(c)).length, 1)
  })

  it('counts an ensure() failure and retries', async() => {
    clock = sinon.useFakeTimers()
    const adb = fakeAdb()
    let calls = 0
    const p = makeProducer(adb, {jar: {
      path: '/data/local/tmp/stf-scrcpy-server.jar'
      , available: true
      , ensure: () => {
        calls++
        return calls === 1 ? Promise.reject(new Error('push failed')) : Promise.resolve()
      }
    }})
    producer = p.producer
    const servers = () => adb.shells.filter(c => !Array.isArray(c)).length
    await producer.start(1920)
    assert.equal(servers(), 0)
    assert.equal(p.events.stops, 1)
    await clock.tickAsync(1000)
    assert.equal(calls, 2)
    assert.equal(servers(), 1)
  })

  it('start after stop works again', async() => {
    const adb = fakeAdb()
    const p = makeProducer(adb)
    producer = p.producer
    await producer.start(1920)
    sock(adb, 0).push(streamStart())
    await flush()
    await producer.stop()
    await producer.restart(1280)

    const starts = adb.shells.filter(c => !Array.isArray(c)).map(String)
    assert.equal(starts.length, 2)
    assert.ok(starts.every(c => c.includes('cleanup=false') && !c.includes('cleanup=true')))
    assert.ok(starts[1]!.includes('max_size=1280'))
    assert.notEqual(scidOf(starts[0]!), scidOf(starts[1]!))
    assert.equal(p.ensured.count, 2)
    sock(adb, 2).push(streamStart())
    await flush()
    assert.equal(p.events.headers.length, 2)
    assert.equal(p.events.unavailable.length, 0)
    assert.equal(producer.available, true)
  })
})

describe('scrcpy resource helpers', () => {
  it('resolves --scrcpy-server, then STF_SCRCPY_SERVER, then a bundled or prebuilt jar', () => {
    let lookups = 0
    const prebuilt = () => {
      lookups++
      return '/prebuilt.jar'
    }
    assert.equal(resolveScrcpyJar('/a.jar', {STF_SCRCPY_SERVER: '/b.jar'}, prebuilt), '/a.jar')
    assert.equal(resolveScrcpyJar('', {STF_SCRCPY_SERVER: '/b.jar'}, prebuilt), '/b.jar')
    assert.equal(lookups, 0, 'prebuilt looked up only when nothing is configured')
    assert.equal(resolveScrcpyJar('', {}, prebuilt), '/prebuilt.jar')
    assert.equal(resolveScrcpyJar('', {}, () => null), null)
  })

  describe('pushJar', () => {
    let clock: sinon.SinonFakeTimers

    beforeEach(() => {
      clock = sinon.useFakeTimers()
    })

    afterEach(() => {
      clock.restore()
    })

    class FakeTransfer extends EventEmitter {
      cancelled = 0
      cancel() {
        this.cancelled++
        // adbkit reports a cancelled transfer as an error
        this.emit('error', new Error('cancelled'))
        return true
      }
    }

    function fakePushAdb(transfer: FakeTransfer, delayMs = 0) {
      return {
        pushed: [] as unknown[][]
        , push(...args: unknown[]) {
          this.pushed.push(args)
          return new Promise<FakeTransfer>(resolve => setTimeout(() => resolve(transfer), delayMs))
        }
      }
    }

    it('resolves when the transfer ends', async() => {
      const transfer = new FakeTransfer()
      const adb = fakePushAdb(transfer)
      const pushed = pushJar(adb, 'emulator-5554', '/a.jar')
      await clock.tickAsync(0)
      transfer.emit('end')
      await pushed
      assert.deepEqual(adb.pushed, [
        ['emulator-5554', '/a.jar', '/data/local/tmp/stf-scrcpy-server.jar', 0o644]
      ])
      assert.equal(transfer.cancelled, 0)
    })

    it('times out and cancels a transfer that never ends', async() => {
      const transfer = new FakeTransfer()
      const pushed = pushJar(fakePushAdb(transfer), 'emulator-5554', '/a.jar')
      const outcome = pushed.then(() => 'resolved', (err: Error) => err.message)
      await clock.tickAsync(9999)
      assert.equal(transfer.cancelled, 0)
      await clock.tickAsync(1)
      assert.match(await outcome, /timed out/)
      assert.equal(transfer.cancelled, 1)
    })

    it('cancels a transfer that starts after the timeout', async() => {
      const transfer = new FakeTransfer()
      const pushed = pushJar(fakePushAdb(transfer, 15000), 'emulator-5554', '/a.jar')
      const outcome = pushed.then(() => 'resolved', (err: Error) => err.message)
      await clock.tickAsync(10000)
      assert.match(await outcome, /timed out/)
      await clock.tickAsync(5000)
      assert.equal(transfer.cancelled, 1)
    })
  })

  describe('with --screen-codec jpeg', () => {
    afterEach(() => {
      sinon.restore()
    })

    const untouchedAdb = new Proxy({}, {
      get() {
        throw new Error('adb touched')
      }
    })

    async function resolveWith(screenCodec: string) {
      const read = sinon.spy(fs, 'createReadStream')
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-scrcpy-'))
      const jar = path.join(dir, 'jar')
      fs.writeFileSync(jar, 'not the real jar')
      try {
        const resource = await scrcpyResource.invoke(
          {serial: 'emulator-5554', scrcpyServer: jar, screenCodec}, untouchedAdb, {level: 30})
        return {resource, hashed: read.called}
      }
      finally {
        fs.rmSync(dir, {recursive: true})
      }
    }

    it('neither hashes nor pushes the jar', async() => {
      const {resource, hashed} = await resolveWith('jpeg')
      assert.deepEqual(resource, {path: null, available: false})
      assert.equal(hashed, false)
    })

    it('auto still checks the jar', async() => {
      const {resource, hashed} = await resolveWith('auto')
      assert.equal(resource.available, false, 'wrong hash')
      assert.equal(hashed, true)
    })
  })

  it('hashes the jar with sha256', async() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-scrcpy-'))
    const file = path.join(dir, 'jar')
    fs.writeFileSync(file, 'abc')
    try {
      assert.equal(
        await sha256File(file)
      , 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
      )
    }
    finally {
      fs.rmSync(dir, {recursive: true})
    }
  })
})
