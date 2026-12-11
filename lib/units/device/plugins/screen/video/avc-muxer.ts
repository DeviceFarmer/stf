import {MAX_VIDEO_MESSAGE_BYTES, type VideoPacket} from './mp4.js'

const START = Buffer.from([0, 0, 1])
const TIMESCALE = 1_000_000
const FRAME_DURATION = 16_667
const SYNC_SAMPLE = 0x02000000
const DELTA_SAMPLE = 0x01010000

function u32(...values: number[]) {
  const data = Buffer.allocUnsafe(values.length * 4)
  values.forEach((value, i) => data.writeUInt32BE(value, i * 4))
  return data
}

function box(type: string, ...parts: Buffer[]) {
  const size = parts.reduce((total, part) => total + part.length, 8)
  return Buffer.concat([u32(size), Buffer.from(type, 'ascii'), ...parts], size)
}

function annexB(data: Buffer) {
  const units: Buffer[] = []
  for (let start = data.indexOf(START); start >= 0;) {
    const from = start + START.length
    const next = data.indexOf(START, from)
    let end = next < 0 ? data.length : next
    while (end > from && data[end - 1] === 0) {
      end--
    }
    if (end > from) {
      units.push(data.subarray(from, end))
    }
    start = next
  }
  return units
}

function configuration(sps: Buffer, pps: Buffer) {
  const spsLength = Buffer.allocUnsafe(2)
  const ppsLength = Buffer.allocUnsafe(2)
  spsLength.writeUInt16BE(sps.length)
  ppsLength.writeUInt16BE(pps.length)
  const profile = sps.subarray(1, 4)
  const prefix = Buffer.concat([Buffer.from([1]), profile, Buffer.from([0xff, 0xe1])])
  return {
    codec: 'avc1.' + profile.toString('hex')
  , avcC: box('avcC', prefix, spsLength, sps, Buffer.from([1]), ppsLength, pps)
  }
}

function initSegment(width: number, height: number, avcC: Buffer) {
  const matrix = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)
  const mvhd = box('mvhd', u32(0, 0, 0, TIMESCALE, 0, 0x10000, 0, 0, 0),
    matrix, Buffer.alloc(24), u32(2))
  const tkhd = box('tkhd', u32(7, 0, 0, 1, 0, 0, 0, 0, 0, 0),
    matrix, u32(width * 65536, height * 65536))
  const mdhd = box('mdhd', u32(0, 0, 0, TIMESCALE, 0, 0x55c40000))
  const hdlr = box('hdlr', u32(0, 0), Buffer.from('vide'), Buffer.alloc(12),
    Buffer.from('VideoHandler\0'))
  const vmhd = box('vmhd', u32(1, 0, 0))
  const dinf = box('dinf', box('dref', u32(0, 1), box('url ', u32(1))))
  const sampleEntry = Buffer.alloc(78)
  sampleEntry.writeUInt16BE(1, 6)
  sampleEntry.writeUInt16BE(width, 24)
  sampleEntry.writeUInt16BE(height, 26)
  sampleEntry.writeUInt32BE(0x480000, 28)
  sampleEntry.writeUInt32BE(0x480000, 32)
  sampleEntry.writeUInt16BE(1, 40)
  sampleEntry.writeUInt16BE(24, 74)
  sampleEntry.writeUInt16BE(0xffff, 76)
  const stsd = box('stsd', u32(0, 1), box('avc1', sampleEntry, avcC))
  const stbl = box('stbl', stsd, box('stts', u32(0, 0)), box('stsc', u32(0, 0)),
    box('stsz', u32(0, 0, 0)), box('stco', u32(0, 0)))
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', vmhd, dinf, stbl)))
  const mvex = box('mvex', box('trex', u32(0, 1, 1, FRAME_DURATION, 0, DELTA_SAMPLE)))
  const ftyp = box('ftyp', Buffer.from('iso6'), u32(1), Buffer.from('iso6avc1mp41'))
  return Buffer.concat([ftyp, box('moov', mvhd, trak, mvex)])
}

export class AvcMp4Muxer {
  private sps: Buffer | undefined
  private pps: Buffer | undefined
  private lastPts: bigint | undefined
  private nextTime = 0n
  private sequence = 0

  constructor(private readonly width: number, private readonly height: number) {}

  config(data: Buffer): VideoPacket | undefined {
    const units = annexB(data)
    this.sps = units.find(unit => (unit[0]! & 31) === 7) ?? this.sps
    this.pps = units.find(unit => (unit[0]! & 31) === 8) ?? this.pps
    if (!this.sps || this.sps.length < 4 || !this.pps) {
      return
    }
    const {codec, avcC} = configuration(this.sps, this.pps)
    this.lastPts = undefined
    this.nextTime = 0n
    this.sequence = 0
    return {type: 'init', codec, data: initSegment(this.width, this.height, avcC)}
  }

  frame(pts: bigint, key: boolean, data: Buffer): VideoPacket | undefined {
    if (this.lastPts === undefined && (!key || !this.sps || !this.pps)) {
      return
    }
    const units = annexB(data)
    if (!units.length) {
      throw new Error('Empty AVC sample')
    }
    // Estimate duration from the previous source interval and advance a
    // contiguous MP4 timeline without holding a frame for the next timestamp.
    const interval = this.lastPts === undefined ? FRAME_DURATION : Number(pts - this.lastPts)
    const duration = interval > 0 ? Math.min(interval, 100_000) : FRAME_DURATION
    const time = this.nextTime
    this.nextTime += BigInt(duration)
    this.lastPts = pts
    const mdat = box('mdat', ...units.flatMap(unit => [u32(unit.length), unit]))
    const timestamp = Buffer.alloc(12)
    timestamp.writeUInt32BE(0x01000000)
    timestamp.writeBigUInt64BE(time, 4)
    const tfhd = box('tfhd', u32(0x020000, 1))
    const tfdt = box('tfdt', timestamp)
    const trun = box('trun',
      u32(0x701, 1, 0, duration, mdat.length - 8, key ? SYNC_SAMPLE : DELTA_SAMPLE))
    const mfhd = box('mfhd', u32(0, ++this.sequence))
    const moof = box('moof', mfhd, box('traf', tfhd, tfdt, trun))
    // trun is the last child of moof. Its third field is the media data offset.
    moof.writeInt32BE(moof.length + 8, moof.length - 16)
    if (moof.length + mdat.length > MAX_VIDEO_MESSAGE_BYTES) {
      throw new Error('Oversized AVC fragment')
    }
    return {type: 'fragment', key, data: Buffer.concat([moof, mdat])}
  }
}
