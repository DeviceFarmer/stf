import {ascii, box, movieBox, parameterSets, sameBytes, sampleUnits, splitAnnexB, u32, u32List
  , type Bytes, type H264Track} from './screen-h264-mp4'

// Records the Android H.264 screen as it arrives into MP4 files with a normal
// index, so that players can seek in them. A still screen sends no frames, so
// each frame lasts until the next one arrives.

// Milliseconds: 32-bit durations then last for weeks.
const TIMESCALE = 1000
// The recording is kept in memory. This is about 10 minutes of constant motion
// at the default bit rate, and much more of a screen that is often still.
export const MAX_RECORDING_BYTES = 300 * 1024 * 1024
const KIND_DELTA = 1

export type RecordingEnd = 'user' | 'limit' | 'interrupted'

export interface RecordingCallbacks {
  // The first frame was recorded.
  onStart: () => void
  // One file. A change of the picture's shape, as in a rotation, starts another one.
  onPart: (file: Blob, part: number) => void
  onEnd: (reason: RecordingEnd, parts: number) => void
}

export interface ScreenRecorder {
  // A binary message of the screen stream: the frame kind, then Annex B.
  receive: (data: ArrayBuffer, now: number) => void
  stop: (reason: RecordingEnd, now: number) => void
}

export interface Mp4Sample {
  data: Bytes
  // milliseconds since the start of the file
  time: number
  key: boolean
}

// `end` is when the last sample stops, in milliseconds since the start of the file.
export function mp4File(track: H264Track, samples: Mp4Sample[], end: number): Blob {
  const durations: number[] = []
  let runs = 0
  samples.forEach(({time}, i) => {
    const duration = (samples[i + 1]?.time ?? end) - time
    if (runs && durations[runs * 2 - 1] === duration) {
      durations[runs * 2 - 2]! += 1
    }
    else {
      durations.push(1, duration)
      runs += 1
    }
  })
  const keys = samples.flatMap(({key}, i) => key ? [i + 1] : [])
  const size = samples.reduce((total, {data}) => total + data.byteLength, 0)
  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isomiso2avc1mp41'))
  // All samples are one chunk. Its offset does not change the size of moov.
  const moov = (offset: number) => movieBox(track, TIMESCALE, end, [
    box('stts', u32(0, runs), u32List(durations))
  , box('stss', u32(0, keys.length), u32List(keys))
  , box('stsc', u32(0, 1, 1, samples.length, 1))
  , box('stsz', u32(0, 0, samples.length), u32List(samples.map(({data}) => data.byteLength)))
  , box('stco', u32(0, 1, offset))
  ])
  const offset = ftyp.byteLength + moov(0).byteLength + 8
  return new Blob([ftyp, moov(offset), u32(size + 8), ascii('mdat'), ...samples.map(({data}) => data)]
    , {type: 'video/mp4'})
}

export function createScreenRecorder(getSize: () => {width: number, height: number} | null
  , callbacks: RecordingCallbacks): ScreenRecorder {
  let track: H264Track | null = null
  let samples: Mp4Sample[] = []
  let bytes = 0
  let startedAt = 0
  let parts = 0
  let ended = false

  // Later than the previous sample even if both came at once.
  function timeAt(now: number) {
    return Math.max((samples.at(-1)?.time ?? -1) + 1, Math.round(now - startedAt))
  }

  function finishPart(now: number) {
    if (track && samples.length) {
      const file = mp4File(track, samples, timeAt(now))
      samples = []
      bytes = 0
      parts += 1
      callbacks.onPart(file, parts)
    }
    track = null
  }

  function stop(reason: RecordingEnd, now: number) {
    if (!ended) {
      ended = true
      finishPart(now)
      callbacks.onEnd(reason, parts)
    }
  }

  function receive(message: ArrayBuffer, now: number) {
    if (ended || message.byteLength < 2) {
      return
    }
    const frame = new Uint8Array(message)
    const key = frame[0] !== KIND_DELTA
    if (!key && !track) {
      return
    }
    const units = splitAnnexB(frame.subarray(1))
    const sets = key ? parameterSets(units) : null
    // A reset of the encoder for another viewer repeats the same parameter sets.
    if (sets && !(track && sameBytes(track.sps, sets.sps) && sameBytes(track.pps, sets.pps))) {
      finishPart(now)
      const size = getSize()
      if (!size) {
        return
      }
      const first = parts === 0
      track = {...size, sps: sets.sps.slice(), pps: sets.pps.slice()}
      startedAt = now
      if (first) {
        callbacks.onStart()
      }
    }
    const nals = sampleUnits(units)
    if (!track || !nals.length) {
      return
    }
    const length = nals.reduce((total, unit) => total + 4 + unit.length, 0)
    if (bytes + length > MAX_RECORDING_BYTES) {
      stop('limit', now)
      return
    }
    const data = new Uint8Array(length)
    const view = new DataView(data.buffer)
    let offset = 0
    for (const unit of nals) {
      view.setUint32(offset, unit.length)
      data.set(unit, offset + 4)
      offset += 4 + unit.length
    }
    samples.push({data, time: timeAt(now), key})
    bytes += length
  }

  return {receive, stop}
}
