// The capture process produces a video-only fragmented MP4 (one sample per
// fragment). Keep init data separate so each viewer can start at a sync sample.
export const MAX_VIDEO_MESSAGE_BYTES = 2 * 1024 * 1024

export type VideoPacket =
  | {type: 'init'; codec: string; data: Buffer}
  | {type: 'fragment'; key: boolean; data: Buffer}

interface Box {
  type: string
  data: Buffer
}

function boxAt(data: Buffer, offset: number): Box {
  if (offset > data.length - 8) {
    throw new Error('Truncated MP4 header')
  }
  const size = data.readUInt32BE(offset)
  if (size < 8 || size > data.length - offset) {
    throw new Error('Invalid MP4 box size')
  }
  return {
    type: data.toString('ascii', offset + 4, offset + 8)
  , data: data.subarray(offset, offset + size)
  }
}

function child(parent: Buffer, type: string, start = 8): Buffer {
  for (let offset = start; offset < parent.length;) {
    const box = boxAt(parent, offset)
    if (box.type === type) {
      return box.data
    }
    offset += box.data.length
  }
  throw new Error(`Missing MP4 ${type} box`)
}

function codecFromMoov(moov: Buffer): string {
  const stsd = ['trak', 'mdia', 'minf', 'stbl', 'stsd']
    .reduce((box, type) => child(box, type), moov)
  const avc1 = child(stsd, 'avc1', 16)
  const avcC = child(avc1, 'avcC', 86)
  if (avcC.length < 12 || avcC[8] !== 1) {
    throw new Error('Invalid AVC decoder configuration')
  }
  return 'avc1.' + avcC.toString('hex', 9, 12)
}

function flags(box: Buffer) {
  return box.readUIntBE(9, 3)
}

function isSyncSample(moof: Buffer): boolean {
  const traf = child(moof, 'traf')
  const trun = child(traf, 'trun')
  if (trun.readUInt32BE(12) !== 1) {
    throw new Error('Expected one video sample per fragment')
  }
  const runFlags = flags(trun)
  let offset = 16 + (runFlags & 1 ? 4 : 0)
  let sampleFlags: number
  if (runFlags & 4) {
    sampleFlags = trun.readUInt32BE(offset)
  }
  else if (runFlags & 0x400) {
    offset += (runFlags & 0x100 ? 4 : 0) + (runFlags & 0x200 ? 4 : 0)
    sampleFlags = trun.readUInt32BE(offset)
  }
  else {
    const tfhd = child(traf, 'tfhd')
    const headerFlags = flags(tfhd)
    if (!(headerFlags & 0x20)) {
      throw new Error('Missing MP4 sample flags')
    }
    offset = 16 + (headerFlags & 1 ? 8 : 0) + (headerFlags & 2 ? 4 : 0) +
      (headerFlags & 8 ? 4 : 0) + (headerFlags & 0x10 ? 4 : 0)
    sampleFlags = tfhd.readUInt32BE(offset)
  }
  return !(sampleFlags & 0x10000)
}

export class FragmentedMp4 {
  private readonly header = Buffer.alloc(8)
  private box: Buffer | null = null
  private used = 0
  private ftyp: Buffer | null = null
  private moof: Buffer | null = null
  private initialized = false

  public *push(chunk: Buffer): Generator<VideoPacket> {
    for (let offset = 0; offset < chunk.length;) {
      const target = this.box ?? this.header
      const size = Math.min(chunk.length - offset, target.length - this.used)
      chunk.copy(target, this.used, offset, offset + size)
      offset += size
      this.used += size
      if (this.used !== target.length) {
        continue
      }
      if (!this.box) {
        const length = this.header.readUInt32BE()
        if (length <= 8 || length > MAX_VIDEO_MESSAGE_BYTES) {
          throw new Error('Invalid video box length')
        }
        this.box = Buffer.allocUnsafe(length)
        this.header.copy(this.box)
        continue
      }
      const box = boxAt(this.box, 0)
      this.box = null
      this.used = 0
      const packet = this.accept(box)
      if (packet) {
        yield packet
      }
    }
  }

  private accept({type, data}: Box): VideoPacket | undefined {
    if (!this.initialized) {
      if (!this.ftyp && type === 'ftyp') {
        this.ftyp = data
        return
      }
      if (this.ftyp && type === 'moov' &&
        this.ftyp.length + data.length <= MAX_VIDEO_MESSAGE_BYTES) {
        const init = Buffer.concat([this.ftyp, data])
        this.ftyp = null
        this.initialized = true
        return {type: 'init', codec: codecFromMoov(data), data: init}
      }
    }
    else if (!this.moof && type === 'moof') {
      this.moof = data
      return
    }
    else if (this.moof && type === 'mdat' &&
      this.moof.length + data.length <= MAX_VIDEO_MESSAGE_BYTES) {
      const fragment = {type: 'fragment' as const, key: isSyncSample(this.moof)
        , data: Buffer.concat([this.moof, data])}
      this.moof = null
      return fragment
    }
    throw new Error('Unexpected video box')
  }
}
