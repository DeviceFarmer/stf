import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {startAvcScreen} from './screen-avc'

class FakeBuffer extends EventTarget {
  updating = false
  hasData = false
  endTime = 0.1
  remove = vi.fn()
  appendBuffer() {
    this.hasData = true
  }
  get buffered() {
    return {length: this.hasData ? 1 : 0, start: () => 0, end: () => this.endTime}
  }
}

function bytes(...values: number[]) {
  const data = new Uint8Array(values.length * 4)
  const view = new DataView(data.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value))
  return data
}

function box(type: string, ...children: Uint8Array[]) {
  const data = new Uint8Array(8 + children.reduce((size, child) => size + child.byteLength, 0))
  new DataView(data.buffer).setUint32(0, data.byteLength)
  data.set(Array.from(type, char => char.charCodeAt(0)), 4)
  let offset = 8
  for (const child of children) {
    data.set(child, offset)
    offset += child.byteLength
  }
  return data
}

function fragment(time: number, key: boolean) {
  const moof = box('moof', box('traf', box('tfdt', bytes(0, time * 1000)),
    box('trun', bytes(4, 1, key ? 0x02000000 : 0x01010000))))
  const mdat = box('mdat', bytes(1))
  const data = new Uint8Array(moof.byteLength + mdat.byteLength)
  data.set(moof)
  data.set(mdat, moof.byteLength)
  return data.buffer
}

class FakeSource extends EventTarget {
  static isTypeSupported = () => true
  lastBuffer = new FakeBuffer()
  addSourceBuffer() {
    return this.lastBuffer
  }
}

describe('Android AVC playback', () => {
  let source: FakeSource
  let drawNext: FrameRequestCallback | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    source = new FakeSource()
    class MediaSourceStub extends FakeSource {
      constructor() {
        super()
        return source
      }
    }
    vi.stubGlobal('MediaSource', MediaSourceStub)
    vi.stubGlobal('URL', {createObjectURL: () => 'blob:screen', revokeObjectURL: vi.fn()})
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      drawNext = callback
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2)
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(320)
  })

  afterEach(() => {
    drawNext = undefined
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function start(delivery: 'realtime' | 'all' = 'realtime') {
    const callbacks = {onFrame: vi.fn(), onError: vi.fn()}
    const session = startAvcScreen('avc1.42c029', delivery, callbacks)!
    source.dispatchEvent(new Event('sourceopen'))
    session.receive(new ArrayBuffer(16))
    source.lastBuffer.dispatchEvent(new Event('updateend'))
    return {session, ...callbacks}
  }

  it('falls back when new media arrives but no further frames are drawn', () => {
    const {session, onFrame, onError} = start()
    drawNext?.(0)
    expect(onFrame).toHaveBeenCalledOnce()

    for (let i = 0; i < 3; i++) {
      session.receive(new ArrayBuffer(16))
    }
    vi.advanceTimersByTime(3499)
    expect(onError).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('keeps the last frame visible on a static screen without new fragments', () => {
    const {session, onFrame, onError} = start()
    drawNext?.(0)
    expect(onFrame).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(30000)
    expect(onError).not.toHaveBeenCalled()
    session.close()
  })

  it('catches up in realtime and seeks only when well behind the live edge', () => {
    const {session, onFrame} = start()
    drawNext?.(0)
    const video = onFrame.mock.calls[0]![0] as HTMLVideoElement

    source.lastBuffer.endTime = 0.35
    session.receive(new ArrayBuffer(16))
    expect(video.playbackRate).toBe(1.35)
    expect(video.currentTime).toBe(0)

    video.currentTime = 0.25
    session.receive(new ArrayBuffer(16))
    expect(video.playbackRate).toBe(1)

    source.lastBuffer.endTime = 1
    session.receive(new ArrayBuffer(16))
    expect(video.currentTime).toBeCloseTo(0.88)
    expect(video.playbackRate).toBe(1)

    const seeking = vi.spyOn(HTMLMediaElement.prototype, 'seeking', 'get').mockReturnValue(true)
    source.lastBuffer.endTime = 1.7
    session.receive(new ArrayBuffer(16))
    expect(video.currentTime).toBeCloseTo(0.88)

    seeking.mockReturnValue(false)
    video.dispatchEvent(new Event('seeked'))
    expect(video.currentTime).toBeCloseTo(1.58)
    session.close()
  })

  it('plays all mode in order at normal speed even with media buffered ahead', () => {
    const {session, onFrame} = start('all')
    drawNext?.(0)
    const video = onFrame.mock.calls[0]![0] as HTMLVideoElement

    source.lastBuffer.endTime = 1.1
    session.receive(new ArrayBuffer(16))
    expect(video.currentTime).toBe(0)
    expect(video.playbackRate).toBe(1)
    session.close()
  })

  it('keeps reference frames until a later, already played keyframe is available for trimming', () => {
    const callbacks = {onFrame: vi.fn(), onError: vi.fn()}
    const session = startAvcScreen('avc1.42c029', 'all', callbacks)!
    source.dispatchEvent(new Event('sourceopen'))
    session.receive(box('moov', box('trak', box('mdia', box('mdhd', bytes(0, 0, 0, 1000))))).buffer)
    source.lastBuffer.dispatchEvent(new Event('updateend'))
    drawNext?.(0)
    const video = callbacks.onFrame.mock.calls[0]![0] as HTMLVideoElement

    session.receive(fragment(0, true))
    video.currentTime = 6.1
    source.lastBuffer.endTime = 6.2
    session.receive(fragment(6.2, false))
    expect(source.lastBuffer.remove).not.toHaveBeenCalled()

    video.currentTime = 10
    source.lastBuffer.endTime = 10.1
    session.receive(fragment(10, true))
    expect(source.lastBuffer.remove).not.toHaveBeenCalled()

    video.currentTime = 15.1
    source.lastBuffer.endTime = 15.2
    session.receive(fragment(15.2, false))
    expect(source.lastBuffer.remove).toHaveBeenCalledExactlyOnceWith(0, 9.998)
    source.lastBuffer.dispatchEvent(new Event('updateend'))
    expect(source.lastBuffer.remove).toHaveBeenCalledOnce()
    session.close()
  })
})
