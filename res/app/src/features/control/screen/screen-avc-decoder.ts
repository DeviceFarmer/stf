import {readAvcDecoderConfig, readAvcFragment, readAvcTimescale} from './screen-avc-mp4'
import {startAvcScreen} from './screen-avc'

const MAX_DECODE_QUEUE = 16
const MAX_REPLAY_FRAGMENTS = 12
const MAX_REPLAY_BYTES = 1024 * 1024
const FIRST_FRAME_TIMEOUT_MS = 8000
const STALLED_TIMEOUT_MS = 3500
const SYNC_TIMEOUT_MS = 18000

interface PlaybackCallbacks {
  onFrame: (frame: HTMLVideoElement | VideoFrame) => void
  onError: () => void
}

export function startAvcPlayback(
  codec: string, delivery: 'realtime' | 'all', callbacks: PlaybackCallbacks
) {
  if (delivery === 'all' || typeof VideoDecoder !== 'function' ||
    typeof EncodedVideoChunk !== 'function') {
    return startAvcScreen(codec, delivery, callbacks)
  }

  let decoder: VideoDecoder | null = null
  let mse: ReturnType<typeof startAvcScreen> = null
  let init: ArrayBuffer | null = null
  let timescale: number | undefined
  let replay: ArrayBuffer[] = []
  let replayBytes = 0
  let closed = false
  let waitingForSync = false
  let packetsSinceFrame = 0
  let deadline: ReturnType<typeof setTimeout> | undefined = setTimeout(switchToMse, FIRST_FRAME_TIMEOUT_MS)

  function stopDecoder() {
    if (decoder && decoder.state !== 'closed') {
      decoder.close()
    }
    decoder = null
  }

  function close() {
    closed = true
    clearTimeout(deadline)
    stopDecoder()
    mse?.close()
    replay = []
    init = null
  }

  function fail() {
    if (!closed) {
      close()
      callbacks.onError()
    }
  }

  function startMse(fragments: ArrayBuffer[]) {
    clearTimeout(deadline)
    mse = startAvcScreen(codec, 'realtime', callbacks)
    if (!mse || !init) {
      fail()
      return
    }
    mse.receive(init)
    fragments.forEach(fragment => mse?.receive(fragment))
    replay = []
  }

  function switchToMse() {
    if (closed || mse || waitingForSync) {
      return
    }
    stopDecoder()
    clearTimeout(deadline)
    if (!init) {
      fail()
    }
    else if (!timescale || replay.length) {
      startMse(replay)
    }
    else {
      waitingForSync = true
      deadline = setTimeout(fail, SYNC_TIMEOUT_MS)
    }
  }

  function configure(data: ArrayBuffer) {
    init = data
    timescale = readAvcTimescale(data)
    const description = readAvcDecoderConfig(data)
    if (!timescale || !description) {
      startMse([])
      return
    }
    try {
      const active = new VideoDecoder({
        output: frame => {
          try {
            if (!closed && decoder === active) {
              clearTimeout(deadline)
              deadline = undefined
              packetsSinceFrame = 0
              callbacks.onFrame(frame)
            }
          }
          catch {
            switchToMse()
          }
          finally {
            frame.close()
          }
        }
      , error: switchToMse
      })
      decoder = active
      active.configure({codec, description, optimizeForLatency: true})
    }
    catch {
      startMse([])
      stopDecoder()
    }
  }

  function receive(data: ArrayBuffer) {
    if (closed) {
      return
    }
    if (mse) {
      mse.receive(data)
      return
    }
    if (!init) {
      configure(data)
      return
    }
    const sample = timescale && readAvcFragment(data, timescale)
    if (!sample) {
      switchToMse()
      return
    }
    if (waitingForSync) {
      if (sample.key) {
        startMse([data])
      }
      return
    }
    // Keep a small restart window beginning at a sync sample so a decoder
    // startup error can switch to MSE without waiting for the next keyframe.
    if (sample.key) {
      replay = []
      replayBytes = 0
    }
    if (sample.key || replay.length) {
      if (replay.length < MAX_REPLAY_FRAGMENTS && replayBytes + data.byteLength <= MAX_REPLAY_BYTES) {
        replay.push(data)
        replayBytes += data.byteLength
      }
      else {
        replay = []
      }
    }
    try {
      if (!decoder || decoder.decodeQueueSize >= MAX_DECODE_QUEUE) {
        switchToMse()
        return
      }
      decoder.decode(new EncodedVideoChunk({
        type: sample.key ? 'key' : 'delta'
      , timestamp: Math.round(sample.time * 1_000_000)
      , data: sample.data
      }))
      if (++packetsSinceFrame >= 3 && deadline === undefined) {
        deadline = setTimeout(switchToMse, STALLED_TIMEOUT_MS)
      }
    }
    catch {
      switchToMse()
    }
  }

  return {receive, close}
}
