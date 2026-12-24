import net from 'net'
import {setTimeout} from 'timers/promises'

import syrup from '@devicefarmer/stf-syrup'
import _ from 'lodash'

import wire from '../../../../wire/index.js'
import logger from '../../../../util/logger.js'
import lifecycle from '../../../../util/lifecycle.js'
import streamutil from '../../../../util/streamutil.js'
import {openWithTimeout} from '../../../../util/timeout.js'
import wireutil from '../../../../wire/util.js'

import ForwardManager from './util/manager.js'
import type {Duplex} from 'stream'
import type {
  ForwardCreateMessageFields
, ForwardTestMessageFields
, ReverseForward
} from '../../../../types/wire.js'
import type {GroupPlugin} from '../../../../types/device-plugins.js'
import adbSyrup from '../../support/adb.js'
import routerSyrup from '../../support/router.js'
import pushSyrup from '../../support/push.js'
import minirevSyrup from '../../resources/minirev.js'
import groupSyrup from '../group.js'
import {followSession} from '../util/session.js'

type Adb = ReturnType<typeof import('../../../../util/adbutil.js').default>
type Router = ReturnType<typeof import('../../../../wire/router.js').default>
type Push = ReturnType<typeof import('../../../../util/zmqutil.js').default['socket']>

interface ForwardPluginOptions {
  serial: string
}

interface Minirev {
  bin: string
}

interface ForwardPlugin {
  createForward(id: string, forward: ForwardCreateMessageFields): Promise<void>
  removeForward(id: string): Promise<void>
  connect(options: ForwardTestMessageFields): Promise<net.Socket>
  reset(): void
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(minirevSyrup)
  .dependency(groupSyrup)
  .define(async function(
    options: ForwardPluginOptions
  , adb: Adb
  , router: Router
  , push: Push
  , minirev: Minirev
  , group: GroupPlugin
  ) {
    var log = logger.createLogger('device:plugins:forward')
    var plugin: ForwardPlugin = Object.create(null)
    var manager = new ForwardManager()
    const session = followSession(group)

    async function startService() {
      log.info('Launching reverse port forwarding service')
      const out = await openWithTimeout(adb.shell(options.serial, [
        'exec'
      , minirev.bin
      ]), 10000)
      lifecycle.share('Forward shell', out)
      streamutil.talk(log, 'Forward shell says: "%s"', out)
    }

    async function connectService(times: number): Promise<Duplex> {
      log.info('Connecting to reverse port forwarding service')
      for (let left = times, delay = 100; ; left--, delay *= 2) {
        try {
          return await openWithTimeout(
            adb.openLocal(options.serial, 'localabstract:minirev'), 10000)
        }
        catch (err) {
          if (!/closed/.test((err as Error).message) || left <= 1) {
            throw err
          }
        }
        await setTimeout(delay)
      }
    }

    async function awaitServer() {
      const conn = await connectService(5)
      conn.end()
    }

    plugin.createForward = async function(id, forward) {
      const signal = session()
      signal.throwIfAborted()
      log.info(
        'Creating reverse port forward "%s" from ":%d" to "%s:%d"'
      , id
      , forward.devicePort
      , forward.targetHost
      , forward.targetPort
      )
      const out = await connectService(1)
      if (signal.aborted) {
        out.destroy()
        throw signal.reason
      }
      const header = Buffer.alloc(4)
      header.writeUInt16LE(0, 0)
      header.writeUInt16LE(forward.devicePort, 2)
      out.write(header)
      manager.add(id, out, forward)
    }

    plugin.removeForward = async function(id) {
      log.info('Removing reverse port forward "%s"', id)
      manager.remove(id)
    }

    plugin.connect = async function(options) {
      session().throwIfAborted()
      const conn = net.connect({
        host: options.targetHost
      , port: options.targetPort
      })
      await new Promise<void>(function(resolve, reject) {
        conn.on('connect', () => resolve())
        // Stays attached, as the target may still reset the connection while it closes
        conn.on('error', reject)
      })
      return conn
    }

    plugin.reset = function() {
      manager.removeAll(manager)
    }

    group.on('leave', plugin.reset)

    var pushForwards = _.debounce(
      function() {
        push.send([
          wireutil.global
        , wireutil.envelope(new wire.ReverseForwardsEvent(
            options.serial
          , manager.listAll() as ReverseForward[]
          ))
        ])
      }
    , 200
    )

    manager.on('add', pushForwards)
    manager.on('remove', pushForwards)

    await startService()
    await awaitServer()

    router
      .on(wire.ForwardTestMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        plugin.connect(message)
          .then(function(conn) {
            conn.end()
            push.send([
              channel
            , reply.okay('success')
            ])
          })
          .catch(function() {
            push.send([
              channel
            , reply.fail('fail_connect')
            ])
          })
      })
      .on(wire.ForwardCreateMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        plugin.createForward(message.id, message)
          .then(function() {
            push.send([
              channel
            , reply.okay('success')
            ])
          })
          .catch(function(err) {
            log.error('Reverse port forwarding failed', err.stack)
            push.send([
              channel
            , reply.fail('fail_forward')
            ])
          })
      })
      .on(wire.ForwardRemoveMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        plugin.removeForward(message.id)
          .then(function() {
            push.send([
              channel
            , reply.okay('success')
            ])
          })
          .catch(function(err) {
            log.error('Reverse port unforwarding failed', err.stack)
            push.send([
              channel
            , reply.fail('fail')
            ])
          })
      })

    return plugin
  })
