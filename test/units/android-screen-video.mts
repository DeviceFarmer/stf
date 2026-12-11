import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import {setImmediate as tick} from 'node:timers/promises'
import sinon from 'sinon'
import {captureSize, readScrcpyVideo} from '../../lib/units/device/plugins/screen/video/capture.js'
import {AvcMp4Muxer} from '../../lib/units/device/plugins/screen/video/avc-muxer.js'
import {FragmentedMp4, MAX_VIDEO_MESSAGE_BYTES, type VideoPacket}
  from '../../lib/units/device/plugins/screen/video/mp4.js'
import {AndroidVideoStream, MAX_QUEUED_VIDEO_BYTES, type VideoDelivery}
  from '../../lib/units/device/plugins/screen/video/stream.js'

function box(type: string, ...content: Buffer[]) {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(8 + content.reduce((size, data) => size + data.length, 0))
  header.write(type, 4)
  return Buffer.concat([header, ...content])
}

function initSegment() {
  const avc1 = box('avc1', Buffer.alloc(78), box('avcC', Buffer.from([1, 0x42, 0xc0, 0x29])))
  const stsd = box('stsd', Buffer.alloc(8), avc1)
  return Buffer.concat([box('ftyp', Buffer.from('iso5')),
    ['stbl', 'minf', 'mdia', 'trak', 'moov'].reduce((data, type) => box(type, data), stsd)])
}

function fragment(key: boolean) {
  const firstSampleFlags = Buffer.alloc(12)
  firstSampleFlags.writeUInt32BE(4, 0)
  firstSampleFlags.writeUInt32BE(1, 4)
  firstSampleFlags.writeUInt32BE(key ? 0x02000000 : 0x01010000, 8)
  return Buffer.concat([box('moof', box('traf', box('trun', firstSampleFlags))),
    box('mdat', Buffer.from([0x55]))])
}

function fragmentWithDefaultSampleFlags() {
  const tfhd = Buffer.alloc(20)
  tfhd.writeUInt32BE(0x020038, 0)
  tfhd.writeUInt32BE(1, 4)
  tfhd.writeUInt32BE(0x01010000, 16)
  const trun = Buffer.alloc(8)
  trun.writeUInt32BE(1, 4)
  return Buffer.concat([box('moof', box('traf', box('tfhd', tfhd), box('trun', trun))),
    box('mdat', Buffer.from([0x55]))])
}

describe('Android screen video', function() {
  it('uses even, bounded capture dimensions in the actual display orientation', function() {
    const display = {width: 1440, height: 3040, rotation: 0}
    assert.equal(captureSize(display), '606x1280')
    assert.equal(captureSize({...display, rotation: 90}), '1280x606')
    assert.throws(() => captureSize({...display, width: NaN}), /Invalid video capture dimensions/)
  })

  it('starts a new MP4 timeline for each scrcpy 5 video session', async function() {
    const input = new PassThrough()
    const controller = new AbortController()
    const packets = readScrcpyVideo(input, controller.signal)
    const session = (width: number, height: number) => {
      const header = Buffer.alloc(12)
      header.writeUInt32BE(0x80000000)
      header.writeUInt32BE(width, 4)
      header.writeUInt32BE(height, 8)
      return header
    }
    const media = (ptsFlags: bigint, data: Buffer) => {
      const header = Buffer.alloc(12)
      header.writeBigUInt64BE(ptsFlags)
      header.writeUInt32BE(data.length, 8)
      return Buffer.concat([header, data])
    }
    const config = Buffer.from('000000016742c029aa00000168bb', 'hex')
    const key = Buffer.from('00000165ab', 'hex')
    const delta = Buffer.from('00000141cd', 'hex')
    input.end(Buffer.concat([
      Buffer.from('h264'), session(360, 800), media(1n << 62n, config)
    , media((1n << 61n) | 1000n, key), media(18000n, delta)
    , session(800, 360), media(1n << 62n, config)
    , media(20000n, delta), media((1n << 61n) | 30000n, key)
    ]))

    const portrait = new AvcMp4Muxer(360, 800)
    const landscape = new AvcMp4Muxer(800, 360)
    assert.deepEqual((await packets.next()).value, portrait.config(config))
    assert.deepEqual((await packets.next()).value, portrait.frame(1000n, true, key))
    assert.deepEqual((await packets.next()).value, portrait.frame(18000n, false, delta))
    assert.deepEqual((await packets.next()).value, landscape.config(config))
    assert.deepEqual((await packets.next()).value, landscape.frame(30000n, true, key))
    controller.abort()
    assert.equal((await packets.next()).done, true)
  })

  it('rejects scrcpy media packets before the first session header', async function() {
    const input = new PassThrough()
    input.end(Buffer.concat([Buffer.from('h264'), Buffer.alloc(12)]))
    const packets = readScrcpyVideo(input, AbortSignal.timeout(1000))
    await assert.rejects(packets.next(), /Missing scrcpy video session header/)
  })

  it('reassembles fragmented MP4 across reads and identifies sync samples', function() {
    const mp4 = new FragmentedMp4()
    const init = initSegment()
    const key = fragment(true)
    const delta = fragmentWithDefaultSampleFlags()
    const input = Buffer.concat([init, key, delta])
    const packets = []
    for (let i = 0; i < input.length; i += 3) {
      packets.push(...mp4.push(input.subarray(i, i + 3)))
    }
    assert.deepEqual(packets, [
      {type: 'init', codec: 'avc1.42c029', data: init}
    , {type: 'fragment', key: true, data: key}
    , {type: 'fragment', key: false, data: delta}
    ])
  })

  it('rejects oversized boxes and media preceding the initialization segment', function() {
    const header = Buffer.alloc(8)
    header.writeUInt32BE(MAX_VIDEO_MESSAGE_BYTES + 1)
    assert.throws(() => [...new FragmentedMp4().push(header)], /Invalid video box length/)
    assert.throws(() => [...new FragmentedMp4().push(fragment(true))], /Unexpected video box/)
  })

  it('wraps AVC packets immediately and points the MP4 sample at its payload', function() {
    const muxer = new AvcMp4Muxer(576, 1280)
    const init = muxer.config(Buffer.from('000000016742c029aa00000168bb', 'hex'))
    assert.equal(init?.type, 'init')
    assert.equal(muxer.frame(1000n, false, Buffer.from('00000141ab', 'hex')), undefined)
    const key = muxer.frame(2000n, true, Buffer.from('00000165ab', 'hex'))!
    const delta = muxer.frame(20000n, false, Buffer.from('00000141cd', 'hex'))!
    const parser = new FragmentedMp4()
    const stream = Buffer.concat([init!.data, key.data, delta.data])
    assert.deepEqual([...parser.push(stream)], [init, key, delta])
    const moofLength = key.data.readUInt32BE()
    const offset = key.data.readUInt32BE(moofLength - 16)
    assert.equal(offset, moofLength + 8)
    assert.equal(key.data.subarray(offset).toString('hex'), '0000000265ab')
    const timeOffset = delta.data.indexOf('tfdt') + 8
    assert.equal(delta.data.readBigUInt64BE(timeOffset), 16667n)
    const next = muxer.frame(20000n, false, Buffer.from('00000141ef', 'hex'))!
    assert.equal(next.data.readBigUInt64BE(next.data.indexOf('tfdt') + 8), 34667n)
  })

  function fixture(delivery: VideoDelivery) {
    let input = new PassThrough({objectMode: true})
    const display = {id: 0, width: 720, height: 1280, rotation: 0, revision: 'primary'}
    const failures: unknown[] = []
    const captures: AbortSignal[] = []
    const stream = new AndroidVideoStream({
      display: () => display
    , delivery
    , async *capture(_target, signal) {
        const source = input
        captures.push(signal)
        const stop = () => source.destroy()
        signal.addEventListener('abort', stop, {once: true})
        try {
          yield* source as AsyncIterable<VideoPacket>
        }
        finally {
          signal.removeEventListener('abort', stop)
        }
      }
    , onError: error => failures.push(error)
    })
    const viewer = () => {
      const state = {bytes: 0, authorized: true, unavailable: 0, revoked: 0}
      const sent: Array<string | Buffer> = []
      const release = stream.watch({
        authorized: () => state.authorized
      , bufferedBytes: () => state.bytes
      , send: data => sent.push(data)
      , waiting: () => {}
      , unavailable: () => {
          state.unavailable += 1
        }
      , revoke: () => {
          state.revoked += 1
        }
      })
      return {state, sent, release}
    }
    const init = Buffer.from('init')
    const sendInit = () => input.write({type: 'init', codec: 'avc1.42c029', data: init})
    const send = async(key: boolean, value: string) => {
      input.write({type: 'fragment', key, data: Buffer.from(value)})
      await tick()
    }
    const endCapture = () => {
      input.end()
      input = new PassThrough({objectMode: true})
    }
    return {stream, viewer, sendInit, send, endCapture, failures, captures}
  }

  it('shares one capture and resynchronizes only the slow realtime viewer', async function() {
    const f = fixture('realtime')
    try {
      const fast = f.viewer()
      f.sendInit()
      await f.send(true, 'key')
      const slow = f.viewer()
      await f.send(false, 'first delta')
      assert.equal(slow.sent.length, 0)
      await f.send(true, 'second key')
      slow.state.bytes = MAX_QUEUED_VIDEO_BYTES
      await f.send(false, 'dropped delta')
      slow.state.bytes = 0
      await f.send(false, 'dependent delta')
      await f.send(true, 'recovery key')
      assert.deepEqual(slow.sent.map(String), [
        'avc start {"codec":"avc1.42c029","rotation":0,"delivery":"realtime"}', 'init', 'second key'
      , 'avc start {"codec":"avc1.42c029","rotation":0,"delivery":"realtime"}'
      , 'init', 'recovery key'
      ])
      assert.equal(fast.sent.at(-2)?.toString(), 'dependent delta')
      assert.equal(f.captures.length, 1)
      slow.release()
      assert.equal(f.captures[0]?.aborted, false)
      fast.release()
      assert.equal(f.captures[0]?.aborted, true)
      assert.deepEqual(f.failures, [])
    }
    finally {
      f.stream.close()
    }
  })

  it('sends every fragment in all mode or ends video for that viewer before exceeding the cap',
    async function() {
      const f = fixture('all')
      try {
        const fast = f.viewer()
        const slow = f.viewer()
        f.sendInit()
        await f.send(true, 'key')
        await f.send(false, 'one')
        slow.state.bytes = MAX_QUEUED_VIDEO_BYTES
        await f.send(false, 'two')
        slow.state.bytes = 0
        await f.send(true, 'three')
        assert.deepEqual(fast.sent.slice(2).map(String), ['key', 'one', 'two', 'three'])
        assert.deepEqual(slow.sent.slice(2).map(String), ['key', 'one'])
        assert.equal(slow.state.unavailable, 1)
        fast.state.authorized = false
        await f.send(false, 'new owner pixels')
        assert.equal(fast.state.revoked, 1)
        assert.equal(fast.sent.at(-1)?.toString(), 'three')
        assert.equal(f.captures[0]?.aborted, true)
      }
      finally {
        f.stream.close()
      }
    })

  it('starts a new timeline when screenrecord reaches its time limit', async function() {
    const clock = sinon.useFakeTimers({toFake: ['Date']})
    const f = fixture('all')
    try {
      const peer = f.viewer()
      f.sendInit()
      await f.send(true, 'first capture')
      clock.tick(180000)
      f.endCapture()
      await tick()
      f.sendInit()
      await f.send(true, 'second capture')
      assert.equal(f.captures.length, 2)
      assert.equal(peer.sent.filter(data => typeof data === 'string').length, 2)
      assert.equal(peer.sent.at(-1)?.toString(), 'second capture')
      assert.deepEqual(f.failures, [])
    }
    finally {
      f.stream.close()
      clock.restore()
    }
  })

  it('waits for a sync frame when the capture switches sources', async function() {
    const f = fixture('realtime')
    try {
      const peer = f.viewer()
      f.sendInit()
      await f.send(true, 'first key')
      f.sendInit()
      await f.send(false, 'unsynced delta')
      await f.send(true, 'second key')
      assert.equal(peer.sent.filter(data => typeof data === 'string').length, 2)
      const binaryMessages = peer.sent.filter(Buffer.isBuffer).map(String)
      assert.deepEqual(binaryMessages, ['init', 'first key', 'init', 'second key'])
      assert.deepEqual(f.failures, [])
    }
    finally {
      f.stream.close()
    }
  })
})
