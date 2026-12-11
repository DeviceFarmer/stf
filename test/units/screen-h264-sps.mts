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
  // plain: every VUI field absent; full: every optional VUI field present,
  // HRD included; restricted: plain plus a bitstream_restriction
  vui?: 'plain' | 'full' | 'restricted'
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
  if (o.vui === 'full') {
    b.put(1) // aspect_ratio_info_present_flag
    b.put(255, 8) // Extended_SAR
    b.put(4, 16)
    b.put(3, 16)
    b.put(1) // overscan_info_present_flag
    b.put(0)
    b.put(1) // video_signal_type_present_flag
    b.put(5, 3)
    b.put(0)
    b.put(1) // colour_description_present_flag
    b.put(1, 8)
    b.put(1, 8)
    b.put(1, 8)
    b.put(1) // chroma_loc_info_present_flag
    b.ue(1)
    b.ue(2)
    b.put(1) // timing_info_present_flag
    b.put(1000, 32)
    b.put(120000, 32)
    b.put(0)
    for (let hrd = 0; hrd < 2; hrd++) {
      b.put(1) // nal_hrd / vcl_hrd_parameters_present_flag
      b.ue(1) // cpb_cnt_minus1
      b.put(4, 4)
      b.put(6, 4)
      for (let i = 0; i <= 1; i++) {
        b.ue(1000 + i)
        b.ue(2000 + i)
        b.put(i)
      }
      b.put(23, 5)
      b.put(23, 5)
      b.put(23, 5)
      b.put(24, 5)
    }
    b.put(1) // low_delay_hrd_flag
    b.put(1) // pic_struct_present_flag
    b.put(0) // bitstream_restriction_flag
  }
  else if (o.vui) {
    b.put(0, 8)
    b.put(o.vui === 'restricted' ? 1 : 0)
    if (o.vui === 'restricted') {
      b.put(1)
      b.ue(2)
      b.ue(1)
      b.ue(16)
      b.ue(16)
      b.ue(1) // max_num_reorder_frames
      b.ue(2)
    }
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
    // throw rather than read zeros forever: ue() would never end
    assert.ok(this.pos < this.data.length * 8, 'read past the end of the SPS')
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

// The VUI that sps({vui: 'full'}) writes, up to bitstream_restriction_flag.
function skipFullVui(r: Reader) {
  r.bit() // vui_parameters_present_flag
  r.bit()
  r.bits(8 + 32)
  r.bits(2)
  r.bits(1 + 3 + 1 + 1 + 24)
  r.bit()
  r.ue()
  r.ue()
  r.bits(1 + 32 + 32 + 1)
  for (let hrd = 0; hrd < 2; hrd++) {
    r.bit()
    const count = r.ue() + 1
    r.bits(8)
    for (let i = 0; i < count; i++) {
      r.ue()
      r.ue()
      r.bit()
    }
    r.bits(20)
  }
  r.bits(2)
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

  it('adds bitstream_restriction to a VUI that has none', () => {
    const out = addNoReorderVui(sps({vui: 'plain', maxRef: 2}))
    assert.ok(out)
    assert.deepEqual(readVui(out, skipBaseline), {
      present: 1, flags: 0, restriction: 1, mvOverBoundaries: 1
    , maxBytesPerPicDenom: 2, maxBitsPerMbDenom: 1, log2MvH: 16, log2MvV: 16
    , reorder: 0, decBuffering: 2, stop: 1
    })
  })

  it('keeps every VUI field, HRD included, before the new bitstream_restriction', () => {
    const original = sps({vui: 'full', pocType: 0})
    const out = addNoReorderVui(original)
    assert.ok(out)
    const a = new Reader(unescape(original.subarray(1)))
    skipBaseline(a)
    skipFullVui(a)
    const b = new Reader(unescape(out.subarray(1)))
    skipBaseline(b)
    skipFullVui(b)
    assert.equal(a.pos, b.pos)
    const before = new Reader(unescape(original.subarray(1)))
    const after = new Reader(unescape(out.subarray(1)))
    for (let i = 0; i < a.pos; i++) {
      assert.equal(after.bit(), before.bit(), `bit ${i}`)
    }
    assert.equal(b.bit(), 1, 'bitstream_restriction_flag')
    b.bit()
    b.ue()
    b.ue()
    b.ue()
    b.ue()
    assert.equal(b.ue(), 0, 'max_num_reorder_frames')
    assert.equal(b.ue(), 1, 'max_dec_frame_buffering')
    assert.equal(b.bit(), 1, 'stop bit')
  })

  it('leaves an SPS whose VUI already has a bitstream_restriction alone', () => {
    assert.equal(addNoReorderVui(sps({vui: 'restricted'})), null)
    // Galaxy A55 (c2.exynos.h264.encoder): High, VUI with max_num_reorder_frames 0
    const a55 = Buffer.from('67640034acb4040046d35010101078b155', 'hex')
    assert.equal(addNoReorderVui(a55), null)
  })

  it('leaves an SPS whose VUI is cut short alone', () => {
    const full = sps({vui: 'full'})
    assert.equal(addNoReorderVui(full.subarray(0, full.length - 6)), null)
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
    const config = Buffer.concat([Buffer.from([0, 0, 0, 1]), sps({vui: 'restricted'})])
    assert.equal(withNoReorderVui(config), config)
    const noSps = Buffer.from([0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80])
    assert.equal(withNoReorderVui(noSps), noSps)
  })
})
