import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {openWithTimeout} from '../../../util/timeout.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import events from 'events'
import type {Duplex} from 'stream'
import type {ShellKeepAliveMessage} from '../../../types/wire.js'
import type {
  Adb
, DevicePluginOptions
, GroupPlugin
, Router
, ZmqSocket
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import subSyrup from '../support/sub.js'
import groupSyrup from './group.js'
import {followSession} from './util/session.js'

// For the log, which must not show the whole command: its arguments can include a password
function programName(command: string | null | undefined) {
  return /^\s*([\w./-]+)(?=[\s;|&<>]|$)/.exec(command || '')?.[1] ?? '...'
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(subSyrup)
  .dependency(groupSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , sub: ZmqSocket
  , group: GroupPlugin
  ) {
    var log = logger.createLogger('device:plugins:shell')
    const session = followSession(group)

    // Closing the stream is what ends a command, so one that starts when nobody waits for it any
    // more has to be closed too
    async function open(command: string, signal: AbortSignal) {
      signal.throwIfAborted()
      const stream = await openWithTimeout(adb.shell(options.serial, command), 10000)
      if (signal.aborted) {
        stream.destroy()
        throw signal.reason
      }
      return stream
    }

    // Sends what the command prints until it ends, nobody keeps it alive or the device is released
    async function relay(
      stream: Duplex
    , channel: string | Buffer
    , timeout: number
    , signal: AbortSignal
    ) {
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
      const release = events.addAbortListener(signal, function() {
        stream.destroy()
        reject_(signal.reason)
      })

      try {
        await ended
      }
      finally {
        release[Symbol.dispose]()
        stream.removeListener('readable', readableListener)
        stream.removeListener('end', endListener)
        stream.removeListener('error', errorListener)
        sub.unsubscribe(channel as string)
        router.removeListener(wire.ShellKeepAliveMessage, keepAliveListener)
        clearTimeout(timer)
      }
    }

    router.on(wire.ShellCommandMessage, async function(channel, message) {
      const signal = session()
      var reply = wireutil.reply(options.serial)

      const program = programName(message.command)

      log.info('Running shell command "%s"', program)

      try {
        const stream = await open(message.command, signal)
        await relay(stream, channel, message.timeout, signal)
      }
      catch (err) {
        log.error('Shell command "%s" failed', program, (err as Error).stack)
        push.send([
          channel
        , reply.fail((err as Error).message)
        ])
      }
    })
  })
