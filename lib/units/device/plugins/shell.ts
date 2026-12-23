import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {withTimeout} from '../../../util/timeout.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import type {Duplex} from 'stream'
import type {ShellKeepAliveMessage} from '../../../types/wire.js'
import type {Adb, DevicePluginOptions, Router, ZmqSocket} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import subSyrup from '../support/sub.js'

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(subSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , sub: ZmqSocket
  ) {
    var log = logger.createLogger('device:plugins:shell')

    // Sends what the command prints until it ends, or until nobody keeps it alive
    async function relay(stream: Duplex, channel: string | Buffer, timeout: number) {
      var reply = wireutil.reply(options.serial)
      var timer: ReturnType<typeof setTimeout> | undefined
        , resolve_!: () => void, reject_!: (err: Error) => void
      var ended = new Promise<void>(function(resolve, reject) {
        resolve_ = resolve
        reject_ = reject
      })

      function forceStop() {
        stream.end()
      }

      function keepAliveListener(channel: string | Buffer, message: ShellKeepAliveMessage) {
        clearTimeout(timer)
        timer = setTimeout(forceStop, message.timeout)
      }

      function readableListener() {
        var chunk
        while ((chunk = stream.read())) {
          push.send([
            channel
          , reply.progress(chunk)
          ])
        }
      }

      function endListener() {
        push.send([
          channel
        , reply.okay(null)
        ])
        resolve_()
      }

      function errorListener(err: Error) {
        reject_(err)
      }

      stream.setEncoding('utf8')

      stream.on('readable', readableListener)
      stream.on('end', endListener)
      stream.on('error', errorListener)

      sub.subscribe(channel as string)
      router.on(wire.ShellKeepAliveMessage, keepAliveListener)

      timer = setTimeout(forceStop, timeout)

      try {
        await ended
      }
      finally {
        stream.removeListener('readable', readableListener)
        stream.removeListener('end', endListener)
        stream.removeListener('error', errorListener)
        sub.unsubscribe(channel as string)
        router.removeListener(wire.ShellKeepAliveMessage, keepAliveListener)
        clearTimeout(timer)
      }
    }

    router.on(wire.ShellCommandMessage, async function(channel, message) {
      var reply = wireutil.reply(options.serial)

      log.info('Running shell command "%s"', message.command)

      try {
        const stream = await withTimeout(adb.shell(options.serial, message.command), 10000)
        await relay(stream, channel, message.timeout)
      }
      catch (err) {
        log.error('Shell command "%s" failed', message.command, (err as Error).stack)
        push.send([
          channel
        , reply.fail((err as Error).message)
        ])
      }
    })
  })
