import {readAvcFragment, readAvcTimescale} from './screen-avc-mp4'

const MAX_PENDING_BYTES = 4 * 1024 * 1024
const MAX_PENDING_SEGMENTS = 120
const FIRST_FRAME_TIMEOUT_MS = 8000
const STALLED_PLAYBACK_TIMEOUT_MS = 3500
const STALLED_PLAYBACK_SEGMENTS = 3
const LIVE_DELAY_SECONDS = 0.12
const CATCH_UP_LAG_SECONDS = 0.22
const SEEK_LAG_SECONDS = 0.55
const CATCH_UP_PLAYBACK_RATE = 1.35
const KEEP_SECONDS = 5
const MAX_BUFFERED_AHEAD_SECONDS = 12

function mimeType(codec: string) {
  return `video/mp4; codecs="${codec}"`
}

export function supportsAvcScreen(codec = 'avc1.42c029'): boolean {
  return /^avc1\.[a-f\d]{6}$/i.test(codec) &&
    typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(mimeType(codec))
}

export function startAvcScreen(codec: string, delivery: 'realtime' | 'all', callbacks: {
  onFrame: (video: HTMLVideoElement) => void
  onError: () => void
}) {
  if (!supportsAvcScreen(codec)) {
    return null
  }
  const source = new MediaSource()
  const url = URL.createObjectURL(source)
  const video = document.createElement('video')
  const frameCallbacks = typeof video.requestVideoFrameCallback === 'function'
  const listeners = new AbortController()
  const events = {signal: listeners.signal}
  const pending: ArrayBuffer[] = []
  const keyframes: number[] = []
  let timescale: number | undefined
  let pendingBytes = 0
  let buffer: SourceBuffer | null = null
  let closed = false
  let playing = false
  let frame = 0
  let lastTime = -1
  let receivedSinceDraw = 0
  let stallDeadline: ReturnType<typeof setTimeout> | null = null
  const deadline = setTimeout(fail, FIRST_FRAME_TIMEOUT_MS)

  function clearStallDeadline() {
    if (stallDeadline !== null) {
      clearTimeout(stallDeadline)
      stallDeadline = null
    }
    receivedSinceDraw = 0
  }

  function close() {
    if (closed) {
      return
    }
    closed = true
    listeners.abort()
    clearTimeout(deadline)
    clearStallDeadline()
    if (frameCallbacks) {
      video.cancelVideoFrameCallback(frame)
    }
    else {
      cancelAnimationFrame(frame)
    }
    pending.length = 0
    pendingBytes = 0
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
    buffer = null
  }

  function fail() {
    if (!closed) {
      close()
      callbacks.onError()
    }
  }

  function scheduleFrame() {
    frame = frameCallbacks ? video.requestVideoFrameCallback(draw) : requestAnimationFrame(draw)
  }

  function followLiveEdge(start: number, end: number) {
    if (video.seeking) {
      return
    }
    const lag = end - video.currentTime
    if (playing && lag > SEEK_LAG_SECONDS) {
      video.currentTime = Math.max(start, end - LIVE_DELAY_SECONDS)
      video.playbackRate = 1
    }
    else if (video.currentTime < start) {
      video.currentTime = start
      video.playbackRate = 1
    }
    else {
      const rate = lag > CATCH_UP_LAG_SECONDS ? CATCH_UP_PLAYBACK_RATE : 1
      if (video.playbackRate !== rate) {
        video.playbackRate = rate
      }
    }
  }

  function draw() {
    if (closed) {
      return
    }
    try {
      if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        video.videoWidth > 0 && (frameCallbacks || video.currentTime !== lastTime)) {
        lastTime = video.currentTime
        clearTimeout(deadline)
        clearStallDeadline()
        callbacks.onFrame(video)
      }
      if (!closed) {
        scheduleFrame()
      }
    }
    catch {
      fail()
    }
  }

  function append() {
    if (!buffer || buffer.updating || closed) {
      return
    }
    try {
      if (buffer.buffered.length) {
        const index = buffer.buffered.length - 1
        const start = buffer.buffered.start(index)
        const end = buffer.buffered.end(index)
        if (delivery === 'all' && !playing) {
          video.currentTime = start
        }
        else if (delivery === 'realtime') {
          followLiveEdge(start, end)
        }
        if (end - Math.max(start, video.currentTime) > MAX_BUFFERED_AHEAD_SECONDS) {
          fail()
          return
        }
        if (!playing) {
          playing = true
          video.play().catch(fail)
          scheduleFrame()
        }

        const cutoff = video.currentTime - KEEP_SECONDS
        let safeKeyframe: number | undefined
        while (keyframes[0] !== undefined && keyframes[0] <= cutoff) {
          safeKeyframe = keyframes.shift()
        }
        // MSE also removes frames that depend on the removed frames. Keep
        // the next independently decodable frame and its dependencies.
        if (safeKeyframe !== undefined && safeKeyframe > buffer.buffered.start(0) + 1) {
          buffer.remove(0, safeKeyframe - 0.002)
          return
        }
      }
      const segment = pending.shift()
      if (segment) {
        pendingBytes -= segment.byteLength
        if (timescale === undefined) {
          timescale = readAvcTimescale(segment)
        }
        else {
          const sample = readAvcFragment(segment, timescale)
          if (sample?.key) {
            keyframes.push(sample.time)
          }
        }
        buffer.appendBuffer(segment)
      }
    }
    catch {
      fail()
    }
  }

  function receive(data: ArrayBuffer) {
    if (closed) {
      return
    }
    if (!data.byteLength || pending.length >= MAX_PENDING_SEGMENTS ||
      pendingBytes + data.byteLength > MAX_PENDING_BYTES) {
      fail()
      return
    }
    pending.push(data)
    pendingBytes += data.byteLength
    // An idle Android display can legitimately stop producing fragments.
    // Fall back only if media is arriving but the browser stops drawing it.
    if (++receivedSinceDraw >= STALLED_PLAYBACK_SEGMENTS && stallDeadline === null) {
      stallDeadline = setTimeout(fail, STALLED_PLAYBACK_TIMEOUT_MS)
    }
    append()
  }

  source.addEventListener('sourceopen', () => {
    try {
      buffer = source.addSourceBuffer(mimeType(codec))
      buffer.addEventListener('updateend', append, events)
      buffer.addEventListener('error', fail, events)
      append()
    }
    catch {
      fail()
    }
  }, {...events, once: true})
  source.addEventListener('sourceclose', fail, events)
  video.addEventListener('error', fail, events)
  video.addEventListener('seeked', () => {
    if (delivery === 'realtime' && playing && buffer?.buffered.length) {
      const index = buffer.buffered.length - 1
      const end = buffer.buffered.end(index)
      // More media may have arrived while the browser was seeking.
      if (end - video.currentTime > SEEK_LAG_SECONDS) {
        followLiveEdge(buffer.buffered.start(index), end)
      }
    }
  }, events)
  video.muted = true
  video.playsInline = true
  video.src = url

  return {receive, close}
}
