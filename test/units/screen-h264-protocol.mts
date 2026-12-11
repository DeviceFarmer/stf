import assert from 'node:assert/strict'
import {
  ScrcpyVideoParser, h264CodecString, RESET_VIDEO
} from '../../lib/units/device/plugins/screen/h264/protocol.js'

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

describe('ScrcpyVideoParser', () => {
  it('parses a stream split byte by byte', () => {
    const codec = Buffer.from([0x68, 0x32, 0x36, 0x34])
    const cfg = Buffer.from([0, 0, 0, 1, 0x67, 0x64, 0, 0x28])
    const key = Buffer.from([1, 2, 3])
    const stream = Buffer.concat([
      codec, session(1080, 2400)
      , header(1n << 62n, cfg.length), cfg
      , header((1n << 61n) | 0n, key.length), key
    ])
    const parser = new ScrcpyVideoParser()
    const codecs: number[] = []
    const sessions: {width: number; height: number}[] = []
    const packets: {config: boolean; key: boolean; pts: bigint; data: Buffer}[] = []
    parser.on('codec', id => codecs.push(id))
    parser.on('session', s => sessions.push(s))
    parser.on('packet', p => packets.push(p))
    parser.on('error', e => assert.fail(e.message))
    for (const byte of stream) {
 parser.push(Buffer.from([byte]))
}
    assert.deepEqual(codecs, [0x68323634])
    assert.deepEqual(sessions, [{width: 1080, height: 2400}])
    assert.equal(packets.length, 2)
    assert.equal(packets[0]!.config, true)
    assert.equal(packets[0]!.key, false)
    assert.deepEqual(packets[0]!.data, cfg)
    assert.equal(packets[1]!.config, false)
    assert.equal(packets[1]!.key, true)
    assert.equal(packets[1]!.pts, 0n)
    assert.deepEqual(packets[1]!.data, key)
  })

  it('masks flag bits off the pts', () => {
    const parser = new ScrcpyVideoParser()
    const packets: {pts: bigint}[] = []
    parser.on('packet', p => packets.push(p))
    parser.push(Buffer.concat([
      Buffer.from([0x68, 0x32, 0x36, 0x34])
      , header((1n << 61n) | 123456n, 1), Buffer.from([9])
    ]))
    assert.equal(packets[0]!.pts, 123456n)
  })

  it('emits error for raw/disabled codec ids', () => {
    for (const id of [0, 1]) {
      const parser = new ScrcpyVideoParser()
      const errors: Error[] = []
      parser.on('error', e => errors.push(e))
      const b = Buffer.alloc(4)
      b.writeUInt32BE(id)
      parser.push(b)
      assert.equal(errors.length, 1)
    }
  })

  it('emits error and stops for a payload over 16 MiB', () => {
    const codec = Buffer.from([0x68, 0x32, 0x36, 0x34])
    const ok = new ScrcpyVideoParser()
    const okErrors: Error[] = []
    ok.on('error', e => okErrors.push(e))
    ok.push(Buffer.concat([codec, header(1n << 61n, 16 * 1024 * 1024)]))
    assert.equal(okErrors.length, 0)

    const parser = new ScrcpyVideoParser()
    const errors: Error[] = []
    const packets: unknown[] = []
    parser.on('error', e => errors.push(e))
    parser.on('packet', p => packets.push(p))
    parser.push(Buffer.concat([codec, header(1n << 61n, 16 * 1024 * 1024 + 1)]))
    assert.equal(errors.length, 1)
    parser.push(Buffer.concat([header(1n << 61n, 1), Buffer.from([9])]))
    assert.equal(errors.length, 1)
    assert.equal(packets.length, 0)
  })
})

describe('h264CodecString', () => {
  it('reads a 4-byte start code SPS', () => {
    const sps = Buffer.from([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xac])
    assert.equal(h264CodecString(sps), 'avc1.640028')
  })
  it('reads a 3-byte start code SPS and uppercases hex', () => {
    assert.equal(
      h264CodecString(Buffer.from([0, 0, 1, 0x67, 0x42, 0xe0, 0x1f])), 'avc1.42E01F'
    )
  })
  it('returns null without SPS', () => {
    assert.equal(h264CodecString(Buffer.from([0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80])), null)
  })
  it('returns null for a truncated SPS', () => {
    assert.equal(h264CodecString(Buffer.from([0, 0, 1, 0x67, 0x42])), null)
  })
})

describe('RESET_VIDEO', () => {
  it('is the scrcpy reset byte', () => {
    assert.deepEqual(RESET_VIDEO, Buffer.from([0x11]))
  })
})
