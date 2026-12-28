const SAMPLE_RATE = 48000
const CHANNELS = 2
// Sound is played this long after it arrives, so that packets may come a little late.
const LEAD_S = 0.1
// More than this waiting to be played is a delay that would stay: drop sound until LEAD_S is left.
const MAX_QUEUED_S = 0.4
// The device unit skips a listener that is far behind with these. Same number as in
// lib/units/device/plugins/screen/audio.ts.
const PACKETS_PER_ACK = 10

export interface DeviceAudio {
  stop: () => void
}

interface DeviceAudioCallbacks {
  onPlaying: () => void
  // The connection ended, or `failed`: the device or the browser cannot do it.
  onEnd: (failed: boolean) => void
}

/** Plays buffers one after another, with a bounded delay. */
export function createAudioQueue(context: Pick<AudioContext, 'currentTime' | 'destination' | 'createBufferSource'>) {
  let nextAt = 0
  let dropping = false
  return (buffer: AudioBuffer) => {
    const now = context.currentTime
    if (nextAt <= now) {
      nextAt = now + LEAD_S
    }
    const queued = nextAt - now
    dropping = queued > (dropping ? LEAD_S : MAX_QUEUED_S)
    if (dropping) {
      return
    }
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    source.start(nextAt)
    nextAt += buffer.duration
  }
}

// AudioDecoder is missing on plain-HTTP pages in most browsers. Raw sound needs no decoder.
async function supportsOpus(): Promise<boolean> {
  try {
    return typeof AudioDecoder !== 'undefined' && (await AudioDecoder.isConfigSupported({
      codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: CHANNELS
    })).supported === true
  }
  catch {
    return false
  }
}

/**
 * Plays the media sound of an Android device. Has to be called in a click handler, or the browser
 * may keep it silent. It uses its own connection to the screen socket of the device, which has the
 * same access checks as the screen.
 */
export function startDeviceAudio(url: string, callbacks: DeviceAudioCallbacks): DeviceAudio {
  const context = new AudioContext({sampleRate: SAMPLE_RATE, latencyHint: 'interactive'})
  const play = createAudioQueue(context)
  const socket = new WebSocket(url)
  socket.binaryType = 'arraybuffer'
  let ended = false
  let codec: string | null = null
  let decoder: AudioDecoder | null = null
  let packets = 0
  let timestamp = 0

  function close() {
    ended = true
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close()
    closeDecoder()
    context.close().catch(() => undefined)
  }

  function end(failed: boolean) {
    if (!ended) {
      close()
      callbacks.onEnd(failed)
    }
  }

  function closeDecoder() {
    if (decoder && decoder.state !== 'closed') {
      decoder.close()
    }
    decoder = null
  }

  function openDecoder() {
    decoder = new AudioDecoder({
      output: data => {
        if (!ended) {
          const buffer = context.createBuffer(CHANNELS, data.numberOfFrames, data.sampleRate)
          for (let channel = 0; channel < CHANNELS; channel++) {
            data.copyTo(buffer.getChannelData(channel), {planeIndex: channel, format: 'f32-planar'})
          }
          play(buffer)
        }
        data.close()
      }
      , error: () => end(true)
    })
    decoder.configure({codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: CHANNELS})
  }

  function playRaw(data: ArrayBuffer) {
    const samples = new Int16Array(data, 0, Math.floor(data.byteLength / 4) * CHANNELS)
    if (!samples.length) {
      return
    }
    const buffer = context.createBuffer(CHANNELS, samples.length / CHANNELS, SAMPLE_RATE)
    for (let channel = 0; channel < CHANNELS; channel++) {
      const plane = buffer.getChannelData(channel)
      for (let i = 0; i < plane.length; i++) {
        plane[i] = samples[i * CHANNELS + channel]! / 32768
      }
    }
    play(buffer)
  }

  function receive(data: ArrayBuffer) {
    packets += 1
    if (packets % PACKETS_PER_ACK === 0) {
      socket.send('audio ack')
    }
    if (codec === 'raw') {
      playRaw(data)
    }
    else if (decoder?.state === 'configured') {
      decoder.decode(new EncodedAudioChunk({type: 'key', timestamp, data}))
      timestamp += 20000
    }
  }

  socket.onopen = async() => {
    const wanted = await supportsOpus() ? 'opus' : 'raw'
    if (!ended) {
      socket.send(`audio ${wanted}`)
    }
  }
  socket.onmessage = ({data}: MessageEvent) => {
    if (data instanceof ArrayBuffer) {
      receive(data)
    }
    else if (data === 'audio unavailable') {
      end(true)
    }
    else if (data === 'audio opus' || data === 'audio raw') {
      codec = data.slice('audio '.length)
      closeDecoder()
      if (codec === 'opus') {
        openDecoder()
      }
      callbacks.onPlaying()
    }
  }
  // A connection that never brought sound was refused, unless the device was just released (1008).
  socket.onclose = ({code}) => end(codec === null && code !== 1008)
  context.resume().catch(() => undefined)

  return {stop: close}
}
