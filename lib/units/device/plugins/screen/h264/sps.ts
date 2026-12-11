// Some encoders (Samsung Galaxy A8 2018, Exynos, Android 9) write a Baseline
// SPS without VUI. A decoder that follows the spec then has to assume frames
// may be reordered, and Chrome's hardware decoders hold back output until
// their picture buffer fills: a static screen is never shown. A VUI with
// bitstream_restriction and max_num_reorder_frames = 0 lets them output each
// frame as soon as it is decoded. It is added where the SPS has no VUI, and
// appended where the VUI has no bitstream_restriction, the same case.

// profile_idc values whose SPS carries chroma format, bit depth and scaling lists
const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135])

class BitReader {
  private pos = 0
  constructor(private readonly data: Uint8Array) {}

  get position(): number {
    return this.pos
  }

  bit(): number {
    if (this.pos >= this.data.length * 8) {
      throw new Error('SPS ended early')
    }
    const value = (this.data[this.pos >> 3]! >> (7 - (this.pos & 7))) & 1
    this.pos++
    return value
  }

  bits(n: number): number {
    let value = 0
    for (let i = 0; i < n; i++) {
      value = value * 2 + this.bit()
    }
    return value
  }

  ue(): number {
    let zeros = 0
    while (this.bit() === 0) {
      if (++zeros > 31) {
        throw new Error('bad Exp-Golomb code in SPS')
      }
    }
    return 2 ** zeros - 1 + this.bits(zeros)
  }

  se(): number {
    const code = this.ue()
    return code % 2 ? (code + 1) / 2 : -code / 2
  }
}

class BitWriter {
  private readonly out: number[] = []
  private current = 0
  private count = 0

  bit(value: number) {
    this.current = (this.current << 1) | (value & 1)
    if (++this.count === 8) {
      this.out.push(this.current)
      this.current = 0
      this.count = 0
    }
  }

  ue(value: number) {
    const code = value + 1
    const length = Math.floor(Math.log2(code))
    for (let i = 0; i < length; i++) {
      this.bit(0)
    }
    for (let i = length; i >= 0; i--) {
      this.bit(Math.floor(code / 2 ** i) % 2)
    }
  }

  // rbsp_trailing_bits: a stop bit, then zeros up to the byte boundary
  finish(): Uint8Array {
    this.bit(1)
    while (this.count !== 0) {
      this.bit(0)
    }
    return Uint8Array.from(this.out)
  }
}

function unescape(nal: Uint8Array): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < nal.length; i++) {
    // drop emulation_prevention_three_byte
    if (!(i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0)) {
      out.push(nal[i]!)
    }
  }
  return Uint8Array.from(out)
}

function escape(rbsp: Uint8Array): Uint8Array {
  const out: number[] = []
  let zeros = 0
  for (const byte of rbsp) {
    if (zeros >= 2 && byte <= 3) {
      out.push(3)
      zeros = 0
    }
    out.push(byte)
    zeros = byte === 0 ? zeros + 1 : 0
  }
  return Uint8Array.from(out)
}

function skipHrdParameters(r: BitReader) {
  const count = r.ue() + 1 // cpb_cnt_minus1
  if (count > 32) {
    throw new Error('bad cpb_cnt_minus1 in SPS')
  }
  r.bits(8) // bit_rate_scale, cpb_size_scale
  for (let i = 0; i < count; i++) {
    r.ue() // bit_rate_value_minus1
    r.ue() // cpb_size_value_minus1
    r.bit() // cbr_flag
  }
  // initial_cpb_removal_delay_length_minus1, cpb_removal_delay_length_minus1,
  // dpb_output_delay_length_minus1, time_offset_length
  r.bits(20)
}

// Reads a VUI up to bitstream_restriction_flag and returns that flag.
function skipVuiToRestriction(r: BitReader): number {
  if (r.bit()) { // aspect_ratio_info_present_flag
    if (r.bits(8) === 255) { // Extended_SAR
      r.bits(32) // sar_width, sar_height
    }
  }
  if (r.bit()) { // overscan_info_present_flag
    r.bit()
  }
  if (r.bit()) { // video_signal_type_present_flag
    r.bits(4) // video_format, video_full_range_flag
    if (r.bit()) { // colour_description_present_flag
      r.bits(24)
    }
  }
  if (r.bit()) { // chroma_loc_info_present_flag
    r.ue()
    r.ue()
  }
  if (r.bit()) { // timing_info_present_flag
    r.bits(32) // num_units_in_tick
    r.bits(32) // time_scale
    r.bit() // fixed_frame_rate_flag
  }
  const nalHrd = r.bit()
  if (nalHrd) {
    skipHrdParameters(r)
  }
  const vclHrd = r.bit()
  if (vclHrd) {
    skipHrdParameters(r)
  }
  if (nalHrd || vclHrd) {
    r.bit() // low_delay_hrd_flag
  }
  r.bit() // pic_struct_present_flag
  return r.bit()
}

function skipScalingList(r: BitReader, size: number) {
  let last = 8
  let next = 8
  for (let j = 0; j < size; j++) {
    if (next !== 0) {
      next = (last + r.se() + 256) % 256
    }
    last = next === 0 ? last : next
  }
}

/**
 * Returns the SPS NAL (header byte included, emulation prevention applied)
 * with a VUI that declares no frame reordering, or null if its VUI already
 * has a bitstream_restriction or it cannot be parsed.
 */
export function addNoReorderVui(nal: Uint8Array): Uint8Array | null {
  if (nal.length < 4 || (nal[0]! & 0x1f) !== 7) {
    return null
  }
  const rbsp = unescape(nal.subarray(1))
  const r = new BitReader(rbsp)
  // keep: the bits copied as they are, up to the VUI flag or, inside an
  // existing VUI, up to bitstream_restriction_flag
  let maxRefFrames: number, keep: number, hasVui: boolean
  try {
    const profile = r.bits(8)
    r.bits(16) // constraint flags, level_idc
    r.ue() // seq_parameter_set_id
    if (HIGH_PROFILES.has(profile)) {
      const chromaFormat = r.ue()
      if (chromaFormat === 3) {
        r.bit() // separate_colour_plane_flag
      }
      r.ue() // bit_depth_luma_minus8
      r.ue() // bit_depth_chroma_minus8
      r.bit() // qpprime_y_zero_transform_bypass_flag
      if (r.bit()) {
        for (let i = 0; i < (chromaFormat === 3 ? 12 : 8); i++) {
          if (r.bit()) {
            skipScalingList(r, i < 6 ? 16 : 64)
          }
        }
      }
    }
    r.ue() // log2_max_frame_num_minus4
    const pocType = r.ue()
    if (pocType === 0) {
      r.ue() // log2_max_pic_order_cnt_lsb_minus4
    }
    else if (pocType === 1) {
      r.bit() // delta_pic_order_always_zero_flag
      r.se() // offset_for_non_ref_pic
      r.se() // offset_for_top_to_bottom_field
      const cycle = r.ue()
      for (let i = 0; i < cycle; i++) {
        r.se()
      }
    }
    maxRefFrames = r.ue()
    r.bit() // gaps_in_frame_num_value_allowed_flag
    r.ue() // pic_width_in_mbs_minus1
    r.ue() // pic_height_in_map_units_minus1
    if (!r.bit()) { // frame_mbs_only_flag
      r.bit() // mb_adaptive_frame_field_flag
    }
    r.bit() // direct_8x8_inference_flag
    if (r.bit()) { // frame_cropping_flag
      r.ue()
      r.ue()
      r.ue()
      r.ue()
    }
    hasVui = r.bit() === 1 // vui_parameters_present_flag
    if (hasVui && skipVuiToRestriction(r)) {
      // the encoder declared its reordering: trust it
      return null
    }
    keep = r.position - 1
  }
  catch {
    return null
  }

  const w = new BitWriter()
  const head = new BitReader(rbsp)
  for (let i = 0; i < keep; i++) {
    w.bit(head.bit())
  }
  if (!hasVui) {
    w.bit(1) // vui_parameters_present_flag
    for (let i = 0; i < 8; i++) {
      // aspect ratio, overscan, video signal type, chroma location, timing,
      // NAL HRD, VCL HRD and pic_struct: all absent
      w.bit(0)
    }
  }
  w.bit(1) // bitstream_restriction_flag
  w.bit(1) // motion_vectors_over_pic_boundaries_flag
  w.ue(2) // max_bytes_per_pic_denom
  w.ue(1) // max_bits_per_mb_denom
  w.ue(16) // log2_max_mv_length_horizontal
  w.ue(16) // log2_max_mv_length_vertical
  w.ue(0) // max_num_reorder_frames
  w.ue(Math.max(1, maxRefFrames)) // max_dec_frame_buffering
  const body = escape(w.finish())
  const out = new Uint8Array(body.length + 1)
  out[0] = nal[0]!
  out.set(body, 1)
  return out
}

/**
 * Rewrites the SPS in an Annex B config packet with addNoReorderVui. Returns
 * the packet unchanged when there is nothing to add.
 */
export function withNoReorderVui(config: Buffer): Buffer {
  // NAL boundaries: [start of payload, end of payload)
  const starts: {code: number; nal: number}[] = []
  for (let i = 0; i + 2 < config.length; i++) {
    if (config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1) {
      starts.push({code: i > 0 && config[i - 1] === 0 ? i - 1 : i, nal: i + 3})
      i += 2
    }
  }
  for (let k = 0; k < starts.length; k++) {
    const {nal} = starts[k]!
    if (nal < config.length && (config[nal]! & 0x1f) === 7) {
      const end = k + 1 < starts.length ? starts[k + 1]!.code : config.length
      const rewritten = addNoReorderVui(config.subarray(nal, end))
      if (!rewritten) {
        return config
      }
      return Buffer.concat([config.subarray(0, nal), rewritten, config.subarray(end)])
    }
  }
  return config
}
