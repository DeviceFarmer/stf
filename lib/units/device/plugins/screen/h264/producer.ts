import crypto from 'crypto'
import type {Duplex, Readable} from 'stream'

import EventEmitter from 'eventemitter3'
import split from 'split'

import type {ScrcpyResource} from '../../../../../types/device.js'
import {ScrcpyVideoParser, h264CodecString, RESET_VIDEO} from './protocol.js'
import {withNoReorderVui} from './sps.js'

export const SCRCPY_VERSION = '5.0.1'
const MIN_SDK = 21
const MAX_FAILURES = 3
// retry delay after the 1st/2nd failure; the 3rd makes H.264 unavailable
const BACKOFF = [1000, 5000, 30000]
const FIRST_FRAME_TIMEOUT = 6000
// viewers watching when the stream broke see a frozen picture: give the
// in-place retries this long to bring a frame back, then switch to minicap
const RECOVERY_TIMEOUT = 6000
const KEYFRAME_MIN_INTERVAL = 1000
// a reset brings a new session within a few 100 ms. The encoder of Android 6 to 7.1
// can hang on one instead, and scrcpy waits for it forever
const RESET_TIMEOUT = 3000
// packets of the old session can queue in front of the new one on a slow link
const RESET_MAX_TIMEOUT = 15000
const POWER_TIMEOUT = 2000
// the socket appears once app_process runs, which takes seconds on a cold
// API 21-23 device or a fresh jar: retry until the start watchdog ends it
const CONNECT_DELAY = 100
const CONNECT_MAX_DELAY = 500
const KILL_TIMEOUT = 5000

export type H264FrameKind = 0 | 1 | 2

export interface H264Header {
  codec: string
  width: number
  height: number
}

type Events = {
  header: (h: H264Header) => void
  frame: (kind: H264FrameKind, data: Buffer) => void
  unavailable: (reason: string) => void
  stop: () => void
}

interface ProducerAdb {
  shell(serial: string, command: string | string[]): PromiseLike<Duplex>
  openLocal(serial: string, path: string): PromiseLike<Duplex>
}

interface ProducerLog {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export interface H264ProducerDeps {
  adb: ProducerAdb
  serial: string
  jar: ScrcpyResource
  sdk: number
  bitRate: number
  maxFps: number
  // seconds between periodic keyframes; undefined keeps scrcpy's default (10 s)
  keyframeInterval?: number
  log: ProducerLog
}

// One scrcpy-server run. done is set once it failed or was stopped, so late
// callbacks of that run are ignored and never counted twice.
interface Attempt {
  scid: string
  shell: Duplex | null
  video: Duplex | null
  control: Duplex | null
  watchdog: ReturnType<typeof setTimeout> | null
  done: boolean
  // emitted a frame, so a failure from here on is a mid-stream one
  streaming: boolean
  // the first key of a session is on its way: at the start and after a reset
  keyDue: boolean
  // runs while the key of a later session is due: that session follows a reset,
  // from here or by scrcpy itself, for example when the screen rotates
  resetTimer: ReturnType<typeof setTimeout> | null
  // when packets of the old session no longer extend resetTimer
  resetDeadline: number
  // the screen was off when resetTimer last fired
  screenOff: boolean
}

// pkill is missing from the SDK 21-22 toolbox (exit 127): scan /proc there.
// The bracket keeps the pattern from matching this script's own command line.
export function killCommand(scid: string): string[] {
  const pattern = `scid=[${scid[0]}]${scid.slice(1)}`
  const script = `pkill -f '${pattern}'; [ $? != 127 ] || ` +
    'for p in /proc/[0-9]*; do ' +
    `case "$(cat $p/cmdline 2>/dev/null)" in *${pattern}*) kill \${p#/proc/};; esac; ` +
    'done'
  return ['sh', '-c', script]
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function drain(stream: Readable): Promise<void> {
  return new Promise(resolve => {
    stream.on('end', resolve)
    stream.on('close', resolve)
    stream.on('error', () => resolve())
    stream.resume()
  })
}

// Closes a stream we want nothing more from; a late error must not go
// unhandled and crash the process.
function discard(stream: Duplex | null) {
  if (!stream) {
    return
  }
  stream.on('error', () => {})
  stream.end()
  stream.destroy()
}

/**
 * Runs scrcpy-server on the device and emits its H.264 stream as frames:
 * kind 2 = first key of a session, 0 = other keys, 1 = deltas. Keys carry
 * the session's SPS/PPS in front so a fresh decoder can start on any key.
 */
export class H264Producer extends EventEmitter.EventEmitter<Events> {
  private failures = 0
  // resets in a row that brought no key: a restart clears failures, not these
  private failedResets = 0
  private attempt: Attempt | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null
  // when recoveryTimer fires (Date.now() based)
  private recoveryDeadline = 0
  private maxSize = 0
  private lastKeyframeAt = -Infinity
  // a request made inside the rate-limit window, sent when it ends
  private keyframeTimer: ReturnType<typeof setTimeout> | null = null
  // the recovery deadline of a restart that is still stopping: a newer
  // restart that supersedes it must not lose the bound
  private restartDeadline: number | null = null
  private stopping: Promise<void> | null = null
  // bumped by every stop(): a start() waiting for a teardown gives up when
  // another stop() came in meanwhile
  private generation = 0
  // kills started outside stop() (failures, give-ups, late servers): stop()
  // waits for them too, so a shutdown does not leave a server behind
  private readonly kills = new Set<Promise<void>>()

  constructor(private readonly deps: H264ProducerDeps) {
    super()
  }

  get available(): boolean {
    return this.unavailableReason() === null
  }

  async start(maxSize: number): Promise<void> {
    const reason = this.unavailableReason()
    if (reason) {
      this.emit('unavailable', reason)
      return
    }
    this.maxSize = maxSize
    if (this.stopping) {
      const generation = this.generation
      await this.stopping
      if (generation !== this.generation) {
        return
      }
    }
    // already launching or waiting to retry: resolves before it is connected
    if (this.attempt || this.retryTimer) {
      return
    }
    await this.launch()
  }

  async stop(): Promise<void> {
    this.generation++
    this.clearRecovery()
    this.clearKeyframeTimer()
    this.restartDeadline = null
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const attempt = this.attempt
    if (!attempt) {
      await Promise.all([this.stopping, ...this.kills])
      return
    }
    this.attempt = null
    const stopping = this.teardown(attempt).then(() => {
      if (this.stopping === stopping) {
        this.stopping = null
      }
      this.emit('stop')
    })
    this.stopping = stopping
    await Promise.all([stopping, ...this.kills])
  }

  private track(kill: Promise<void>): Promise<void> {
    this.kills.add(kill)
    kill.then(() => this.kills.delete(kill))
    return kill
  }

  async restart(maxSize: number): Promise<void> {
    // Viewers keep the last picture through a restart: bound it like a
    // mid-stream failure, and never beyond a deadline that is already running.
    let deadline: number | null = this.restartDeadline
    if (this.recoveryTimer) {
      deadline = this.recoveryDeadline
    }
    else if (deadline === null && this.attempt?.streaming) {
      deadline = Date.now() + RECOVERY_TIMEOUT
    }
    // stop() clears restartDeadline synchronously, before its first await
    const stopped = this.stop()
    this.restartDeadline = deadline
    const generation = this.generation
    await stopped
    if (generation !== this.generation) {
      // a newer restart took over and inherited the deadline, or a stop
      // dropped it
      return
    }
    this.restartDeadline = null
    if (deadline !== null) {
      this.armRecovery(Math.max(0, deadline - Date.now()), 'restart brought no frame')
    }
    await this.start(maxSize)
  }

  requestKeyframe(): void {
    const attempt = this.attempt
    const control = attempt?.control
    // Every viewer gets the key that is due. The browser asks before the first one
    // of a session if its decoder is ready by then, and a reset that early can hang
    // the encoder.
    if (!control || attempt.keyDue) {
      return
    }
    const now = Date.now()
    const wait = this.lastKeyframeAt + KEYFRAME_MIN_INTERVAL - now
    if (wait > 0) {
      // Not dropped: a viewer that just joined asks only once, and the
      // key the last request brought may have gone out before it joined.
      this.keyframeTimer ??= setTimeout(() => {
        this.keyframeTimer = null
        this.requestKeyframe()
      }, wait)
      return
    }
    this.clearKeyframeTimer()
    this.lastKeyframeAt = now
    this.expectKey(attempt)
    control.write(RESET_VIDEO)
  }

  private expectKey(attempt: Attempt) {
    attempt.keyDue = true
    attempt.screenOff = false
    attempt.resetDeadline = Date.now() + RESET_MAX_TIMEOUT
    this.armResetTimer(attempt)
  }

  private armResetTimer(attempt: Attempt) {
    this.clearResetTimer(attempt)
    const wait = Math.min(RESET_TIMEOUT, attempt.resetDeadline - Date.now())
    const timer = attempt.resetTimer = setTimeout(async() => {
      const off = await this.isScreenOff()
      // the key, another packet or a stop came in meanwhile
      if (attempt.done || attempt.resetTimer !== timer) {
        return
      }
      // A screen that is off may give the encoder nothing to encode (Android 16).
      // Once it is on again, the key gets the full time.
      if (off || attempt.screenOff) {
        this.expectKey(attempt)
        attempt.screenOff = off
        return
      }
      if (++this.failedResets >= MAX_FAILURES) {
        this.failures = MAX_FAILURES - 1
      }
      this.fail(attempt, `no keyframe within ${RESET_TIMEOUT / 1000} s of a reset`)
    }, Math.max(0, wait))
  }

  // false if the device does not say
  private async isScreenOff(): Promise<boolean> {
    const {adb, serial} = this.deps
    let out: Duplex | null = null
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<string>(resolve => {
      timer = setTimeout(() => {
        timedOut = true
        resolve('')
      }, POWER_TIMEOUT)
    })
    const read = (async() => {
      out = await adb.shell(serial, ['dumpsys', 'power'])
      if (timedOut) {
        discard(out)
        return ''
      }
      let text = ''
      out.on('data', (chunk: Buffer) => {
        text += chunk
      })
      await drain(out)
      return text
    })().catch(() => '')
    const state = /mWakefulness=(\w+)/.exec(await Promise.race([read, timeout]))
    clearTimeout(timer!)
    discard(out)
    return !!state && state[1] !== 'Awake'
  }

  private clearResetTimer(attempt: Attempt) {
    if (attempt.resetTimer) {
      clearTimeout(attempt.resetTimer)
      attempt.resetTimer = null
    }
  }

  private clearKeyframeTimer() {
    if (this.keyframeTimer) {
      clearTimeout(this.keyframeTimer)
      this.keyframeTimer = null
    }
  }

  private unavailableReason(): string | null {
    if (!this.deps.jar.available || !this.deps.jar.path) {
      return 'scrcpy-server jar not available'
    }
    if (this.deps.sdk < MIN_SDK) {
      return `SDK ${this.deps.sdk} is below ${MIN_SDK}`
    }
    if (this.failures >= MAX_FAILURES) {
      return `scrcpy-server failed ${MAX_FAILURES} times`
    }
    return null
  }

  private command(scid: string): string {
    const {jar, bitRate, maxFps, keyframeInterval} = this.deps
    // Keep the command line short: Samsung's Android 9 encoder setup copies
    // /proc/self/cmdline into a stack buffer and aborts ("stack corruption
    // detected") past about 250 bytes (SM-A530F). So only options that differ
    // from the scrcpy 5.0.1 defaults: control, video_codec=h264, display_id=0,
    // send_dummy_byte, send_stream_meta and send_frame_meta are defaults, and
    // show_touches and stay_awake are off by default.
    const options = [
      `scid=${scid}`
    , 'log_level=info'
    , 'tunnel_forward=true'
    , 'audio=false'
    , 'clipboard_autosync=false'
      // cleanup=true makes scrcpy unlink the jar, the next start would fail
    , 'cleanup=false'
    , 'power_on=false'
    , 'send_device_meta=false'
    , `max_size=${this.maxSize}`
    , `video_bit_rate=${bitRate}`
    , `max_fps=${maxFps}`
    ]
    // Opt-in: it lengthens the command line past that limit.
    if (typeof keyframeInterval === 'number') {
      options.push(`video_codec_options=i-frame-interval:int=${keyframeInterval}`)
    }
    return `CLASSPATH=${jar.path} app_process / com.genymobile.scrcpy.Server ` +
      `${SCRCPY_VERSION} ${options.join(' ')}`
  }

  private async launch(): Promise<void> {
    const {adb, serial, jar, log} = this.deps
    const scid = crypto.randomInt(0, 0x80000000).toString(16).padStart(8, '0')
    const attempt: Attempt = {
      scid, shell: null, video: null, control: null, watchdog: null, done: false
    , streaming: false, keyDue: true, resetTimer: null, resetDeadline: 0
    , screenOff: false
    }
    this.attempt = attempt

    try {
      await jar.ensure?.()
      if (attempt.done) {
        return
      }
      // the budget covers launch, connect and the first frame, not a re-push
      attempt.watchdog = setTimeout(
        () => this.fail(attempt, 'no frame within 6 s of start')
      , FIRST_FRAME_TIMEOUT
      )
      log.info('Starting scrcpy-server (scid %s, max_size %d)', scid, this.maxSize)
      const shell = await adb.shell(serial, this.command(scid))
      attempt.shell = shell
      if (attempt.done) {
        // teardown's pkill ran before this server existed: kill it now
        discard(shell)
        await this.track(this.kill(scid))
        return
      }
      this.readOutput(shell)

      const video = await this.connect(attempt)
      attempt.video = video
      if (attempt.done) {
        discard(video)
        return
      }
      this.readVideo(attempt, video)

      const control = await this.connect(attempt)
      attempt.control = control
      if (attempt.done) {
        discard(control)
        return
      }
      // scrcpy sends device messages (clipboard etc.); we only drain them
      control.on('data', () => {})
      this.watchEnd(attempt, control, 'control')
    }
    catch (err) {
      this.fail(attempt, (err as Error).message)
    }
  }

  private async connect(attempt: Attempt): Promise<Duplex> {
    const {adb, serial} = this.deps
    let wait = CONNECT_DELAY
    for (;;) {
      try {
        return await adb.openLocal(serial, `localabstract:scrcpy_${attempt.scid}`)
      }
      catch (err) {
        if (!/closed/.test((err as Error).message) || attempt.done) {
          throw err
        }
        await delay(wait)
        if (attempt.done) {
          throw err
        }
        wait = Math.min(wait * 2, CONNECT_MAX_DELAY)
      }
    }
  }

  private readOutput(shell: Duplex) {
    const {log} = this.deps
    shell.on('error', err => log.debug('scrcpy-server output error: %s', err.message))
    shell.pipe(split()).on('data', (line: string) => {
      const trimmed = line.toString().trim()
      if (trimmed) {
        log.debug('scrcpy-server says: "%s"', trimmed)
      }
    })
  }

  private watchEnd(attempt: Attempt, socket: Duplex, name: string) {
    socket.on('end', () => this.fail(attempt, `${name} socket ended`))
    socket.on('close', () => this.fail(attempt, `${name} socket closed`))
    socket.on('error', err => this.fail(attempt, `${name} socket error: ${err.message}`))
  }

  private readVideo(attempt: Attempt, video: Duplex) {
    const parser = new ScrcpyVideoParser()
    let dummy = true
    let config: Buffer | null = null
    let size: {width: number; height: number} | null = null
    let headerPending = false
    let sessionKeyPending = false

    parser.on('session', s => {
      size = s
      headerPending = true
      sessionKeyPending = true
      // the start watchdog waits for the key of the first session
      if (attempt.streaming && !attempt.done) {
        this.expectKey(attempt)
      }
    })
    parser.on('packet', p => {
      if (attempt.done) {
        return
      }
      // a hung encoder sends nothing
      if (attempt.resetTimer) {
        this.armResetTimer(attempt)
      }
      if (p.config) {
        // an SPS without VUI makes Chrome's hardware decoders hold frames back
        config = withNoReorderVui(p.data)
        if (headerPending && config !== p.data) {
          this.deps.log.info('Added a no-reordering bitstream restriction to the H.264 SPS')
        }
        if (headerPending) {
          const codec = h264CodecString(p.data)
          if (!codec || !size) {
            this.fail(attempt, 'config packet without SPS or session')
            return
          }
          headerPending = false
          this.emit('header', {codec, width: size.width, height: size.height})
        }
        return
      }
      if (attempt.watchdog) {
        clearTimeout(attempt.watchdog)
        attempt.watchdog = null
      }
      if (!attempt.streaming) {
        // a header alone does not prove the encoder works
        this.failures = 0
        attempt.streaming = true
      }
      this.clearRecovery()
      if (p.key) {
        const kind = sessionKeyPending ? 2 : 0
        if (sessionKeyPending) {
          sessionKeyPending = false
          attempt.keyDue = false
          // a request sent before this key can still arrive: do not reset at once
          this.lastKeyframeAt = Date.now()
          if (attempt.resetTimer) {
            this.clearResetTimer(attempt)
            this.failedResets = 0
          }
        }
        this.emit('frame', kind, config ? Buffer.concat([config, p.data]) : p.data)
      }
      else {
        this.emit('frame', 1, p.data)
      }
    })
    parser.on('error', err => this.fail(attempt, err.message))

    video.on('data', (chunk: Buffer) => {
      // the first byte is the dummy byte, it may share a chunk with the stream
      if (dummy && chunk[0] !== 0) {
        this.fail(attempt, `unexpected first byte ${chunk[0]} instead of the dummy byte`)
        return
      }
      const data = dummy ? chunk.subarray(1) : chunk
      dummy = false
      if (data.length) {
        parser.push(data)
      }
    })
    this.watchEnd(attempt, video, 'video')
  }

  private fail(attempt: Attempt, reason: string) {
    if (attempt.done || this.attempt !== attempt) {
      return
    }
    const {log, serial} = this.deps
    this.attempt = null
    this.clearKeyframeTimer()
    this.failures++
    log.warn('scrcpy-server failed (%d/%d): %s', this.failures, MAX_FAILURES, reason)
    // never rejects: teardown swallows its own errors
    this.track(this.teardown(attempt))
    this.emit('stop')
    if (this.failures >= MAX_FAILURES) {
      this.clearRecovery()
      log.warn('H.264 screen unavailable on %s until the device process restarts', serial)
      this.emit('unavailable', reason)
      return
    }
    if (attempt.streaming && !this.recoveryTimer) {
      this.armRecovery(RECOVERY_TIMEOUT, reason)
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.launch()
    }, BACKOFF[this.failures - 1])
  }

  private armRecovery(ms: number, reason: string) {
    this.recoveryDeadline = Date.now() + ms
    this.recoveryTimer = setTimeout(() => this.giveUp(reason), ms)
  }

  private clearRecovery() {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer)
      this.recoveryTimer = null
    }
  }

  // The retries did not bring a frame back in time. Viewers go to minicap;
  // the strikes stay counted, so a later start may try H.264 again.
  private giveUp(reason: string) {
    this.recoveryTimer = null
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const attempt = this.attempt
    if (attempt) {
      this.attempt = null
      this.track(this.teardown(attempt))
      this.emit('stop')
    }
    this.deps.log.warn('scrcpy-server did not recover within %d ms: %s', RECOVERY_TIMEOUT, reason)
    this.emit('unavailable', `no frame within ${RECOVERY_TIMEOUT / 1000} s after: ${reason}`)
  }

  private async teardown(attempt: Attempt): Promise<void> {
    attempt.done = true
    if (attempt.watchdog) {
      clearTimeout(attempt.watchdog)
      attempt.watchdog = null
    }
    this.clearResetTimer(attempt)
    discard(attempt.video)
    discard(attempt.control)
    discard(attempt.shell)
    await this.kill(attempt.scid)
  }

  // Best-effort kill, bounded so a wedged device cannot hang stop()
  private async kill(scid: string): Promise<void> {
    const {adb, serial, log} = this.deps
    let out: Duplex | null = null
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), KILL_TIMEOUT)
    })
    const killed = (async() => {
      out = await adb.shell(serial, killCommand(scid))
      if (timedOut) {
        discard(out)
        return
      }
      await drain(out)
    })()
    try {
      if (await Promise.race([killed, timeout]) === 'timeout') {
        timedOut = true
        log.warn('Timed out killing scrcpy-server %s, giving up', scid)
        killed.catch(() => {})
        discard(out)
      }
    }
    catch (err) {
      log.debug('Unable to kill scrcpy-server %s: %s', scid, (err as Error).message)
    }
    finally {
      if (timer) {
        clearTimeout(timer)
      }
    }
  }
}
