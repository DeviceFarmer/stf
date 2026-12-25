import {randomInt} from 'node:crypto'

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
import type {LogcatFilter} from '../../../types/wire.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import groupSyrup from './group.js'
import {followSession} from './util/session.js'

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
    const session = followSession(group)
    var activeLogcat: LogcatReader | null = null
    // Random, so that nobody takes the entries of a restarted worker for late ones
    let seq = randomInt(2 ** 31)

    // Starts run one after another. Stopping replaces the queue, and a start that finds its queue
    // replaced gives up, as the device may already belong to someone else. That is no failure: the
    // user asked for it, and may have started logcat again since.
    let starts: {last: Promise<unknown>} = {last: Promise.resolve()}

    function closeReader(reader: LogcatReader) {
      reader.removeAllListeners('entry')
      reader.end()
    }

    function closeActive() {
      const reader = activeLogcat
      if (reader) {
        log.info('Stopping logcat')
        activeLogcat = null
        closeReader(reader)
      }
    }

    function applyFilters(reader: LogcatReader, filters: LogcatFilter[]) {
      reader.resetFilters()

      if (filters.length) {
        reader.excludeAll()
        filters.forEach(function(filter) {
          reader.include(filter.tag, filter.priority)
        })
      }
    }

    async function openReader() {
      const opening = adb.openLogcat(options.serial, {
        clear: true
      }) as unknown as Promise<LogcatReader>
      try {
        return await withTimeout(opening, 10000)
      }
      catch (err) {
        // It may still open later
        opening.then(closeReader).catch(() => {})
        throw err
      }
    }

    async function start(queue: typeof starts, filters: LogcatFilter[]) {
      const stopped = () => starts !== queue
      if (stopped()) {
        return
      }
      const {group: groupChannel} = await group.get()
      if (stopped()) {
        return
      }
      closeActive()
      log.info('Starting logcat')
      const logcat = await openReader()
      if (stopped()) {
        closeReader(logcat)
        return
      }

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
          , seq++
          ))
        ])
      }

      try {
        applyFilters(logcat, filters)
      }
      catch (err) {
        closeReader(logcat)
        throw err
      }

      // Nobody starts it again, so the user has to know
      function endListener(err?: Error) {
        if (activeLogcat !== logcat) {
          return
        }
        log.warn('Logcat ended by itself', err ? err.message : '')
        closeActive()
        push.send([
          groupChannel
        , wireutil.envelope(new wire.DeviceLogcatEndedMessage(options.serial))
        ])
      }

      logcat.on('entry', entryListener)
      logcat.on('end', endListener)
      logcat.on('error', endListener)
      activeLogcat = logcat
    }

    plugin.start = async function(filters) {
      session().throwIfAborted()
      const queue = starts
      const started = queue.last.then(() => start(queue, filters))
      queue.last = started.catch(() => {})
      return started
    }

    plugin.stop = async function() {
      starts = {last: Promise.resolve()}
      closeActive()
    }

    plugin.reset = async function(filters) {
      if (!activeLogcat) {
        throw new Error('Logcat is not running')
      }

      applyFilters(activeLogcat, filters)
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
