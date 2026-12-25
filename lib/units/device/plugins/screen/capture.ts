/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import util from 'util'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../../util/logger.js'
import wire from '../../../../wire/index.js'
import wireutil from '../../../../wire/util.js'
import {openWithTimeout, withTimeout} from '../../../../util/timeout.js'
import type {Duplex, Readable} from 'stream'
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

    plugin.capture = async function() {
      log.info('Capturing screenshot')
      const file = util.format('/data/local/tmp/minicap_%d.jpg', Date.now())
      try {
        await finish(minicap.run('minicap-apk', util.format(
          '-P %s -s >%s', projectionFormat(), file)))
        const stats = await adb.stat(options.serial, file)
        if (stats.size === 0) {
          throw new Error('Empty screenshot; possibly secure screen?')
        }
        const image = await adb.pull(options.serial, file)
        return await storage.store('image', image, {
          filename: util.format('%s.jpg', options.serial)
        , contentType: 'image/jpeg'
        , knownLength: stats.size
        })
      }
      finally {
        await removeFile(file)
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
