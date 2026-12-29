// Wraps the Annex B access units of the Android H.264 screen in fragmented
// MP4 for Media Source Extensions. One sample per fragment, so a frame can be
// appended as soon as it arrives. Adapted from the provider-side muxer in
// DeviceFarmer/stf#1250.

const TIMESCALE = 1_000_000
const FIRST_DURATION = 16_667
// A sample's duration is the arrival gap before it, capped at one 60 fps frame:
// after an idle screen a longer duration would hold the following frames back
// by that much. Playback then runs at the newest frame and waits there, so
// each frame shows as soon as it is appended.
const MAX_DURATION = 16_667
const MIN_DURATION = 1000
const SYNC_SAMPLE = 0x02000000
const DELTA_SAMPLE = 0x01010000
const NAL_SPS = 7
const NAL_PPS = 8
const NAL_AUD = 9
const PARAMETER_NALS = [NAL_SPS, NAL_PPS, NAL_AUD]

export type Bytes = Uint8Array<ArrayBuffer>

export function u32(...values: number[]): Bytes {
  return u32List(values)
}

// For a table that is too long to pass as arguments.
export function u32List(values: number[]): Bytes {
  const data = new Uint8Array(values.length * 4)
  const view = new DataView(data.buffer)
  values.forEach((value, i) => view.setUint32(i * 4, value >>> 0))
  return data
}

export function ascii(text: string): Bytes {
  return Uint8Array.from(text, char => char.charCodeAt(0))
}

export function concat(parts: Uint8Array[]): Bytes {
  const data = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    data.set(part, offset)
    offset += part.byteLength
  }
  return data
}

export function box(type: string, ...parts: Uint8Array[]): Bytes {
  const data = concat([u32(0), ascii(type), ...parts])
  new DataView(data.buffer).setUint32(0, data.byteLength)
  return data
}

export function splitAnnexB(data: Uint8Array): Uint8Array[] {
  const units: Uint8Array[] = []
  let start = -1
  for (let i = 0; i + 2 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      if (start >= 0) {
        units.push(data.subarray(start, i))
      }
      start = i + 3
      i += 2
    }
  }
  if (start >= 0) {
    units.push(data.subarray(start))
  }
  // A four-byte start code leaves a zero at the end of the previous unit.
  return units.map((unit) => {
    let end = unit.length
    while (end > 0 && unit[end - 1] === 0) {
      end--
    }
    return unit.subarray(0, end)
  }).filter(unit => unit.length > 0)
}

function nalType(unit: Uint8Array): number {
  return unit[0]! & 31
}

export function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  return a !== null && a.length === b.length && a.every((value, i) => value === b[i])
}

export function h264MimeCodec(sps: Uint8Array): string {
  return 'avc1.' + Array.from(sps.subarray(1, 4), byte => byte.toString(16).padStart(2, '0')).join('')
}

// The parameter sets of a keyframe, or null if it does not carry both.
export function parameterSets(units: Uint8Array[]): {sps: Uint8Array; pps: Uint8Array} | null {
  const sps = units.find(unit => nalType(unit) === NAL_SPS)
  const pps = units.find(unit => nalType(unit) === NAL_PPS)
  return sps && sps.length >= 4 && pps ? {sps, pps} : null
}

// The units that go into a sample: MP4 keeps the parameter sets in the header.
export function sampleUnits(units: Uint8Array[]): Uint8Array[] {
  return units.filter(unit => !PARAMETER_NALS.includes(nalType(unit)))
}

export interface H264Track {
  width: number
  height: number
  sps: Uint8Array
  pps: Uint8Array
}

// `tables` are the sample tables that follow stsd, `extra` goes at the end of moov.
export function movieBox({width, height, sps, pps}: H264Track, timescale: number, duration: number,
  tables: Uint8Array[], extra: Uint8Array[] = []): Bytes {
  const lengths = new Uint8Array(4)
  const view = new DataView(lengths.buffer)
  view.setUint16(0, sps.length)
  view.setUint16(2, pps.length)
  const avcC = box('avcC', Uint8Array.of(1, sps[1]!, sps[2]!, sps[3]!, 0xff, 0xe1),
    lengths.subarray(0, 2), sps, Uint8Array.of(1), lengths.subarray(2, 4), pps)
  const matrix = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)
  const mvhd = box('mvhd', u32(0, 0, 0, timescale, duration, 0x10000, 0x01000000, 0, 0), matrix,
    new Uint8Array(24), u32(2))
  const tkhd = box('tkhd', u32(3, 0, 0, 1, 0, duration, 0, 0, 0, 0), matrix,
    u32(width * 65536, height * 65536))
  const mdhd = box('mdhd', u32(0, 0, 0, timescale, duration, 0x55c40000))
  const hdlr = box('hdlr', u32(0, 0), ascii('vide'), new Uint8Array(12), ascii('VideoHandler\0'))
  const dinf = box('dinf', box('dref', u32(0, 1), box('url ', u32(1))))
  const sampleEntry = new Uint8Array(78)
  const entry = new DataView(sampleEntry.buffer)
  entry.setUint16(6, 1)
  entry.setUint16(24, width)
  entry.setUint16(26, height)
  entry.setUint32(28, 0x480000)
  entry.setUint32(32, 0x480000)
  entry.setUint16(40, 1)
  entry.setUint16(74, 24)
  entry.setUint16(76, 0xffff)
  const stbl = box('stbl', box('stsd', u32(0, 1), box('avc1', sampleEntry, avcC)), ...tables)
  const trak = box('trak', tkhd,
    box('mdia', mdhd, hdlr, box('minf', box('vmhd', u32(1, 0, 0)), dinf, stbl)))
  return box('moov', mvhd, trak, ...extra)
}

function initSegment(track: H264Track): Bytes {
  const tables = [box('stts', u32(0, 0)), box('stsc', u32(0, 0)), box('stsz', u32(0, 0, 0)), box('stco', u32(0, 0))]
  const mvex = box('mvex', box('trex', u32(0, 1, 1, FIRST_DURATION, 0, DELTA_SAMPLE)))
  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isomiso6avc1mp41'))
  return concat([ftyp, movieBox(track, TIMESCALE, 0, tables, [mvex])])
}

export interface H264Mp4Output {
  // A new initialization segment precedes the first fragment and any change
  // of the parameter sets.
  init?: {codec: string; data: Bytes} | undefined
  fragment: Bytes
  key: boolean
  // Decode time of the sample in seconds.
  time: number
}

export class H264Mp4Muxer {
  private sps: Uint8Array | null = null
  private pps: Uint8Array | null = null
  private configured = false
  private lastArrival: number | null = null
  private nextTime = 0
  private sequence = 0

  constructor(private readonly width: number, private readonly height: number) {}

  // `arrival` is in microseconds. Returns null for a frame that cannot be
  // muxed yet: a delta before the first keyframe with parameter sets.
  push(key: boolean, data: Uint8Array, arrival: number): H264Mp4Output | null {
    const units = splitAnnexB(data)
    let init: H264Mp4Output['init']
    if (key) {
      const sets = parameterSets(units)
      if (sets && (!sameBytes(this.sps, sets.sps) || !sameBytes(this.pps, sets.pps))) {
        const {sps, pps} = sets
        this.sps = sps.slice()
        this.pps = pps.slice()
        init = {codec: h264MimeCodec(sps), data: initSegment({width: this.width, height: this.height, sps, pps})}
        this.configured = true
      }
    }
    if (!this.configured || (this.lastArrival === null && !key)) {
      return null
    }
    const samples = sampleUnits(units)
    if (!samples.length) {
      return null
    }
    const duration = this.lastArrival === null ? FIRST_DURATION :
      Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.round(arrival - this.lastArrival)))
    this.lastArrival = arrival
    const time = this.nextTime
    this.nextTime += duration

    const mdat = box('mdat', ...samples.flatMap(unit => [u32(unit.length), unit]))
    const baseTime = new Uint8Array(12)
    const base = new DataView(baseTime.buffer)
    base.setUint32(0, 0x01000000)
    base.setBigUint64(4, BigInt(time))
    const trun = box('trun', u32(0x701, 1, 0, duration, mdat.byteLength - 8, key ? SYNC_SAMPLE : DELTA_SAMPLE))
    const moof = box('moof', box('mfhd', u32(0, ++this.sequence)),
      box('traf', box('tfhd', u32(0x020000, 1)), box('tfdt', baseTime), trun))
    // trun (32 bytes) ends moof; its data offset, 16 bytes in, points past mdat's header.
    new DataView(moof.buffer).setInt32(moof.byteLength - 16, moof.byteLength + 8)
    return {init, fragment: concat([moof, mdat]), key, time: time / TIMESCALE}
  }
}
