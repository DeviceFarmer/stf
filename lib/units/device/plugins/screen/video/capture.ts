import {spawn} from 'node:child_process'
import {randomInt} from 'node:crypto'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {createConnection} from 'node:net'
import type {Duplex} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import adbkit from '@devicefarmer/adbkit'
import type {AndroidDisplayTarget} from '../../../../../types/android-display.js'
import logger from '../../../../../util/logger.js'
import {FragmentedMp4, MAX_VIDEO_MESSAGE_BYTES, type VideoPacket} from './mp4.js'
import {AvcMp4Muxer} from './avc-muxer.js'

export const RECORDING_LIMIT_SECONDS = 180
const MAX_EDGE = 1280
const BIT_RATE = 2_000_000
const STARTUP_TIMEOUT_MS = 8000
const SCRCPY_VERSION = '5.0.1'
const BUNDLED_SCRCPY_SERVER = fileURLToPath(new URL(
  `../../../../../../tools/android-video/scrcpy-server-v${SCRCPY_VERSION}.jar`, import.meta.url
))
const SCRCPY_SESSION_FLAG = 1n << 63n
const SCRCPY_CONFIG_FLAG = 1n << 62n
const SCRCPY_KEY_FLAG = 1n << 61n
const log = logger.createLogger('device:plugins:screen:avc')

interface CaptureOptions {
  adbHost: string
  adbPort: number
  serial: string
}

export function captureSize(display: Pick<AndroidDisplayTarget, 'width' | 'height' | 'rotation'>) {
  const sideways = display.rotation === 90 || display.rotation === 270
  const width = sideways ? display.height : display.width
  const height = sideways ? display.width : display.height
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2) {
    throw new Error('Invalid video capture dimensions')
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height))
  const even = (edge: number) => Math.max(2, 2 * Math.floor(edge * scale / 2))
  return `${even(width)}x${even(height)}`
}

// The legacy adbkit shell uses a PTY. The exec service carries binary AVC
// without line discipline. ADB's transport handshake is length prefixed.
async function writeRequest(
  parser: InstanceType<typeof adbkit.Parser>, request: string, signal: AbortSignal
) {
  const length = Buffer.byteLength(request)
  if (length > 0xffff) {
    throw new Error('ADB request too long')
  }
  parser.stream.write(length.toString(16).padStart(4, '0') + request)
  if (await parser.readAscii(4, signal) !== 'OKAY') {
    throw new Error('ADB refused video capture')
  }
}

async function openAdbStream(
  options: CaptureOptions, service: string, signal: AbortSignal, startup: AbortSignal
): Promise<Duplex> {
  const socket = createConnection({host: options.adbHost, port: options.adbPort, signal})
  const parser = new adbkit.Parser(socket)
  try {
    await once(socket, 'connect', {signal: startup})
    // Keep an error listener until teardown, including the interval between reads.
    socket.on('error', ignoreError)
    await writeRequest(parser, 'host:transport:' + options.serial, startup)
    await writeRequest(parser, service, startup)
    return parser.raw()
  }
  catch (error) {
    socket.destroy()
    throw error
  }
}

async function* muxVideo(
  input: Duplex, frameRate: number, signal: AbortSignal
): AsyncGenerator<VideoPacket> {
  const muxer = spawn('ffmpeg', [
    '-v', 'error', '-nostdin', '-fflags', '+genpts'
  , '-probesize', '32', '-analyzeduration', '0'
  , '-use_wallclock_as_timestamps', '1', '-f', 'h264', '-framerate', String(frameRate)
  , '-i', 'pipe:0'
  , '-map', '0:v:0', '-c:v', 'copy', '-an'
  , '-movflags', '+empty_moov+default_base_moof+frag_every_frame+skip_trailer'
  , '-flush_packets', '1', '-f', 'mp4', 'pipe:1'
  ], {stdio: ['pipe', 'pipe', 'pipe']})
  const exited = once(muxer, 'close')
  const feed = pipeline(input, muxer.stdin, {signal})
  // Await results after draining stdout. Handle early rejection while it is being drained.
  exited.catch(ignoreError)
  feed.catch(ignoreError)
  muxer.stderr.resume()
  const stop = () => {
    muxer.kill('SIGKILL')
  }
  signal.addEventListener('abort', stop, {once: true})
  if (signal.aborted) {
    stop()
  }
  try {
    const mp4 = new FragmentedMp4()
    for await (const chunk of muxer.stdout) {
      signal.throwIfAborted()
      yield* mp4.push(chunk)
    }
    const [code] = await exited
    await feed
    if (code !== 0) {
      throw new Error('FFmpeg could not mux the Android screen video')
    }
  }
  finally {
    signal.removeEventListener('abort', stop)
    stop()
    await exited.catch(ignoreError)
  }
}

export async function* readScrcpyVideo(
  input: Duplex, signal: AbortSignal, startup = signal
): AsyncGenerator<VideoPacket> {
  const parser = new adbkit.Parser(input)
  const codec = await parser.readBytes(4, startup)
  if (codec.toString('ascii') !== 'h264') {
    throw new Error('scrcpy did not open an AVC video stream')
  }

  let muxer: AvcMp4Muxer | undefined
  while (!signal.aborted) {
    // scrcpy 5 sends a video session header at startup and when capture restarts.
    const header = await parser.readBytes(12, muxer ? signal : startup)
    const ptsFlags = header.readBigUInt64BE()
    if (ptsFlags & SCRCPY_SESSION_FLAG) {
      const width = header.readUInt32BE(4)
      const height = header.readUInt32BE(8)
      if (width < 2 || width > MAX_EDGE || height < 2 || height > MAX_EDGE) {
        throw new Error('Invalid scrcpy video dimensions')
      }
      muxer = new AvcMp4Muxer(width, height)
      continue
    }
    if (!muxer) {
      throw new Error('Missing scrcpy video session header')
    }

    const length = header.readUInt32BE(8)
    if (!length || length > MAX_VIDEO_MESSAGE_BYTES) {
      throw new Error('Invalid scrcpy packet length')
    }
    const data = await parser.readBytes(length, signal)
    const packet = ptsFlags & SCRCPY_CONFIG_FLAG ? muxer.config(data) :
      muxer.frame(ptsFlags & (SCRCPY_KEY_FLAG - 1n), !!(ptsFlags & SCRCPY_KEY_FLAG), data)
    if (packet) {
      yield packet
    }
  }
}

async function* captureScrcpy(options: CaptureOptions, jar: string, signal: AbortSignal) {
  const configuredEdge = Number(process.env.STF_ANDROID_SCREEN_SCRCPY_MAX_EDGE)
  const maxEdge = Number.isSafeInteger(configuredEdge) && configuredEdge >= 256 &&
    configuredEdge <= MAX_EDGE ? configuredEdge : MAX_EDGE
  const configuredBitRate = Number(process.env.STF_ANDROID_SCREEN_SCRCPY_BIT_RATE)
  const bitRate = Number.isSafeInteger(configuredBitRate) && configuredBitRate >= 300_000 &&
    configuredBitRate <= 6_000_000 ? configuredBitRate : BIT_RATE
  const lowLatency = process.env.STF_ANDROID_SCREEN_SCRCPY_LOW_LATENCY === 'true'
  const codecOptions = 'i-frame-interval=1,max-bframes=0' +
    (lowLatency ? ',priority=0,latency=0,operating-rate:float=60' : '')
  const id = randomInt(0x80000000).toString(16).padStart(8, '0')
  const remote = `/data/local/tmp/stf-screen-${id}.jar`
  const adb = adbkit.Adb.createClient({host: options.adbHost, port: options.adbPort})
    .getDevice(options.serial)
  const startup = AbortSignal.any([signal, AbortSignal.timeout(STARTUP_TIMEOUT_MS)])
  let output: Duplex | undefined
    , input: Duplex | undefined
  try {
    startup.throwIfAborted()
    const transfer = await adb.push(jar, remote, 0o644)
    const cancel = () => transfer.cancel()
    startup.addEventListener('abort', cancel, {once: true})
    try {
      if (startup.aborted) {
        cancel()
      }
      await once(transfer, 'end', {signal: startup})
    }
    finally {
      startup.removeEventListener('abort', cancel)
    }
    output = await adb.shell([
      `CLASSPATH=${remote}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', SCRCPY_VERSION
    , `scid=${id}`, 'video=true', 'audio=false', 'control=false', 'tunnel_forward=true'
    , 'send_device_meta=false', 'send_dummy_byte=false', 'cleanup=false'
    , 'log_level=warn', `max_size=${maxEdge}`
    , `video_bit_rate=${bitRate}`, 'max_fps=60', `video_codec_options=${codecOptions}`
    ].join(' '), {signal})
    output.on('error', ignoreError)
    output.resume()
    while (!input) {
      startup.throwIfAborted()
      try {
        input = await openAdbStream(options, `localabstract:scrcpy_${id}`, signal, startup)
      }
      catch {
        await delay(50, undefined, {signal: startup})
      }
    }
    log.info('Capturing Android screen with scrcpy %s at %d bit/s', SCRCPY_VERSION, bitRate)
    yield* readScrcpyVideo(input, signal, startup)
  }
  finally {
    input?.destroy()
    output?.destroy()
    try {
      const cleanup = await adb.shell(['rm', '-f', remote], {signal: AbortSignal.timeout(2000)})
      cleanup.on('error', ignoreError)
      cleanup.resume()
    }
    catch {
      // The ADB transport may already be gone.
    }
  }
}

export async function* captureVideo(
  options: CaptureOptions, display: AndroidDisplayTarget, signal: AbortSignal
): AsyncGenerator<VideoPacket> {
  const size = captureSize(display)
  const scrcpy = process.env.STF_ANDROID_SCREEN_SCRCPY_SERVER ||
    (existsSync(BUNDLED_SCRCPY_SERVER) ? BUNDLED_SCRCPY_SERVER : undefined)
  if (scrcpy) {
    try {
      yield* captureScrcpy(options, scrcpy, signal)
    }
    catch (error) {
      signal.throwIfAborted()
      log.warn('scrcpy capture unavailable, retrying MP4 with screenrecord: %s', error)
    }
  }
  const recordingTimeout = AbortSignal.timeout((RECORDING_LIMIT_SECONDS + 15) * 1000)
  const capture = AbortSignal.any([signal, recordingTimeout])
  const startup = AbortSignal.any([capture, AbortSignal.timeout(STARTUP_TIMEOUT_MS)])
  const command = 'exec:screenrecord --output-format=h264 --bit-rate ' + BIT_RATE +
    ' --size ' + size + ' --time-limit ' + RECORDING_LIMIT_SECONDS + ' -'
  const input = await openAdbStream(options, command, capture, startup)
  try {
    yield* muxVideo(input, 30, capture)
  }
  finally {
    input.destroy()
  }
}

function ignoreError() {}
