/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {randomUUID} from 'crypto'
import util from 'util'
import {Readable} from 'stream'
import {buffer} from 'stream/consumers'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../../util/logger.js'
import wire from '../../../../wire/index.js'
import wireutil from '../../../../wire/util.js'
import {openWithTimeout, withTimeout} from '../../../../util/timeout.js'
import type {Duplex} from 'stream'
import adbSyrup from '../../support/adb.js'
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
  store(type: string, stream: Readable, meta: StorageMeta, timeoutMs: number): Promise<unknown>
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
// For each way of the picture, from the device and to the storage: several megabytes, maybe over a
// slow connection.
const transferTimeoutMs = 120000

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(storageSyrup)
  .dependency(minicapSyrup)
  .dependency(displaySyrup)
  .define(function(
    options: CaptureOptions
  , adb: Adb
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

    // Reads a stream of the device to the end. Closing it ends a command that is still running.
    async function finish<T extends Readable>(
      opening: Promise<T>
    , read: (stream: T) => Promise<Buffer>
    , timeoutMs: number
    , message: string
    ): Promise<Buffer> {
      const stream = await openWithTimeout(opening, captureTimeoutMs, message)
      try {
        return await withTimeout(read(stream), timeoutMs, message)
      }
      finally {
        stream.destroy()
      }
    }

    plugin.capture = async function() {
      log.info('Capturing screenshot')
      const file = util.format('/data/local/tmp/minicap_%s.jpg', randomUUID())
      try {
        await finish(
          minicap.run('minicap-apk', util.format('-P %s -s >%s', projectionFormat(), file))
        , adb.util.readAll
        , captureTimeoutMs
        , 'The device did not take the screenshot in time'
        )
        const image = await finish(
          adb.pull(options.serial, file)
        , buffer
        , transferTimeoutMs
        , 'The device did not send the screenshot in time'
        )
        if (image.length === 0) {
          throw new Error('Empty screenshot; possibly secure screen?')
        }
        return await storage.store('image', Readable.from([image]), {
          filename: util.format('%s.jpg', options.serial)
        , contentType: 'image/jpeg'
        , knownLength: image.length
        }, transferTimeoutMs)
      }
      finally {
        await finish(
          adb.shell(options.serial, ['rm', '-f', file])
        , adb.util.readAll
        , captureTimeoutMs
        , 'The device did not remove the screenshot in time'
        )
      }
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
