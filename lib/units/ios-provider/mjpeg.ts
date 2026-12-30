export interface MjpegFrame {
  image: Buffer
  // How far this picture is turned from the upright panel. The Mac runtime tells it, WDA does not.
  rotation: number | null
}

// WDA supplies Content-Length for each JPEG. Bound both the headers and the frame.
export class MjpegDecoder {
  private buffer = Buffer.alloc(0)
  private length = 0
  private rotation: number | null = null

  feed(chunk: Uint8Array): MjpegFrame[] {
    this.buffer = Buffer.concat([this.buffer, chunk])
    const frames: MjpegFrame[] = []
    while (this.buffer.length) {
      if (!this.length) {
        // WDA appends two CRLFs after each JPEG; they can arrive in separate chunks.
        while (this.buffer.length >= 2 && this.buffer.readUInt16BE(0) === 0x0d0a) {
          this.buffer = this.buffer.subarray(2)
        }
        const end = this.buffer.indexOf('\r\n\r\n')
        if (end > 16384 || (end < 0 && this.buffer.length > 16384)) {
          throw new Error('MJPEG headers exceed 16 KiB')
        }
        if (end < 0) {
          break
        }
        const headers = this.buffer.subarray(0, end).toString('ascii')
        const length = /(?:^|\r\n)Content-Length:\s*(\d+)\s*(?:\r\n|$)/i.exec(headers)
        this.length = Number(length?.[1])
        if (!Number.isInteger(this.length) || this.length < 4 || this.length > 8 * 1024 * 1024) {
          throw new Error('Invalid MJPEG frame length')
        }
        const rotation = /\r\nX-STF-Rotation:\s*(0|90|180|270)\s*(?:\r\n|$)/i.exec(headers)
        this.rotation = rotation ? Number(rotation[1]) : null
        this.buffer = this.buffer.subarray(end + 4)
      }
      if (this.buffer.length < this.length) {
        break
      }
      const frame = this.buffer.subarray(0, this.length)
      if (frame.readUInt16BE(0) !== 0xffd8 || frame.readUInt16BE(frame.length - 2) !== 0xffd9) {
        throw new Error('Invalid MJPEG image')
      }
      frames.push({image: frame, rotation: this.rotation})
      this.buffer = this.buffer.subarray(this.length)
      this.length = 0
    }
    return frames
  }
}
