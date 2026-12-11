import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {H264Mp4Muxer, h264MimeCodec, splitAnnexB} from './screen-h264-mp4'
import {startMseH264Screen, supportsMseH264} from './screen-h264-mse'

const SPS = Uint8Array.of(0x67, 0x42, 0x80, 0x1f, 0xda, 0x02)
const SPS2 = Uint8Array.of(0x67, 0x64, 0x00, 0x28, 0xac, 0x2b)
const PPS = Uint8Array.of(0x68, 0xce, 0x0d, 0x88)
const IDR = Uint8Array.of(0x65, 0xb8, 0x4f)
const SLICE = Uint8Array.of(0x41, 0x9a, 0x02)

function annexB(...units: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const parts = units.flatMap(unit => [Uint8Array.of(0, 0, 0, 1), unit])
  const data = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let offset = 0
  for (const part of parts) {
    data.set(part, offset)
    offset += part.length
  }
  return data
}

function wire(kind: number, data: Uint8Array): ArrayBuffer {
  const message = new Uint8Array(data.length + 1)
  message[0] = kind
  message.set(data, 1)
  return message.buffer
}

interface Box {
  type: string
  start: number
  end: number
}

function boxes(data: Uint8Array, start = 0, end = data.length): Box[] {
  const view = new DataView(data.buffer, data.byteOffset)
  const found: Box[] = []
  for (let offset = start; offset + 8 <= end;) {
    const size = view.getUint32(offset)
    found.push({type: String.fromCharCode(...data.subarray(offset + 4, offset + 8)), start: offset, end: offset + size})
    offset += size
  }
  return found
}

function child(data: Uint8Array, parent: Box, type: string, skip = 0): Box {
  const found = boxes(data, parent.start + 8 + skip, parent.end).find(box => box.type === type)
  if (!found) {
    throw new Error(`no ${type} in ${parent.type}`)
  }
  return found
}

function mdatPayload(fragment: Uint8Array): Uint8Array {
  const [moof] = boxes(fragment)
  const trun = child(fragment, child(fragment, moof!, 'traf'), 'trun')
  const offset = new DataView(fragment.buffer).getInt32(trun.start + 16)
  const mdat = boxes(fragment).find(box => box.type === 'mdat')!
  expect(offset).toBe(mdat.start + 8)
  return fragment.subarray(offset, mdat.end)
}

describe('H.264 to fragmented MP4', () => {
  it('splits Annex B with three- and four-byte start codes', () => {
    const data = Uint8Array.of(0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 4)
    expect(splitAnnexB(data).map(unit => Array.from(unit))).toEqual([[0x67, 1, 2], [0x68, 3], [0x65, 4]])
  })

  it('derives the MIME codec from the SPS', () => {
    expect(h264MimeCodec(SPS)).toBe('avc1.42801f')
  })

  it('starts at a keyframe with an init segment and length-prefixed samples', () => {
    const muxer = new H264Mp4Muxer(544, 1120)
    expect(muxer.push(false, annexB(SLICE), 0)).toBeNull()
    const key = muxer.push(true, annexB(SPS, PPS, IDR), 1000)!
    expect(key.init?.codec).toBe('avc1.42801f')
    const init = key.init!.data
    expect(boxes(init).map(box => box.type)).toEqual(['ftyp', 'moov'])
    expect(key.key).toBe(true)
    expect(key.time).toBe(0)
    // Parameter sets live in avcC, not in the sample.
    expect(Array.from(mdatPayload(key.fragment))).toEqual([0, 0, 0, 3, ...IDR])

    const delta = muxer.push(false, annexB(SLICE), 21000)!
    expect(delta.init).toBeUndefined()
    expect(delta.key).toBe(false)
    expect(delta.time).toBeCloseTo(0.016667, 6)
    expect(Array.from(mdatPayload(delta.fragment))).toEqual([0, 0, 0, 3, ...SLICE])
    // The delta lasts the 20 ms gap before it, capped at 16.667 ms.
    expect(muxer.push(false, annexB(SLICE), 33000)!.time).toBeCloseTo(0.033334, 6)
    // A shorter gap is kept: 12 ms after the sample at 0.033334 s.
    expect(muxer.push(false, annexB(SLICE), 45000)!.time).toBeCloseTo(0.045334, 6)
  })

  it('caps durations at one 60 fps frame so frames after an idle screen are not held back', () => {
    const muxer = new H264Mp4Muxer(544, 1120)
    muxer.push(true, annexB(SPS, PPS, IDR), 0)
    muxer.push(false, annexB(SLICE), 10_000_000)
    expect(muxer.push(false, annexB(SLICE), 10_016_000)!.time).toBeCloseTo(0.033334, 6)
  })

  it('sends a new init segment only when the parameter sets change', () => {
    const muxer = new H264Mp4Muxer(544, 1120)
    muxer.push(true, annexB(SPS, PPS, IDR), 0)
    expect(muxer.push(true, annexB(SPS, PPS, IDR), 16000)!.init).toBeUndefined()
    expect(muxer.push(true, annexB(SPS2, PPS, IDR), 32000)!.init?.codec).toBe('avc1.640028')
  })
})

class FakeBuffer extends EventTarget {
  updating = false
  mode = 'segments'
  appended: Uint8Array[] = []
  end = 0
  appendBuffer = vi.fn((data: Uint8Array) => {
    this.appended.push(data)
  })
  remove = vi.fn()
  changeType = vi.fn()
  get buffered() {
    return {length: this.appended.length > 1 ? 1 : 0, start: () => 0, end: () => this.end}
  }
  finish() {
    this.dispatchEvent(new Event('updateend'))
  }
}

class FakeSource extends EventTarget {
  static supported = true
  static isTypeSupported = vi.fn(() => FakeSource.supported)
  static last: FakeSource
  readyState = 'closed'
  buffer = new FakeBuffer()
  constructor() {
    super()
    FakeSource.last = this
  }
  addSourceBuffer = vi.fn(() => this.buffer)
  open() {
    this.readyState = 'open'
    this.dispatchEvent(new Event('sourceopen'))
  }
}

describe('Android H.264 through Media Source Extensions', () => {
  let drawNext: VideoFrameRequestCallback | undefined
  let currentTime = 0

  beforeEach(() => {
    vi.useFakeTimers()
    FakeSource.supported = true
    vi.stubGlobal('MediaSource', FakeSource)
    vi.stubGlobal('URL', {createObjectURL: () => 'blob:screen', revokeObjectURL: vi.fn()})
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2)
    vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'get').mockImplementation(() => currentTime)
    vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set').mockImplementation((time: number) => {
      currentTime = time
    })
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(544)
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1120)
    Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
      configurable: true
    , value: (callback: VideoFrameRequestCallback) => {
        drawNext = callback
        return 1
      }
    })
    Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', {
      configurable: true, value: vi.fn()
    })
  })

  afterEach(() => {
    drawNext = undefined
    currentTime = 0
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback')
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback')
  })

  function start() {
    const callbacks = {onFrame: vi.fn(), onKeyframe: vi.fn(), onError: vi.fn()}
    const session = startMseH264Screen(JSON.stringify({codec: 'avc1.42801f', width: 544, height: 1120}), callbacks)
    FakeSource.last.open()
    return {session, source: FakeSource.last, ...callbacks}
  }

  function draw() {
    const callback = drawNext
    drawNext = undefined
    callback?.(0, {} as VideoFrameCallbackMetadata)
  }

  it('is offered only where MediaSource can play H.264', () => {
    expect(supportsMseH264()).toBe(true)
    FakeSource.supported = false
    expect(supportsMseH264()).toBe(false)
    vi.stubGlobal('MediaSource', undefined)
    expect(supportsMseH264()).toBe(false)
  })

  it('appends the init segment and keyframe, then draws the video', () => {
    const {session, source, onFrame, onError} = start()
    session.receive(wire(0, annexB(SPS, PPS, IDR)))
    expect(source.addSourceBuffer).toHaveBeenCalledWith('video/mp4; codecs="avc1.42801f"')
    expect(source.buffer.appendBuffer).toHaveBeenCalledTimes(1)
    source.buffer.finish()
    expect(source.buffer.appendBuffer).toHaveBeenCalledTimes(2)
    source.buffer.end = 0.017
    source.buffer.finish()
    draw()
    expect(onFrame).toHaveBeenCalledOnce()
    expect(onFrame.mock.calls[0]![0]).toBeInstanceOf(HTMLVideoElement)
    vi.advanceTimersByTime(30000)
    expect(onError).not.toHaveBeenCalled()
    session.close()
  })

  it('drops deltas until a keyframe and asks for one', async() => {
    const {session, source, onKeyframe} = start()
    expect(onKeyframe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    // Asked once at start; further requests are rate limited.
    expect(onKeyframe).toHaveBeenCalledOnce()
    session.receive(wire(1, annexB(SLICE)))
    expect(onKeyframe).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1100)
    session.receive(wire(1, annexB(SLICE)))
    expect(source.buffer.appendBuffer).not.toHaveBeenCalled()
    expect(onKeyframe).toHaveBeenCalledTimes(2)
    session.close()
  })

  it('falls back when no frame is drawn', () => {
    const {session, onError} = start()
    session.receive(wire(0, annexB(SPS, PPS, IDR)))
    vi.advanceTimersByTime(6000)
    expect(onError).toHaveBeenCalledExactlyOnceWith('unavailable')
  })

  it('falls back when frames keep arriving but none is drawn', () => {
    const {session, source, onError} = start()
    session.receive(wire(0, annexB(SPS, PPS, IDR)))
    source.buffer.finish()
    source.buffer.end = 0.017
    source.buffer.finish()
    draw()
    for (let i = 0; i < 3; i++) {
      session.receive(wire(1, annexB(SLICE)))
    }
    vi.advanceTimersByTime(3499)
    expect(onError).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onError).toHaveBeenCalledExactlyOnceWith('unavailable')
  })

  it('reports an unsupported stream', async() => {
    FakeSource.isTypeSupported.mockReturnValueOnce(false)
    const {session, onError} = start()
    session.receive(wire(0, annexB(SPS, PPS, IDR)))
    expect(onError).toHaveBeenCalledExactlyOnceWith('unsupported')
  })

  it('jumps to a fresh keyframe instead of seeking inside a group of pictures', () => {
    const {session, source, onKeyframe} = start()
    session.receive(wire(0, annexB(SPS, PPS, IDR)))
    source.buffer.finish()
    source.buffer.end = 0.017
    source.buffer.finish()
    draw()
    onKeyframe.mockClear()
    vi.advanceTimersByTime(2000)
    // Playback is 1.5 s behind the newest delta: ask for a keyframe.
    source.buffer.end = 1.5
    session.receive(wire(1, annexB(SLICE)))
    expect(onKeyframe).toHaveBeenCalledOnce()
    expect(currentTime).toBe(0)
    source.buffer.finish()
    // The keyframe arrives and is appended; playback continues from it.
    session.receive(wire(0, annexB(SPS, PPS, IDR)))
    source.buffer.end = 1.6
    source.buffer.finish()
    source.buffer.finish()
    expect(currentTime).toBeGreaterThan(0)
    session.close()
  })
})
