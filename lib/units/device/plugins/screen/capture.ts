/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import util from 'util'
import {Readable} from 'stream'
import {buffer} from 'stream/consumers'

import syrup from '@devicefarmer/stf-syrup'
import jpeg from '@julusian/jpeg-turbo'

import logger from '../../../../util/logger.js'
import wire from '../../../../wire/index.js'
import wireutil from '../../../../wire/util.js'
import {openWithTimeout, withTimeout} from '../../../../util/timeout.js'
import type {Duplex} from 'stream'
import type {Sdk} from '../../../../types/device.js'
import adbSyrup from '../../support/adb.js'
import sdkSyrup from '../../support/sdk.js'
import routerSyrup from '../../support/router.js'
import pushSyrup from '../../support/push.js'
import storageSyrup from '../../support/storage.js'
import minicapSyrup from '../../resources/minicap.js'
import displaySyrup from '../util/display.js'

type Adb = ReturnType<typeof import('../../../../util/adbutil.js').default>
type Router = ReturnType<typeof import('../../../../wire/router.js').default>
type Push = ReturnType<typeof import('../../../../util/zmqutil.js').default['socket']>

interface CaptureOptions {
  serial: string
}

interface StorageMeta {
  filename: string
  contentType: string
  knownLength: number
}

interface Storage {
  store(type: string, stream: Readable, meta: StorageMeta): Promise<unknown>
}

interface Minicap {
  run(mode: string, cmd: string): Promise<Duplex>
}

interface Display {
  properties: {
    width: number
    height: number
    rotation: number
  }
}

interface CapturePlugin {
  capture(): Promise<unknown>
}

// A capture normally takes a second or two, even on a slow device.
const captureTimeoutMs = 30000

const screencapHeaderSize = 16
// RGBA_8888 and RGBX_8888
const screencapFormats = [1, 2]

// The picture in the raw output of screencap on Android 14: width, height, pixel format and
// color space as 32-bit integers, then the pixels. Null if it is empty, cut or in another format.
export function parseScreencap(raw: Buffer) {
  if (raw.length <= screencapHeaderSize) {
    return null
  }
  const width = raw.readUInt32LE(0)
  const height = raw.readUInt32LE(4)
  const data = raw.subarray(screencapHeaderSize)
  return screencapFormats.includes(raw.readUInt32LE(8)) && data.length === width * height * 4 ?
    {width, height, data} : null
}

// The physical display behind the default display, from the output of "cmd display get-displays".
export function parsePanelId(displays: string): string | null {
  return /^\s*Display id 0: .*?, uniqueId "local:(\d+)"/m.exec(displays)?.[1] ?? null
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(sdkSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(storageSyrup)
  .dependency(minicapSyrup)
  .dependency(displaySyrup)
  .define(function(
    options: CaptureOptions
  , adb: Adb
  , sdk: Sdk
  , router: Router
  , push: Push
  , storage: Storage
  , minicap: Minicap
  , display: Display
  ) {
    var log = logger.createLogger('device:plugins:screen:capture')
    var plugin: CapturePlugin = Object.create(null)

    function projectionFormat() {
      return util.format(
        '%dx%d@%dx%d/%d'
      , display.properties.width
      , display.properties.height
      , display.properties.width
      , display.properties.height
      , display.properties.rotation
      )
    }

    // Waits for the output of a command. Closing the stream ends a command that is still running.
    async function finish(command: Promise<Duplex>): Promise<Buffer> {
      const stream = await openWithTimeout(command, captureTimeoutMs)
      try {
        return await withTimeout(
          adb.util.readAll(stream)
        , captureTimeoutMs
        , 'The device did not take the screenshot in time'
        )
      }
      finally {
        stream.destroy()
      }
    }

    function removeFile(file: string) {
      return withTimeout(
        adb.shell(options.serial, ['rm', '-f', file]).then(adb.util.readAll)
      , captureTimeoutMs
      , 'The device did not remove the screenshot in time'
      )
    }

    function store(image: Readable, size: number) {
      return storage.store('image', image, {
        filename: util.format('%s.jpg', options.serial)
      , contentType: 'image/jpeg'
      , knownLength: size
      })
    }

    async function captureWithMinicap() {
      const file = util.format('/data/local/tmp/minicap_%d.jpg', Date.now())
      try {
        await finish(minicap.run('minicap-apk', util.format(
          '-P %s -s >%s', projectionFormat(), file)))
        const stats = await adb.stat(options.serial, file)
        if (stats.size === 0) {
          throw new Error('Empty screenshot; possibly secure screen?')
        }
        return await store(await adb.pull(options.serial, file), stats.size)
      }
      finally {
        await removeFile(file)
      }
    }

    // Null if screencap cannot be used on this device.
    async function captureWithScreencap() {
      const panel = parsePanelId((await finish(
        adb.shell(options.serial, ['cmd', 'display', 'get-displays']))).toString())
      if (!panel) {
        log.warn('Unable to find the panel of the default display, using minicap')
        return null
      }
      const file = util.format('/data/local/tmp/screencap_%d.raw', Date.now())
      try {
        await finish(adb.shell(options.serial, ['screencap', '-d', panel, file]))
        const raw = await adb.pull(options.serial, file).then(buffer).catch(function(err) {
          log.warn('Unable to read the output of screencap', err.message)
          return Buffer.alloc(0)
        })
        const picture = parseScreencap(raw)
        if (!picture) {
          log.warn('Unable to use the output of screencap, using minicap')
          return null
        }
        const {width, height, data} = picture
        // The same quality and subsampling as in the files of minicap.
        const image = await jpeg.compress(data, {
          format: jpeg.FORMAT_RGBA
        , width
        , height
        , quality: 100
        , subsampling: jpeg.SAMP_420
        })
        return await store(Readable.from([image]), image.length)
      }
      finally {
        await removeFile(file)
      }
    }

    plugin.capture = async function() {
      log.info('Capturing screenshot')
      // On Android 14 minicap gets a virtual display of 1x1 pixels that is resized a moment later,
      // and its first frame, the screenshot, can come before that: one pixel of the screen
      // stretched over the picture, or only black.
      return sdk.level === 34 && await captureWithScreencap() || captureWithMinicap()
    }

    router.on(wire.ScreenCaptureMessage, function(channel) {
      var reply = wireutil.reply(options.serial)
      plugin.capture()
        .then(function(file) {
          push.send([
            channel
          , reply.okay('success', file)
          ])
        })
        .catch(function(err) {
          log.error('Screen capture failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    return plugin
  })
