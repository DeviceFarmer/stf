import EventEmitter from 'eventemitter3'

export const RESET_VIDEO = Buffer.from([0x11])

const CODEC_BYTES = 4
const HEADER_BYTES = 12
const SESSION_BIT = 1n << 63n
const CONFIG_BIT = 1n << 62n
const KEY_BIT = 1n << 61n
const PTS_MASK = (1n << 61n) - 1n
const MAX_PAYLOAD = 16 * 1024 * 1024

export interface VideoPacket {
  config: boolean
  key: boolean
  pts: bigint
  data: Buffer
}

type Events = {
  codec: (id: number) => void
  session: (s: {width: number; height: number}) => void
  packet: (p: VideoPacket) => void
  error: (e: Error) => void
}

type State = 'codec' | 'header' | 'payload' | 'failed'

/**
 * Parses the scrcpy v5 video socket, and the audio one, which has no sessions. The caller
 * consumes the dummy byte first.
 * Integers are big-endian. Layout: u32 codec id, then repeated 12-byte headers:
 * u64 flags|pts + u32 size followed by size payload bytes, or, when bit 63 is
 * set, u32 flags + u32 width + u32 height with no payload.
 */
export class ScrcpyVideoParser extends EventEmitter.EventEmitter<Events> {
  private buffer: Buffer = Buffer.alloc(0)
  private state: State = 'codec'
  private config = false
  private key = false
  private pts = 0n
  private size = 0

  push(chunk: Buffer): void {
    if (this.state === 'failed') {
 return
}
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    while (this.step()) { /* consume as much as possible */ }
    // do not retain a view over a larger chunk once drained
    if (this.buffer.length === 0) {
 this.buffer = Buffer.alloc(0)
}
  }

  private take(n: number): Buffer {
    const out = this.buffer.subarray(0, n)
    this.buffer = this.buffer.subarray(n)
    return out
  }

  private step(): boolean {
    switch (this.state) {
      case 'codec': {
        if (this.buffer.length < CODEC_BYTES) {
 return false
}
        const id = this.take(CODEC_BYTES).readUInt32BE(0)
        if (id === 0 || id === 1) {
          this.state = 'failed'
          this.emit('error', new Error(`scrcpy stream unavailable (codec id ${id})`))
          return false
        }
        this.state = 'header'
        this.emit('codec', id)
        return true
      }
      case 'header': {
        if (this.buffer.length < HEADER_BYTES) {
 return false
}
        const h = this.take(HEADER_BYTES)
        const flags = h.readBigUInt64BE(0)
        if (flags & SESSION_BIT) {
          this.emit('session', {width: h.readUInt32BE(4), height: h.readUInt32BE(8)})
          return true
        }
        this.config = (flags & CONFIG_BIT) !== 0n
        this.key = (flags & KEY_BIT) !== 0n
        this.pts = flags & PTS_MASK
        this.size = h.readUInt32BE(8)
        if (this.size > MAX_PAYLOAD) {
          this.state = 'failed'
          this.emit('error', new Error(`scrcpy packet too large (${this.size} bytes)`))
          return false
        }
        this.state = 'payload'
        return true
      }
      case 'payload': {
        if (this.buffer.length < this.size) {
 return false
}
        // copy so packets do not pin the socket chunks they were sliced from
        const data = Buffer.from(this.take(this.size))
        this.state = 'header'
        this.emit('packet', {config: this.config, key: this.key, pts: this.pts, data})
        return true
      }
      default:
        return false
    }
  }
}

/**
 * Builds the WebCodecs codec string (avc1.PPCCLL, uppercase hex) from the SPS
 * NAL (type 7) found in an Annex B config packet, or null if there is none.
 */
export function h264CodecString(config: Buffer): string | null {
  for (let i = 0; i + 3 < config.length; i++) {
    const startCode = config[i] === 0 && config[i + 1] === 0 && config[i + 2] === 1
    const nal = i + 3
    if (startCode && (config.readUInt8(nal) & 0x1f) === 7) {
      if (nal + 3 >= config.length) {
        return null
      }
      return 'avc1.' + config.subarray(nal + 1, nal + 4).toString('hex').toUpperCase()
    }
  }
  return null
}
