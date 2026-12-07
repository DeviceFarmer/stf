import {randomUUID} from 'node:crypto'
import path from 'path'
import util from 'util'

import syrup from '@devicefarmer/stf-syrup'
import Promise from 'bluebird'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import type {
  Adb
, DevicePluginOptions
, FilesystemPlugin
, Router
, StoragePlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import storageSyrup from '../support/storage.js'
import {pushFromStorage} from './util/storage-push.js'

function shellQuote(arg: string): string {
  return "'" + arg.replace(/'/g, "'\\''") + "'"
}

// Only blobs in storage may be fetched, not any URL a client names. No percent escapes
// either: a proxy in front of storage could decode %2f into a path that leaves /s/.
function storageHref(storageUrl: string, href: string): string | null {
  try {
    var base = new URL(storageUrl)
    var resolved = new URL(href, base)
    return resolved.origin === base.origin && !resolved.search &&
      /^\/s\/blob\/[\w-]+\/[\w.-]+$/.test(resolved.pathname) ? resolved.pathname : null
  }
  catch {
    return null
  }
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(storageSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , storage: StoragePlugin
  ) {
    var log = logger.createLogger('device:plugins:filesystem')
    var plugin = Object.create(null) as FilesystemPlugin

    plugin.retrieve = function(file) {
      log.info('Retrieving file "%s"', file)

      return adb.stat(options.serial, file)
        .then(function(stats) {
          return adb.pull(options.serial, file)
            .then(function(transfer) {
              // We may have add new storage plugins for various file types
              // in the future, and add proper detection for the mimetype.
              // But for now, let's just use application/octet-stream for
              // everything like it's 2001.
              return storage.store('blob', transfer, {
                filename: path.basename(file)
              , contentType: 'application/octet-stream'
              , knownLength: stats.size
              })
            })
        })
    }

    router.on(wire.FileSystemGetMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)
      plugin.retrieve(message.file)
        .then(function(file) {
          push.send([
            channel
          , reply.okay('success', file)
          ])
        })
        .catch(function(err) {
          log.warn('Unable to retrieve "%s"', message.file, err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    // Pushes to a temporary file next to the target and renames it once complete, so a
    // failed upload neither leaves a partial file nor destroys the one it would replace.
    plugin.store = function(href, file, onProgress) {
      var dir = path.posix.dirname(file)
      var temp = path.posix.join(dir, '.stf-upload-' + randomUUID())
      log.info('Storing "%s" as "%s"', href, file)

      return pushFromStorage({
        adb
      , serial: options.serial
      , storageUrl: options.storageUrl
      , href
      , target: temp
      , log
      , downloadErrorCode: 'FS_ERROR_DOWNLOAD'
      , allowEmpty: true
      , onProgress: function(transferred, contentLength) {
          if (contentLength) {
            onProgress(Math.max(0, Math.min(1, transferred / contentLength)))
          }
        }
      })
        .then(function() {
          var target = shellQuote(file)
          // mv into an existing directory would move the file inside it instead. No -f: old
          // toolbox mv takes no options, and without a terminal mv replaces files unasked.
          return adb.shell(options.serial, util.format(
            'if [ -d %s ]; then echo STF_IS_DIR; else mv %s %s 2>&1 && echo STF_OK; fi'
          , target
          , shellQuote(temp)
          , target
          ))
            .then(adb.util.readAll)
            .timeout(30000)
        })
        .then(function(output: Buffer) {
          var result = output.toString().trim()
          if (result === 'STF_IS_DIR') {
            throw Object.assign(
              new Error('A directory with that name exists'), {code: 'FS_ERROR_IS_DIR'})
          }
          if (!/(^|\n)STF_OK$/.test(result)) {
            // Name the file the user chose, not the hidden one it was pushed to.
            throw new Error(result.split(temp).join(file) || 'Unable to move the file in place')
          }
          return file
        })
        .catch(function(err) {
          return adb.shell(options.serial, ['rm', '-f', temp])
            .then(adb.util.readAll)
            .timeout(10000)
            .catch(function(rmErr: Error) {
              log.warn('Unable to remove "%s" from the device: %s', temp, rmErr.message)
            })
            .then(function() {
              throw err
            })
        })
    }

    router.on(wire.FileSystemPushMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)
      var href = storageHref(options.storageUrl, message.href)
      var file = path.posix.normalize(message.file)
      if (!href || !path.posix.isAbsolute(file) || file.endsWith('/') || /[\0\n]/.test(file)) {
        push.send([channel, reply.fail('FS_ERROR_INVALID')])
        return
      }
      var percent = 0
      push.send([channel, reply.progress('pushing_file', percent)])
      // The browser gives up after a minute without a word, so keep reporting while the
      // device finishes writing or moves the file, when no new progress comes in.
      var heartbeat = setInterval(function() {
        push.send([channel, reply.progress('pushing_file', percent)])
      }, 15000)
      plugin.store(href, file, function(fraction) {
        percent = 100 * fraction
        push.send([channel, reply.progress('pushing_file', percent)])
      })
        .finally(function() {
          clearInterval(heartbeat)
        })
        .then(function() {
          push.send([channel, reply.okay('success')])
        })
        .catch(Promise.TimeoutError, function(err) {
          log.error('Storing "%s" timed out', file, err.stack)
          push.send([channel, reply.fail('FS_ERROR_TIMEOUT')])
        })
        .catch(function(err) {
          log.warn('Unable to store "%s"', file, err.stack)
          var code = err.code && /^FS_ERROR_/.test(err.code) ? err.code : err.message
          push.send([channel, reply.fail(code)])
        })
    })

    router.on(wire.FileSystemListMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)
      adb.readdir(options.serial, message.dir)
        .then(function(files) {
          push.send([
            channel
          , reply.okay('success', files)
          ])
        })
        .catch(function(err) {
          log.warn('Unable to list directory "%s"', message.dir, err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    return plugin
  })
