import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {withTimeout} from '../../../util/timeout.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import lifecycle from '../../../util/lifecycle.js'
import type LogcatReader from '@devicefarmer/adbkit-logcat/lib/logcat/reader.js'
import type LogcatEntry from '@devicefarmer/adbkit-logcat/lib/logcat/entry.js'
import type {
  Adb
, DevicePluginOptions
, GroupPlugin
, LogcatPlugin
, Router
, ZmqSocket
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import groupSyrup from './group.js'

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(groupSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , group: GroupPlugin
  ) {
    var log = logger.createLogger('device:plugins:logcat')
    var plugin = Object.create(null) as LogcatPlugin
    var activeLogcat: LogcatReader | null = null

    plugin.start = async function(filters) {
      const {group: groupChannel} = await group.get()

      async function open() {
        await plugin.stop()
        log.info('Starting logcat')
        return await adb.openLogcat(options.serial, {
          clear: true
        }) as unknown as LogcatReader
      }

      const logcat = await withTimeout(open(), 10000)
      activeLogcat = logcat

      function entryListener(entry: LogcatEntry) {
        push.send([
          groupChannel
        , wireutil.envelope(new wire.DeviceLogcatEntryMessage(
            options.serial
          , entry.date.getTime() / 1000
          , entry.pid
          , entry.tid
          , entry.priority
          , entry.tag
          , entry.message
          ))
        ])
      }

      logcat.on('entry', entryListener)

      await plugin.reset(filters)
    }

    plugin.stop = async function() {
      if (plugin.isRunning()) {
        log.info('Stopping logcat')
        activeLogcat!.end()
        activeLogcat = null
      }
    }

    plugin.reset = async function(filters) {
      if (!plugin.isRunning()) {
        throw new Error('Logcat is not running')
      }

      activeLogcat!
        .resetFilters()

      if (filters.length) {
        activeLogcat!.excludeAll()
        filters.forEach(function(filter) {
          activeLogcat!.include(filter.tag, filter.priority)
        })
      }
    }

    plugin.isRunning = function() {
      return !!activeLogcat
    }

    lifecycle.observe(plugin.stop)
    group.on('leave', function() {
      plugin.stop().catch(function(err) {
        log.error('Failed to stop logcat', err.stack)
      })
    })

    router
      .on(wire.LogcatStartMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        plugin.start(message.filters)
          .then(function() {
            push.send([
              channel
            , reply.okay('success')
            ])
          })
          .catch(function(err) {
            log.error('Unable to open logcat', err.stack)
            push.send([
              channel
            , reply.fail('fail')
            ])
          })
      })
      .on(wire.LogcatApplyFiltersMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        plugin.reset(message.filters)
          .then(function() {
            push.send([
              channel
            , reply.okay('success')
            ])
          })
          .catch(function(err) {
            log.error('Failed to apply logcat filters', err.stack)
            push.send([
              channel
            , reply.fail('fail')
            ])
          })
      })
      .on(wire.LogcatStopMessage, function(channel) {
        var reply = wireutil.reply(options.serial)
        plugin.stop()
          .then(function() {
            push.send([
              channel
            , reply.okay('success')
            ])
          })
          .catch(function(err) {
            log.error('Failed to stop logcat', err.stack)
            push.send([
              channel
            , reply.fail('fail')
            ])
          })
      })

    return plugin
  })
