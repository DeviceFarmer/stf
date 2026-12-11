function box(parent: DataView, type: string, start = 0): DataView | undefined {
  for (let offset = start; offset + 8 <= parent.byteLength;) {
    const size = parent.getUint32(offset)
    if (size < 8 || size > parent.byteLength - offset) {
      return
    }
    const name = String.fromCharCode(
      parent.getUint8(offset + 4), parent.getUint8(offset + 5),
      parent.getUint8(offset + 6), parent.getUint8(offset + 7)
    )
    if (name === type) {
      return new DataView(parent.buffer, parent.byteOffset + offset + 8, size - 8)
    }
    offset += size
  }
}

export function readAvcTimescale(data: ArrayBuffer): number | undefined {
  const moov = box(new DataView(data), 'moov')
  const trak = moov && box(moov, 'trak')
  const mdia = trak && box(trak, 'mdia')
  const mdhd = mdia && box(mdia, 'mdhd')
  if (!mdhd?.byteLength) {
    return
  }
  const offset = mdhd.getUint8(0) === 1 ? 20 : 12
  if (mdhd.byteLength >= offset + 4) {
    return mdhd.getUint32(offset) || undefined
  }
}

export function readAvcDecoderConfig(data: ArrayBuffer): Uint8Array<ArrayBuffer> | undefined {
  const moov = box(new DataView(data), 'moov')
  const trak = moov && box(moov, 'trak')
  const mdia = trak && box(trak, 'mdia')
  const minf = mdia && box(mdia, 'minf')
  const stbl = minf && box(minf, 'stbl')
  const stsd = stbl && box(stbl, 'stsd')
  const avc1 = stsd && box(stsd, 'avc1', 8)
  const avcC = avc1 && box(avc1, 'avcC', 78)
  if (avcC && avcC.byteLength >= 7 && avcC.getUint8(0) === 1) {
    return new Uint8Array(data, avcC.byteOffset, avcC.byteLength)
  }
}

// The provider emits one video sample per fragment.
export function readAvcFragment(data: ArrayBuffer, timescale: number) {
  const packet = new DataView(data)
  const moof = box(packet, 'moof')
  const traf = moof && box(moof, 'traf')
  const trun = traf && box(traf, 'trun')
  const tfdt = traf && box(traf, 'tfdt')
  const mdat = box(packet, 'mdat')
  if (!traf || !trun || trun.byteLength < 8 || trun.getUint32(4) !== 1 ||
    !tfdt || tfdt.byteLength < 8 || !mdat?.byteLength) {
    return
  }
  try {
    const runFlags = trun.getUint32(0) & 0xffffff
    let offset = 8 + (runFlags & 1 ? 4 : 0)
    let flags: number | undefined
    if (runFlags & 4) {
      flags = trun.getUint32(offset)
      offset += 4
    }
    offset += (runFlags & 0x100 ? 4 : 0) + (runFlags & 0x200 ? 4 : 0)
    if (runFlags & 0x400) {
      flags = trun.getUint32(offset)
      offset += 4
    }
    if (flags === undefined) {
      const tfhd = box(traf, 'tfhd')
      if (!tfhd) {
        return
      }
      const headerFlags = tfhd.getUint32(0) & 0xffffff
      if (!(headerFlags & 0x20)) {
        return
      }
      const flagsOffset = 8 + (headerFlags & 1 ? 8 : 0) + (headerFlags & 2 ? 4 : 0) +
        (headerFlags & 8 ? 4 : 0) + (headerFlags & 0x10 ? 4 : 0)
      flags = tfhd.getUint32(flagsOffset)
    }
    const decodeTime = tfdt.getUint8(0) === 1 ? Number(tfdt.getBigUint64(4)) : tfdt.getUint32(4)
    let compositionOffset = 0
    if (runFlags & 0x800) {
      compositionOffset = trun.getUint8(0) === 1 ? trun.getInt32(offset) : trun.getUint32(offset)
    }
    return {
      key: !(flags & 0x10000)
    , time: (decodeTime + compositionOffset) / timescale
    , data: new Uint8Array(data, mdat.byteOffset, mdat.byteLength)
    }
  }
  catch (error) {
    if (!(error instanceof RangeError)) {
      throw error
    }
  }
}
