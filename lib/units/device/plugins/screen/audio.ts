import crypto from 'crypto'
import type {Duplex} from 'stream'

import split from 'split'

import type {ScrcpyResource} from '../../../../types/device.js'
import {withTimeout} from '../../../../util/timeout.js'
import {ScrcpyVideoParser} from './h264/protocol.js'
import {
  SCRCPY_VERSION
, connectServer
, discard
, killServer
, type ServerDeps
} from './util/scrcpy-server.js'

// Android 11 can do it too, but only unlocked, and scrcpy has to take the focus from the app for it
export const AUDIO_MIN_SDK = 31
const START_TIMEOUT = 10000
const LAUNCH_END_TIMEOUT = 5000
// A listener confirms every 10th packet. One that is this many behind (1 s) gets no more until
// it catches up, so that no delay builds up in the buffers on the way to it.
const MAX_UNCONFIRMED = 50
// One that stays that far behind for this long is gone, although its connection may not have ended yet
const GONE_AFTER = 15000
export const PACKETS_PER_ACK = 10

// Opus needs about 0.13 Mbit/s and raw PCM (48 kHz, stereo, 16-bit) 1.5 Mbit/s
export type AudioCodec = 'opus' | 'raw'

export interface AudioListener {
  // what the browser can play: every browser plays raw, not every one Opus
  codec: AudioCodec
  start(codec: AudioCodec): void
  packet(data: Buffer): void
  unavailable(): void
}

export interface AudioDeps extends ServerDeps {
  jar: ScrcpyResource
  sdk: number
  // --device-audio
  enabled: boolean
}

export type DeviceAudio = ReturnType<typeof createDeviceAudio>

interface CaptureEvents {
  start(): void
  packet(data: Buffer): void
  // it failed; stop() has to be called all the same
  end(reason: string): void
}

// One scrcpy-server that captures nothing but sound. It is apart from the one of the screen, so
// that it runs only while somebody listens, also with minicap, and cannot disturb the screen.
function startCapture(deps: AudioDeps, codec: AudioCodec, events: CaptureEvents) {
  const {adb, serial, jar, log} = deps
  const scid = crypto.randomInt(0, 0x80000000).toString(16).padStart(8, '0')
  let done = false
  let shell: Duplex | null = null
  let socket: Duplex | null = null

  function end(reason: string) {
    if (!done) {
      done = true
      clearTimeout(watchdog)
      events.end(reason)
    }
  }
  const watchdog = setTimeout(() => end(`no sound within ${START_TIMEOUT / 1000} s`), START_TIMEOUT)

  function read(audio: Duplex) {
    const parser = new ScrcpyVideoParser()
    let dummy = true
    parser.on('codec', () => {
      clearTimeout(watchdog)
      events.start()
    })
    parser.on('packet', ({config, data}) => {
      if (!done && !config) {
        events.packet(data)
      }
    })
    parser.on('error', err => end(err.message))
    audio.on('data', (chunk: Buffer) => {
      if (!done) {
        parser.push(dummy ? chunk.subarray(1) : chunk)
        dummy = false
      }
    })
    audio.on('end', () => end('socket ended'))
    audio.on('close', () => end('socket closed'))
    audio.on('error', err => end(`socket error: ${err.message}`))
  }

  const launched = (async() => {
    await jar.ensure?.()
    if (done) {
      return
    }
    // audio_source=output, the default, is what apps play as media. Calls, ringtones and alarms
    // are not in it. The other source, playback, can leave the speaker on, but has VoIP calls.
    shell = await adb.shell(serial, `CLASSPATH=${jar.path} app_process / ` +
      `com.genymobile.scrcpy.Server ${SCRCPY_VERSION} scid=${scid} log_level=info ` +
      'tunnel_forward=true video=false control=false cleanup=false send_device_meta=false ' +
      `audio_codec=${codec}`)
    shell.on('error', err => log.debug('Sound capture output error: %s', err.message))
    shell.pipe(split()).on('data', (line: string) => {
      if (line.trim()) {
        log.debug('Sound capture says: "%s"', line.trim())
      }
    })
    if (done) {
      // stop() may have looked for this server before there was one
      discard(shell)
      await killServer(deps, scid)
      return
    }
    socket = await connectServer(deps, scid, () => done)
    if (done) {
      discard(socket)
      return
    }
    read(socket)
  })().catch(err => end(err.message))

  return {
    codec
  , async stop() {
      done = true
      clearTimeout(watchdog)
      discard(socket)
      discard(shell)
      await killServer(deps, scid)
      // A start that is still under way cleans up after itself
      await withTimeout(launched, LAUNCH_END_TIMEOUT).catch(() => {})
    }
  }
}

/**
 * Shares one capture between everybody who listens to a device, and stops it after the last one.
 * Its codec is Opus, or raw if a listener cannot play Opus.
 */
export function createDeviceAudio(deps: AudioDeps) {
  const {log, jar, sdk, enabled} = deps
  const listeners = new Map<string, AudioListener & {unconfirmed: number; stuckSince: number}>()
  let capture: {codec: AudioCodec; started: boolean; stop(): Promise<void>} | null = null
  let stopping: Promise<void> | null = null

  function wantedCodec(): AudioCodec | null {
    if (!listeners.size) {
      return null
    }
    // Going back to Opus would interrupt the others
    if (capture?.codec === 'raw') {
      return 'raw'
    }
    return [...listeners.values()].some(({codec}) => codec === 'raw') ? 'raw' : 'opus'
  }

  function stopCapture() {
    const stopped = capture!
    capture = null
    stopping = stopped.stop()
      .catch(err => log.warn('Unable to stop the sound capture: %s', err.message))
      .then(() => {
        stopping = null
        update()
      })
  }

  // Two captures must not overlap, so the next one waits until the last one is gone
  function update() {
    const codec = wantedCodec()
    if (stopping || codec === (capture?.codec ?? null)) {
      return
    }
    if (capture) {
      log.info('Stopping the sound capture')
      stopCapture()
      return
    }
    log.info('Starting the sound capture (%s)', codec)
    const current = capture = Object.assign(startCapture(deps, codec!, {
      start() {
        current.started = true
        listeners.forEach(listener => listener.start(codec!))
      }
    , packet(data) {
        listeners.forEach((listener, id) => {
          if (listener.unconfirmed < MAX_UNCONFIRMED) {
            if (++listener.unconfirmed === MAX_UNCONFIRMED) {
              listener.stuckSince = Date.now()
            }
            listener.packet(data)
          }
          else if (Date.now() - listener.stuckSince > GONE_AFTER) {
            log.info('A listener stopped confirming the sound')
            leave(id)
            listener.unavailable()
          }
        })
      }
    , end(reason) {
        // Nobody is left: whoever still wants to listen turns the sound on again
        log.warn('Sound capture failed: %s', reason)
        const failed = [...listeners.values()]
        listeners.clear()
        if (capture === current) {
          stopCapture()
        }
        failed.forEach(listener => listener.unavailable())
      }
    }), {started: false})
  }

  function leave(id: string) {
    if (listeners.delete(id)) {
      update()
    }
  }

  return {
    available() {
      return enabled && jar.available && sdk >= AUDIO_MIN_SDK
    }
  , join(id: string, listener: AudioListener) {
      if (!this.available()) {
        listener.unavailable()
        return
      }
      listeners.set(id, Object.assign(listener, {unconfirmed: 0, stuckSince: 0}))
      update()
      if (capture?.started) {
        listener.start(capture.codec)
      }
    }
  , confirm(id: string) {
      const listener = listeners.get(id)
      if (listener) {
        listener.unconfirmed = Math.max(0, listener.unconfirmed - PACKETS_PER_ACK)
      }
    }
  , leave
  , async stop() {
      listeners.clear()
      update()
      await stopping
    }
  }
}
