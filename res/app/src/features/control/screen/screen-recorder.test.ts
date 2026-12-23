import {describe, expect, it, vi} from 'vitest'
import {createScreenRecorder, MAX_RECORDING_BYTES, mp4File} from './screen-recorder'

const SPS = [0x67, 0x42, 0x80, 0x1f, 0xda]
const OTHER_SPS = [0x67, 0x42, 0x80, 0x1f, 0xdb]
const PPS = [0x68, 0xce, 0x06, 0xe2]
const IDR = [0x65, 0x88, 0x84]
const SLICE = [0x41, 0x9a]

function wire(kind: number, ...units: number[][]): ArrayBuffer {
  return Uint8Array.from([kind, ...units.flatMap(unit => [0, 0, 0, 1, ...unit])]).buffer
}

const key = (kind = 0, sps = SPS) => wire(kind, sps, PPS, IDR)
const delta = () => wire(1, SLICE)

const CONTAINERS = ['moov', 'trak', 'mdia', 'minf', 'stbl']

// The payload of every box by its type.
function boxes(bytes: Uint8Array, found: Record<string, Uint8Array> = {}): Record<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  while (offset < bytes.byteLength) {
    const size = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    const payload = bytes.subarray(offset + 8, offset + size)
    found[type] = payload
    if (CONTAINERS.includes(type)) {
      boxes(payload, found)
    }
    offset += size
  }
  expect(offset).toBe(bytes.byteLength)
  return found
}

function words(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({length: bytes.byteLength >> 2}, (_, i) => view.getUint32(i * 4))
}

async function read(file: Blob) {
  // jsdom has no Blob.arrayBuffer()
  const reader = new FileReader()
  await new Promise((resolve) => {
    reader.onload = resolve
    reader.readAsArrayBuffer(file)
  })
  const bytes = new Uint8Array(reader.result as ArrayBuffer)
  const found = boxes(bytes)
  const table = (type: string) => words(found[type]!).slice(1)
  const [runs, ...stts] = table('stts')
  const durations = Array.from({length: runs!}, (_, i) =>
    Array.from({length: stts[i * 2]!}, () => stts[i * 2 + 1]!)).flat()
  const offset = table('stco')[1]!
  return {
    durations
  , keys: table('stss').slice(1)
  , sizes: table('stsz').slice(2)
  , chunk: table('stsc')
  , duration: words(found.mvhd!)[4]
  , trackDuration: words(found.tkhd!)[5]
  , mediaDuration: words(found.mdhd!)[4]
  , width: words(found.tkhd!).at(-2)! / 65536
  , height: words(found.tkhd!).at(-1)! / 65536
  , types: Object.keys(found)
  , firstSample: [...bytes.subarray(offset, offset + 4 + IDR.length)]
  , data: found.mdat!
  }
}

function start(size: {width: number, height: number} | null = {width: 360, height: 800}) {
  const files: Blob[] = []
  const state = {size}
  const onStart = vi.fn()
  const onEnd = vi.fn()
  const recorder = createScreenRecorder(() => state.size, {onStart, onPart: file => files.push(file), onEnd})
  return {recorder, files, state, onStart, onEnd}
}

describe('screen recorder', () => {
  it('holds each frame until the next one, and the last one until the end', async() => {
    const {recorder, files, onStart, onEnd} = start()
    recorder.receive(key(2), 1000)
    recorder.receive(delta(), 1016.7)
    recorder.receive(delta(), 1033.4)
    recorder.receive(delta(), 9033.4)
    recorder.stop('user', 12000)

    expect(onStart).toHaveBeenCalledOnce()
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('user', 1)
    expect(files).toHaveLength(1)
    expect(files[0]!.type).toBe('video/mp4')
    const mp4 = await read(files[0]!)
    expect(mp4.durations).toEqual([17, 16, 8000, 2967])
    expect([mp4.duration, mp4.trackDuration, mp4.mediaDuration]).toEqual([11000, 11000, 11000])
  })

  it('does not let rounding add up', async() => {
    const {recorder, files} = start()
    recorder.receive(key(), 0)
    for (let i = 1; i < 6000; i++) {
      recorder.receive(delta(), i * 1000 / 60)
    }
    recorder.stop('user', 100000)
    const {durations} = await read(files[0]!)
    expect(durations).toHaveLength(6000)
    expect(durations.reduce((a, b) => a + b)).toBe(100000)
  })

  it('writes an index that points at the samples', async() => {
    const {recorder, files} = start()
    recorder.receive(key(2), 0)
    recorder.receive(delta(), 10)
    recorder.receive(key(), 20)
    recorder.stop('user', 30)
    const mp4 = await read(files[0]!)
    expect(mp4.types).not.toContain('mvex')
    expect(mp4.keys).toEqual([1, 3])
    expect(mp4.sizes).toEqual([7, 6, 7])
    expect(mp4.chunk).toEqual([1, 1, 3, 1])
    expect(mp4.data).toHaveLength(20)
    expect([mp4.width, mp4.height]).toEqual([360, 800])
    // Length-prefixed units, without the parameter sets.
    expect(mp4.firstSample).toEqual([0, 0, 0, 3, ...IDR])
  })

  it('gives frames that arrive together increasing times', async() => {
    const {recorder, files} = start()
    recorder.receive(key(), 50)
    recorder.receive(delta(), 50)
    recorder.receive(delta(), 50)
    recorder.stop('user', 50)
    expect((await read(files[0]!)).durations).toEqual([1, 1, 1])
  })

  it('starts on a keyframe', async() => {
    const {recorder, files, onStart} = start()
    recorder.receive(delta(), 0)
    expect(onStart).not.toHaveBeenCalled()
    recorder.receive(key(), 5000)
    recorder.stop('user', 6000)
    expect((await read(files[0]!)).durations).toEqual([1000])
  })

  it('goes on in the same file when the encoder restarts with the same picture', async() => {
    const {recorder, files} = start()
    recorder.receive(key(2), 0)
    recorder.receive(key(2), 500)
    recorder.stop('user', 1000)
    expect(files).toHaveLength(1)
    expect((await read(files[0]!)).keys).toEqual([1, 2])
  })

  it('starts a new file without a gap when the picture changes its shape', async() => {
    const {recorder, files, state, onStart, onEnd} = start()
    recorder.receive(key(2), 0)
    recorder.receive(delta(), 100)
    state.size = {width: 800, height: 360}
    recorder.receive(key(2, OTHER_SPS), 3000)
    recorder.receive(delta(), 3100)
    recorder.stop('user', 5000)
    expect(onStart).toHaveBeenCalledOnce()
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('user', 2)
    const [first, second] = await Promise.all(files.map(read))
    expect(first).toMatchObject({duration: 3000, width: 360, height: 800, durations: [100, 2900]})
    expect(second).toMatchObject({duration: 2000, width: 800, height: 360, durations: [100, 1900]})
  })

  it('saves nothing when no frame came', () => {
    const {recorder, files, onEnd} = start()
    recorder.stop('user', 100)
    expect(files).toHaveLength(0)
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('user', 0)
  })

  it('ends once, and ignores later frames', () => {
    const {recorder, files, onEnd} = start()
    recorder.receive(key(), 0)
    recorder.stop('interrupted', 100)
    recorder.receive(key(), 200)
    recorder.stop('user', 300)
    expect(files).toHaveLength(1)
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('interrupted', 1)
  })

  it('saves the file at the size limit', async() => {
    const {recorder, files, onEnd} = start()
    recorder.receive(key(), 0)
    // One unit just over a third of the limit.
    const big = new Uint8Array(Math.ceil(MAX_RECORDING_BYTES / 3) + 5).fill(0xff)
    big.set([1, 0, 0, 0, 1, 0x41])
    recorder.receive(big.buffer, 10)
    recorder.receive(big.buffer, 20)
    expect(onEnd).not.toHaveBeenCalled()
    recorder.receive(big.buffer, 30)
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('limit', 1)
    expect(files).toHaveLength(1)
    expect(files[0]!.size).toBeLessThan(MAX_RECORDING_BYTES + 1000)
  })

  it('indexes more frames than fit in one call', () => {
    const data = new Uint8Array(1)
    const samples = Array.from({length: 300_000}, (_, i) => ({data, time: i * 10 + i % 2, key: i % 100 === 0}))
    const sets = {sps: Uint8Array.from(SPS), pps: Uint8Array.from(PPS)}
    expect(() => mp4File({width: 2, height: 2, ...sets}, samples, 3_000_000)).not.toThrow()
  })
})
