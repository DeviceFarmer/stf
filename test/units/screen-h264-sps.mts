import assert from 'node:assert/strict'

import {addNoReorderVui, withNoReorderVui} from '../../lib/units/device/plugins/screen/h264/sps.js'

// Minimal Exp-Golomb writer/reader for building and checking SPS fixtures.
interface Bits {
  put: (v: number, n?: number) => void
  ue: (v: number) => void
  se: (v: number) => void
  done: () => Buffer
}

function bits(): Bits {
  const out: number[] = []
  const put = (v: number, n = 1) => {
    for (let i = n - 1; i >= 0; i--) {
      out.push(Math.floor(v / 2 ** i) % 2)
    }
  }
  const ue = (v: number) => {
    const len = Math.floor(Math.log2(v + 1))
    put(0, len)
    put(v + 1, len + 1)
  }
  const se = (v: number) => ue(v > 0 ? 2 * v - 1 : -2 * v)
  const done = () => {
    out.push(1)
    while (out.length % 8) {
      out.push(0)
    }
    const bytes: number[] = []
    for (let i = 0; i < out.length; i += 8) {
      bytes.push(parseInt(out.slice(i, i + 8).join(''), 2))
    }
    return Buffer.from(bytes)
  }
  return {put, ue, se, done}
}

function escape(rbsp: Buffer): Buffer {
  const out: number[] = []
  let zeros = 0
  for (const b of rbsp) {
    if (zeros >= 2 && b <= 3) {
      out.push(3)
      zeros = 0
    }
    out.push(b)
    zeros = b === 0 ? zeros + 1 : 0
  }
  return Buffer.from(out)
}

function unescape(nal: Uint8Array): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) {
      continue
    }
    out.push(nal[i]!)
  }
  return Uint8Array.from(out)
}

interface SpsOptions {
  profile?: number
  pocType?: number
  maxRef?: number
  vui?: boolean
  crop?: boolean
  scaling?: boolean
  width?: number
  level?: number
  constraint?: number
  spsId?: number
}

// SPS NAL (header byte 0x67 included)
function sps(o: SpsOptions = {}): Buffer {
  const b = bits()
  const profile = o.profile ?? 66
  b.put(profile, 8)
  b.put(o.constraint ?? 0x80, 8)
  b.put(o.level ?? 31, 8)
  b.ue(o.spsId ?? 0)
  if (profile === 100) {
    b.ue(1) // chroma_format_idc
    b.ue(0)
    b.ue(0)
    b.put(0)
    b.put(o.scaling ? 1 : 0)
    if (o.scaling) {
      for (let i = 0; i < 8; i++) {
        b.put(i === 0 ? 1 : 0)
        if (i === 0) {
          for (let j = 0; j < 16; j++) {
            b.se(j === 0 ? 8 : 1)
          }
        }
      }
    }
  }
  b.ue(0) // log2_max_frame_num_minus4
  const poc = o.pocType ?? 2
  b.ue(poc)
  if (poc === 0) {
    b.ue(2)
  }
  else if (poc === 1) {
    b.put(0)
    b.se(-1)
    b.se(2)
    b.ue(2)
    b.se(1)
    b.se(-3)
  }
  b.ue(o.maxRef ?? 1)
  b.put(0)
  b.ue((o.width ?? 544) / 16 - 1)
  b.ue(1120 / 16 - 1)
  b.put(1) // frame_mbs_only_flag
  b.put(1) // direct_8x8_inference_flag
  b.put(o.crop ? 1 : 0)
  if (o.crop) {
    b.ue(0)
    b.ue(1)
    b.ue(0)
    b.ue(1)
  }
  b.put(o.vui ? 1 : 0)
  if (o.vui) {
    b.put(0, 8)
    b.put(0)
  }
  return Buffer.concat([Buffer.from([0x67]), escape(b.done())])
}

class Reader {
  pos = 0
  readonly data: Uint8Array
  constructor(data: Uint8Array) {
    this.data = data
  }
  bit() {
    const v = (this.data[this.pos >> 3]! >> (7 - (this.pos & 7))) & 1
    this.pos++
    return v
  }
  bits(n: number) {
    let v = 0
    for (let i = 0; i < n; i++) {
      v = v * 2 + this.bit()
    }
    return v
  }
  ue() {
    let z = 0
    while (!this.bit()) {
      z++
    }
    return 2 ** z - 1 + this.bits(z)
  }
  se() {
    const c = this.ue()
    return c % 2 ? (c + 1) / 2 : -c / 2
  }
}

// Reads the fields after the VUI flag of a Baseline/poc 2 SPS made by sps().
function readVui(nal: Uint8Array, skip: (r: Reader) => void) {
  const r = new Reader(unescape(nal.subarray(1)))
  skip(r)
  const present = r.bit()
  const flags = r.bits(8)
  const restriction = r.bit()
  const result = {
    present
  , flags
  , restriction
  , mvOverBoundaries: r.bit()
  , maxBytesPerPicDenom: r.ue()
  , maxBitsPerMbDenom: r.ue()
  , log2MvH: r.ue()
  , log2MvV: r.ue()
  , reorder: r.ue()
  , decBuffering: r.ue()
  , stop: r.bit()
  }
  while (r.pos % 8) {
    assert.equal(r.bit(), 0, 'trailing bits are zero')
  }
  assert.equal(r.pos, r.data.length * 8, 'nothing after the trailing bits')
  return result
}

function skipBaseline(r: Reader) {
  r.bits(24)
  r.ue()
  r.ue()
  const poc = r.ue()
  if (poc === 0) {
    r.ue()
  }
  r.ue()
  r.bit()
  r.ue()
  r.ue()
  r.bit()
  r.bit()
  if (r.bit()) {
    r.ue()
    r.ue()
    r.ue()
    r.ue()
  }
}

describe('H.264 SPS no-reordering VUI', () => {
  it('adds a VUI with bitstream_restriction to an SPS without one', () => {
    const out = addNoReorderVui(sps({maxRef: 1}))
    assert.ok(out)
    assert.equal(out[0], 0x67)
    const vui = readVui(out, skipBaseline)
    assert.deepEqual(vui, {
      present: 1, flags: 0, restriction: 1, mvOverBoundaries: 1
    , maxBytesPerPicDenom: 2, maxBitsPerMbDenom: 1, log2MvH: 16, log2MvV: 16
    , reorder: 0, decBuffering: 1, stop: 1
    })
  })

  it('keeps every field before the VUI flag', () => {
    const original = sps({pocType: 0, crop: true, maxRef: 3})
    const out = addNoReorderVui(original)!
    const a = new Reader(unescape(original.subarray(1)))
    skipBaseline(a)
    const b = new Reader(unescape(out.subarray(1)))
    skipBaseline(b)
    assert.equal(a.pos, b.pos)
    assert.deepEqual(
      Buffer.from(unescape(out.subarray(1))).subarray(0, a.pos >> 3)
    , Buffer.from(unescape(original.subarray(1))).subarray(0, a.pos >> 3))
    assert.equal(readVui(out, skipBaseline).decBuffering, 3)
  })

  it('parses pic_order_cnt_type 1 and High profile scaling lists', () => {
    assert.ok(addNoReorderVui(sps({pocType: 1})))
    assert.ok(addNoReorderVui(sps({profile: 100, scaling: true})))
  })

  it('leaves an SPS that already has a VUI alone', () => {
    assert.equal(addNoReorderVui(sps({vui: true})), null)
  })

  it('leaves a truncated or non-SPS NAL alone', () => {
    assert.equal(addNoReorderVui(sps().subarray(0, 5)), null)
    assert.equal(addNoReorderVui(Buffer.from([0x68, 0xce, 0x3c, 0x80])), null)
  })

  it('applies emulation prevention to the new SPS', () => {
    // zero constraint flags and level, then ue(63) = 0000001..., make 00 00 02
    const out = addNoReorderVui(sps({constraint: 0, level: 0, spsId: 63}))!
    for (let i = 2; i < out.length; i++) {
      const startCodeLike = out[i - 2] === 0 && out[i - 1] === 0 && out[i]! <= 2
      assert.ok(!startCodeLike, `unescaped 00 00 0${out[i]} at ${i}`)
    }
    assert.ok(out.includes(3), 'an escape byte was needed')
    assert.equal(unescape(out.subarray(1))[3], 2, 'the escaped byte survives')
  })

  it('rewrites only the SPS of an Annex B config packet', () => {
    const pps = Buffer.from([0x68, 0xce, 0x3c, 0x80])
    const config = Buffer.concat([
      Buffer.from([0, 0, 0, 1]), sps(), Buffer.from([0, 0, 0, 1]), pps
    ])
    const out = withNoReorderVui(config)
    const nal = addNoReorderVui(sps())!
    assert.deepEqual(out, Buffer.concat([
      Buffer.from([0, 0, 0, 1]), Buffer.from(nal), Buffer.from([0, 0, 0, 1]), pps
    ]))
  })

  it('returns the same buffer when nothing changes', () => {
    const config = Buffer.concat([Buffer.from([0, 0, 0, 1]), sps({vui: true})])
    assert.equal(withNoReorderVui(config), config)
    const noSps = Buffer.from([0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80])
    assert.equal(withNoReorderVui(noSps), noSps)
  })
})
