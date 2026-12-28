import crypto from 'crypto'
import fs from 'fs'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import pathutil from '../../../util/pathutil.js'
import {withTimeout} from '../../../util/timeout.js'
import type {Adb, DeviceOptions, ScrcpyResource, Sdk} from '../../../types/device.js'
import adbSyrup from '../support/adb.js'
import sdkSyrup from '../support/sdk.js'
import {AUDIO_MIN_SDK} from '../plugins/screen/audio.js'

export const SCRCPY_SERVER_SHA256 =
  '764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536'
export const SCRCPY_SERVER_DEST = '/data/local/tmp/stf-scrcpy-server.jar'
const MIN_SDK = 21
const PUSH_TIMEOUT = 10000

interface PushTransfer {
  on(event: 'end', listener: () => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
  cancel?(): unknown
}

interface PushAdb {
  push(serial: string, src: string, dest: string, mode: number): PromiseLike<PushTransfer>
}

// Docker images built with STF_INCLUDE_SCRCPY=true carry the jar in scrcpy/.
// The prebuilt package does not exist yet, its layout is an assumption.
function findPrebuiltJar(): string | null {
  return pathutil.match([
    pathutil.root('scrcpy/scrcpy-server.jar')
  , pathutil.module('@devicefarmer/scrcpy-server-prebuilt/prebuilt/scrcpy-server.jar')
  ]) || null
}

// An explicitly given jar wins over a bundled or prebuilt one.
export function resolveScrcpyJar(
  configured: string | undefined
, env: NodeJS.ProcessEnv = process.env
, prebuilt: () => string | null = findPrebuiltJar
): string | null {
  return configured || env.STF_SCRCPY_SERVER || prebuilt() || null
}

// The timeout covers the whole transfer, not only its start: a wedged device
// must not hold up the device unit or a scrcpy start forever.
export function pushJar(
  adb: PushAdb
, serial: string
, src: string
, timeoutMs = PUSH_TIMEOUT
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let transfer: PushTransfer | null = null
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (err?: Error) => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      if (err) {
        reject(err)
      }
      else {
        resolve()
      }
    }
    timer = setTimeout(() => {
      finish(new Error(`Pushing "${src}" timed out after ${timeoutMs} ms`))
      transfer?.cancel?.()
    }, timeoutMs)
    Promise.resolve(adb.push(serial, src, SCRCPY_SERVER_DEST, 0o644)).then(t => {
      transfer = t
      // stays attached after a cancel, which may report an error
      t.on('error', finish)
      if (settled) {
        t.cancel?.()
        return
      }
      t.on('end', () => finish())
    }, finish)
  })
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', chunk => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
  })
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(sdkSyrup)
  .define(async function(
    options: DeviceOptions
  , adb: Adb
  , sdk: Sdk
  ): Promise<ScrcpyResource> {
    const log = logger.createLogger('device:resources:scrcpy')
    const unavailable: ScrcpyResource = {path: null, available: false}
    if (options.screenCodec === 'jpeg' &&
        !(options.deviceAudio && sdk.level >= AUDIO_MIN_SDK)) {
      // minicap only: leave the device as it was without H.264
      log.info('H.264 screen disabled by --screen-codec jpeg')
      return unavailable
    }
    const src = resolveScrcpyJar(options.scrcpyServer)

    if (!src) {
      log.info('No scrcpy-server jar configured, H.264 screen unavailable')
      return unavailable
    }
    if (sdk.level < MIN_SDK) {
      log.info('SDK %d is below %d, H.264 screen unavailable', sdk.level, MIN_SDK)
      return unavailable
    }
    const jar = src

    function push() {
      return pushJar(adb, options.serial, jar)
    }

    // Cheap guard before each start: something may have removed the jar
    async function ensure(): Promise<void> {
      try {
        await withTimeout(adb.stat(options.serial, SCRCPY_SERVER_DEST), 5000)
      }
      catch {
        log.info('scrcpy-server jar missing on device, pushing it again')
        await push()
      }
    }

    try {
      const digest = await sha256File(jar)
      if (digest !== SCRCPY_SERVER_SHA256) {
        log.error(
          'scrcpy-server jar "%s" has sha256 %s, expected %s; H.264 screen unavailable'
        , jar
        , digest
        , SCRCPY_SERVER_SHA256
        )
        return unavailable
      }
      log.info('Installing "%s" as "%s"', jar, SCRCPY_SERVER_DEST)
      await push()
      return {path: SCRCPY_SERVER_DEST, available: true, ensure}
    }
    catch (err) {
      log.error('Unable to install scrcpy-server: %s', (err as Error).message)
      return unavailable
    }
  })
