import {H264Mp4Muxer} from './screen-h264-mp4'

// Plays the Android H.264 screen through Media Source Extensions where
// WebCodecs is missing, for example on a plain-HTTP page, which is not a
// secure context. Same wire format and callbacks as the WebCodecs path.
// The live-edge handling is adapted from DeviceFarmer/stf#1250.

const PROBE_CODEC = 'avc1.640028'
const FIRST_FRAME_TIMEOUT_MS = 6000
const STALL_TIMEOUT_MS = 3500
const STALL_FRAMES = 3
const KEYFRAME_RETRY_MS = 1100
const MAX_PENDING_BYTES = 8 * 1024 * 1024
// Playback speeds up a little when it falls behind the newest frame. Keyframes
// come only on demand or every 10 s, so a large lag asks for a keyframe and
// jumps to it instead of seeking into the middle of a group of pictures.
const CATCH_UP_LAG_S = 0.25
const CATCH_UP_RATE = 1.25
const JUMP_LAG_S = 1
const KEEP_S = 5

function mimeType(codec: string) {
  return `video/mp4; codecs="${codec}"`
}

export function supportsMseH264(): boolean {
  try {
    return typeof MediaSource === 'function' && MediaSource.isTypeSupported(mimeType(PROBE_CODEC))
  }
  catch {
    return false
  }
}

export function startMseH264Screen(header: string, callbacks: {
  onFrame: (video: HTMLVideoElement) => void
  onKeyframe: () => void
  onError: (reason: 'unsupported' | 'unavailable') => void
}): {receive: (data: ArrayBuffer) => void; close: () => void} {
  const video = document.createElement('video')
  const source = new MediaSource()
  const url = URL.createObjectURL(source)
  const listeners = new AbortController()
  const events = {signal: listeners.signal}
  const frameCallbacks = typeof video.requestVideoFrameCallback === 'function'
  const pending: Uint8Array<ArrayBuffer>[] = []
  // Decode times of appended keyframes, oldest first.
  const keyframes: number[] = []
  let muxer: H264Mp4Muxer | null = null
  let codec: string | null = null
  let buffer: SourceBuffer | null = null
  let pendingBytes = 0
  let closed = false
  let playing = false
  let waitingForKey = true
  let lastKeyRequest = -Infinity
  let jumpTarget: number | null = null
  let frame = 0
  let lastTime = -1
  let sinceDraw = 0
  let stall: ReturnType<typeof setTimeout> | undefined
  const firstFrame = setTimeout(unavailable, FIRST_FRAME_TIMEOUT_MS)

  function close() {
    if (closed) {
      return
    }
    closed = true
    listeners.abort()
    clearTimeout(firstFrame)
    clearTimeout(stall)
    if (frameCallbacks) {
      video.cancelVideoFrameCallback(frame)
    }
    else {
      cancelAnimationFrame(frame)
    }
    pending.length = 0
    buffer = null
    video.pause()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }

  function fail(reason: 'unsupported' | 'unavailable') {
    if (!closed) {
      close()
      callbacks.onError(reason)
    }
  }

  function unavailable() {
    fail('unavailable')
  }

  function requestKeyframe() {
    const now = performance.now()
    if (now - lastKeyRequest >= KEYFRAME_RETRY_MS) {
      lastKeyRequest = now
      callbacks.onKeyframe()
    }
  }

  function scheduleDraw() {
    frame = frameCallbacks ? video.requestVideoFrameCallback(draw) : requestAnimationFrame(draw)
  }

  function draw() {
    if (closed) {
      return
    }
    try {
      if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
        video.videoWidth > 0 && (frameCallbacks || video.currentTime !== lastTime)) {
        lastTime = video.currentTime
        clearTimeout(firstFrame)
        clearTimeout(stall)
        stall = undefined
        sinceDraw = 0
        callbacks.onFrame(video)
      }
      if (!closed) {
        scheduleDraw()
      }
    }
    catch {
      unavailable()
    }
  }

  function followLiveEdge(start: number, end: number) {
    if (video.seeking) {
      return
    }
    if (jumpTarget !== null && jumpTarget >= start && jumpTarget <= end) {
      video.currentTime = jumpTarget
      jumpTarget = null
      video.playbackRate = 1
      return
    }
    if (video.currentTime < start) {
      video.currentTime = start
      return
    }
    const lag = end - video.currentTime
    if (lag > JUMP_LAG_S) {
      let key: number | undefined
      for (const time of keyframes) {
        if (time > video.currentTime && time >= start && time <= end) {
          key = time
        }
      }
      if (key !== undefined && end - key < lag / 2) {
        video.currentTime = key
        video.playbackRate = 1
        return
      }
      // The next keyframe that arrives is where playback continues.
      jumpTarget = Infinity
      requestKeyframe()
    }
    const rate = lag > CATCH_UP_LAG_S ? CATCH_UP_RATE : 1
    if (video.playbackRate !== rate) {
      video.playbackRate = rate
    }
  }

  function trim(): boolean {
    if (!buffer || !buffer.buffered.length) {
      return false
    }
    const cutoff = video.currentTime - KEEP_S
    let safe: number | undefined
    while (keyframes.length > 1 && keyframes[1]! <= cutoff) {
      keyframes.shift()
      safe = keyframes[0]
    }
    // Removing up to a keyframe keeps every frame that later frames depend on.
    if (safe !== undefined && safe > buffer.buffered.start(0) + 0.5) {
      buffer.remove(0, safe - 0.001)
      return true
    }
    return false
  }

  function pump() {
    if (closed || !buffer || buffer.updating || source.readyState !== 'open') {
      return
    }
    try {
      if (buffer.buffered.length) {
        const last = buffer.buffered.length - 1
        followLiveEdge(buffer.buffered.start(last), buffer.buffered.end(last))
        if (!playing) {
          playing = true
          video.play().catch(unavailable)
          scheduleDraw()
        }
        if (trim()) {
          return
        }
      }
      const segment = pending.shift()
      if (segment) {
        pendingBytes -= segment.byteLength
        buffer.appendBuffer(segment)
      }
    }
    catch {
      unavailable()
    }
  }

  function enqueue(segment: Uint8Array<ArrayBuffer>) {
    pending.push(segment)
    pendingBytes += segment.byteLength
    if (pendingBytes > MAX_PENDING_BYTES) {
      unavailable()
    }
  }

  function openBuffer(type: string) {
    if (buffer || source.readyState !== 'open') {
      return
    }
    try {
      buffer = source.addSourceBuffer(type)
      buffer.mode = 'segments'
      buffer.addEventListener('updateend', pump, events)
      buffer.addEventListener('error', unavailable, events)
    }
    catch {
      fail('unsupported')
    }
  }

  function receive(data: ArrayBuffer) {
    if (closed || !muxer || data.byteLength < 2) {
      return
    }
    const bytes = new Uint8Array(data)
    const kind = bytes[0]
    if (kind !== 0 && kind !== 1 && kind !== 2) {
      return
    }
    const key = kind !== 1
    if (waitingForKey && !key) {
      requestKeyframe()
      return
    }
    try {
      const out = muxer.push(key, bytes.subarray(1), performance.now() * 1000)
      if (!out) {
        requestKeyframe()
        return
      }
      waitingForKey = false
      if (out.init) {
        if (codec !== null && codec !== out.init.codec) {
          buffer?.changeType(mimeType(out.init.codec))
        }
        else if (!MediaSource.isTypeSupported(mimeType(out.init.codec))) {
          fail('unsupported')
          return
        }
        codec = out.init.codec
        openBuffer(mimeType(codec))
        enqueue(out.init.data)
      }
      enqueue(out.fragment)
      if (key) {
        keyframes.push(out.time)
        if (jumpTarget === Infinity) {
          jumpTarget = out.time
        }
      }
      // An idle screen sends nothing, so only frames that arrive and are not
      // drawn count as a stall.
      if (++sinceDraw >= STALL_FRAMES && stall === undefined) {
        stall = setTimeout(unavailable, STALL_TIMEOUT_MS)
      }
      pump()
    }
    catch {
      unavailable()
    }
  }

  try {
    const {codec: headerCodec, width, height} = JSON.parse(header) as {
      codec?: unknown; width?: unknown; height?: unknown
    }
    if (typeof headerCodec !== 'string' || !/^avc1\./.test(headerCodec) ||
      !Number.isInteger(width) || !Number.isInteger(height) ||
      (width as number) < 2 || (height as number) < 2 || (width as number) > 65535 || (height as number) > 65535) {
      throw new Error('Invalid H.264 header')
    }
    muxer = new H264Mp4Muxer(width as number, height as number)
  }
  catch {
    Promise.resolve().then(unavailable)
    return {receive, close}
  }

  source.addEventListener('sourceopen', () => {
    if (codec) {
      openBuffer(mimeType(codec))
    }
    pump()
  }, {signal: listeners.signal, once: true})
  source.addEventListener('sourceclose', unavailable, events)
  video.addEventListener('error', unavailable, events)
  video.addEventListener('seeked', pump, events)
  video.muted = true
  video.playsInline = true
  video.src = url
  // Like the WebCodecs path, call back only after the caller has the session.
  Promise.resolve().then(() => {
    if (!closed && waitingForKey) {
      requestKeyframe()
    }
  })

  return {receive, close}
}
