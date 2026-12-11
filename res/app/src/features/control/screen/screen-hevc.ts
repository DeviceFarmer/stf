const MAX_DECODE_QUEUE = 6
const MAX_DECODER_RECOVERIES = 2
const FIRST_FRAME_TIMEOUT_MS = 6000
const FRAME_TIMEOUT_MS = 15000
const KEYFRAME_RETRY_MS = 1100

export function supportsHevcScreen(): boolean {
  return typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function'
}

let androidH264Support: {decoder: typeof VideoDecoder; supported: Promise<boolean>} | null = null

export function supportsAndroidH264(): Promise<boolean> {
  if (!supportsHevcScreen()) {
    return Promise.resolve(false)
  }
  // Cached per decoder implementation.
  if (androidH264Support?.decoder !== VideoDecoder) {
    androidH264Support = {
      decoder: VideoDecoder
    , supported: Promise.resolve()
        .then(() => VideoDecoder.isConfigSupported({codec: 'avc1.640028', optimizeForLatency: true}))
        .then(support => support.supported === true, () => false)
    }
  }
  return androidH264Support.supported
}

export function startHevcScreen(header: string, callbacks: {
  onFrame: (frame: VideoFrame) => void
  onKeyframe: () => void
  onError: (reason: 'unsupported' | 'unavailable') => void
}, options: {
  // Android H.264 sends no frames while the screen is static.
  idleTimeout?: boolean
} = {}): {receive: (data: ArrayBuffer) => void; close: () => void} {
  const idleTimeout = options.idleTimeout !== false
  let decoder: VideoDecoder | null = null
  let config: VideoDecoderConfig | null = null
  let closed = false
  let waitingForKey = true
  let buffered: Uint8Array<ArrayBuffer>[] = []
  let submitted = 0
  let timestamp = 0
  let firstValidTimestamp = 0
  let recoveryAttempts = 0
  let lastRecovery = -Infinity
  let keyframeRetry: ReturnType<typeof setTimeout> | undefined
  let watchdog = setTimeout(unavailable, FIRST_FRAME_TIMEOUT_MS)
  // Armed by a decoder reset, cleared by the next frame: without the idle
  // timeout nothing else notices a decoder that stopped producing output.
  let resetWatchdog: ReturnType<typeof setTimeout> | undefined

  function closeDecoder() {
    const active = decoder
    decoder = null
    if (active && active.state !== 'closed') {
      active.close()
    }
  }

  function close() {
    closed = true
    clearTimeout(watchdog)
    clearTimeout(resetWatchdog)
    clearTimeout(keyframeRetry)
    buffered = []
    closeDecoder()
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

  function output(frame: VideoFrame) {
    try {
      if (!closed && frame.timestamp >= firstValidTimestamp) {
        submitted -= 1
        clearTimeout(watchdog)
        clearTimeout(resetWatchdog)
        resetWatchdog = undefined
        if (idleTimeout) {
          watchdog = setTimeout(unavailable, FRAME_TIMEOUT_MS)
        }
        callbacks.onFrame(frame)
      }
    }
    catch {
      unavailable()
    }
    finally {
      frame.close()
    }
  }

  function configureDecoder(decoderConfig: VideoDecoderConfig) {
    const active = new VideoDecoder({
      output: frame => {
        if (decoder === active) {
          output(frame)
        }
        else {
          frame.close()
        }
      }
      , error: () => {
        if (decoder === active) {
          recoverDecoder(decoderConfig)
        }
      }
    })
    decoder = active
    active.configure(decoderConfig)
  }

  function requestKeyframe() {
    callbacks.onKeyframe()
    // The provider may have rate-limited the first request.
    clearTimeout(keyframeRetry)
    keyframeRetry = setTimeout(() => {
      if (waitingForKey) {
        callbacks.onKeyframe()
      }
    }, KEYFRAME_RETRY_MS)
  }

  function recoverDecoder(decoderConfig: VideoDecoderConfig) {
    const now = performance.now()
    if (now - lastRecovery >= FRAME_TIMEOUT_MS) {
      recoveryAttempts = 0
    }
    if (recoveryAttempts >= MAX_DECODER_RECOVERIES) {
      unavailable()
      return
    }

    // A decode error closes the decoder. Start with a fresh keyframe and
    // keep the stream and input session active while video resynchronizes.
    recoveryAttempts += 1
    lastRecovery = now
    waitingForKey = true
    submitted = 0
    firstValidTimestamp = timestamp + 1
    clearTimeout(watchdog)
    watchdog = setTimeout(unavailable, FIRST_FRAME_TIMEOUT_MS)
    try {
      closeDecoder()
      configureDecoder(decoderConfig)
      requestKeyframe()
    }
    catch {
      unavailable()
    }
  }

  function decode(frame: Uint8Array<ArrayBuffer>) {
    if (!decoder || !config || closed) {
      return
    }
    const key = frame[0] !== 1
    if (waitingForKey && !key) {
      return
    }
    try {
      if ((frame[0] === 2 && !waitingForKey) ||
        Math.max(submitted, decoder.decodeQueueSize) >= MAX_DECODE_QUEUE) {
        // Deltas after a drop cannot be decoded against the old reference frames.
        decoder.reset()
        decoder.configure(config)
        resetWatchdog ??= setTimeout(unavailable, FRAME_TIMEOUT_MS)
        submitted = 0
        firstValidTimestamp = timestamp + 1
        if (!key) {
          waitingForKey = true
          requestKeyframe()
          return
        }
      }
      if (waitingForKey) {
        clearTimeout(keyframeRetry)
        waitingForKey = false
      }
      timestamp = Math.max(timestamp + 1, Math.round(performance.now() * 1000))
      decoder.decode(new EncodedVideoChunk({
        type: key ? 'key' : 'delta', timestamp, data: frame.subarray(1)
      }))
      submitted += 1
    }
    catch {
      recoverDecoder(config)
    }
  }

  function receive(data: ArrayBuffer) {
    if (closed || data.byteLength < 2) {
      return
    }
    const frame = new Uint8Array(data)
    const kind = frame[0]
    if (kind !== 0 && kind !== 1 && kind !== 2) {
      return
    }
    if (decoder) {
      decode(frame)
    }
    else if (kind !== 1) {
      buffered = [frame]
    }
    else if (buffered.length) {
      if (buffered.length < MAX_DECODE_QUEUE) {
        buffered.push(frame)
      }
      else {
        buffered = []
      }
    }
  }

  Promise.resolve().then(async() => {
    if (closed) {
      return
    }
    const {codec, description} = JSON.parse(header) as {codec?: unknown; description?: unknown}
    // An avc1 stream without a description carries its parameter sets in Annex B.
    const annexB = typeof codec === 'string' && /^avc1\./.test(codec) && typeof description === 'undefined'
    if (typeof codec !== 'string' || !/^(hev1|hvc1|avc1)\./.test(codec) || (!annexB &&
      (typeof description !== 'string' || !description || description.length > 4096))) {
      unavailable()
      return
    }
    config = annexB ? {codec, optimizeForLatency: true} : {codec
      , description: Uint8Array.from(atob(description as string), byte => byte.charCodeAt(0))
      , optimizeForLatency: true}
    const support = await VideoDecoder.isConfigSupported(config)
    if (closed) {
      return
    }
    if (!support.supported) {
      fail('unsupported')
      return
    }
    configureDecoder(config)
    const initial = buffered
    buffered = []
    if (initial.length) {
      initial.forEach(decode)
    }
    else {
      requestKeyframe()
    }
  }).catch(unavailable)

  return {receive, close}
}
