import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {createAudioQueue, startDeviceAudio} from './device-audio'

class FakeSocket {
  static last: FakeSocket
  sent: string[] = []
  closed = false
  onopen: (() => Promise<void>) | null = null
  onmessage: ((event: {data: unknown}) => void) | null = null
  onclose: ((event: {code: number}) => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.last = this
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
  }
}

const started: {at: number, buffer: {planes: Float32Array[]}}[] = []
class FakeContext {
  static last: FakeContext
  currentTime = 0
  destination = {}
  closed = false
  constructor() {
    FakeContext.last = this
  }
  createBuffer(channels: number, length: number, rate: number) {
    const planes = Array.from({length: channels}, () => new Float32Array(length))
    return {planes, duration: length / rate, getChannelData: (channel: number) => planes[channel]}
  }
  createBufferSource() {
    const source = {buffer: null as never, connect: vi.fn(), start: (at: number) => {
      started.push({at, buffer: source.buffer})
    }}
    return source
  }
  resume = () => Promise.resolve()
  close = () => {
    this.closed = true
    return Promise.resolve()
  }
}

beforeEach(() => {
  started.length = 0
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('AudioContext', FakeContext)
})
afterEach(() => vi.unstubAllGlobals())

const callbacks = () => ({onPlaying: vi.fn(), onEnd: vi.fn()})
const packet = (frames = 960, value = 16384) => new Int16Array(frames * 2).fill(value).buffer

it('plays packets without gaps, and bounds the delay after a burst', () => {
  const context = new FakeContext()
  const play = createAudioQueue(context as unknown as AudioContext)
  const buffer = () => ({duration: 0.02}) as AudioBuffer
  play(buffer())
  play(buffer())
  expect(started.map(({at}) => at.toFixed(2))).toEqual(['0.10', '0.12'])

  // 2 s arrive at once: at most 0.4 s of them wait
  for (let i = 0; i < 100; i++) {
    play(buffer())
  }
  const last = started.at(-1)!.at
  expect(last).toBeLessThanOrEqual(0.4)
  // the rest is dropped until the delay is back to normal
  context.currentTime = 0.2
  play(buffer())
  expect(started.at(-1)!.at).toBe(last)
  context.currentTime = 0.35
  play(buffer())
  expect(started.at(-1)!.at).toBeCloseTo(last + 0.02)
  // a late packet starts over
  context.currentTime = 5
  play(buffer())
  expect(started.at(-1)!.at).toBeCloseTo(5.1)
})

it('asks for raw sound without an AudioDecoder, plays and confirms it', async() => {
  const events = callbacks()
  const audio = startDeviceAudio('ws://screen', events)
  const socket = FakeSocket.last
  await socket.onopen!()
  expect(socket.url).toBe('ws://screen')
  expect(socket.sent).toEqual(['audio raw'])
  socket.onmessage!({data: 'audio available'})
  expect(events.onPlaying).not.toHaveBeenCalled()
  socket.onmessage!({data: 'audio raw'})
  expect(events.onPlaying).toHaveBeenCalledOnce()
  for (let i = 0; i < 10; i++) {
    socket.onmessage!({data: packet()})
  }
  expect(started).toHaveLength(10)
  expect(started[0]!.buffer.planes.map(plane => [plane.length, plane[959]])).toEqual([[960, 0.5], [960, 0.5]])
  expect(socket.sent).toEqual(['audio raw', 'audio ack'])

  audio.stop()
  expect(socket.closed).toBe(true)
  expect(FakeContext.last.closed).toBe(true)
  expect(events.onEnd).not.toHaveBeenCalled()
})

it('decodes Opus where the browser can', async() => {
  const decode = vi.fn()
  const closeDecoder = vi.fn()
  vi.stubGlobal('EncodedAudioChunk', class {
    constructor(readonly init: {timestamp: number}) {}
  })
  vi.stubGlobal('AudioDecoder', class {
    static isConfigSupported = async() => ({supported: true})
    state = 'unconfigured'
    configure() {
      this.state = 'configured'
    }
    decode = decode
    close = closeDecoder
  })
  const audio = startDeviceAudio('ws://screen', callbacks())
  const socket = FakeSocket.last
  await socket.onopen!()
  expect(socket.sent).toEqual(['audio opus'])
  socket.onmessage!({data: 'audio opus'})
  socket.onmessage!({data: packet()})
  socket.onmessage!({data: packet()})
  expect(decode.mock.calls.map(([chunk]) => chunk.init.timestamp)).toEqual([0, 20000])
  // Somebody without Opus joined: the device unit changed to raw sound for everybody.
  socket.onmessage!({data: 'audio raw'})
  expect(closeDecoder).toHaveBeenCalledOnce()
  socket.onmessage!({data: packet()})
  expect(started).toHaveLength(1)
  audio.stop()
})

it.each([
  ['the device cannot capture sound', (socket: FakeSocket) => socket.onmessage!({data: 'audio unavailable'}), true]
  , ['the connection is refused', (socket: FakeSocket) => socket.onclose!({code: 1006}), true]
  , ['the device is released', (socket: FakeSocket) => socket.onclose!({code: 1008}), false]
  , ['the connection ends later', (socket: FakeSocket) => {
    socket.onmessage!({data: 'audio raw'})
    socket.onclose!({code: 1006})
  }, false]
])('ends when %s', async(_name, act, failed) => {
  const events = callbacks()
  startDeviceAudio('ws://screen', events)
  act(FakeSocket.last)
  expect(events.onEnd).toHaveBeenCalledExactlyOnceWith(failed)
  expect(FakeContext.last.closed).toBe(true)
})
