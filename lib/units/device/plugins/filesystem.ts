import {randomUUID} from 'node:crypto'
import path from 'path'
import {Transform, pipeline} from 'stream'
import util from 'util'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {TimeoutError, openWithTimeout, withTimeout} from '../../../util/timeout.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import type {
  Adb
, DevicePluginOptions
, FilesystemPlugin
, GroupPlugin
, Router
, StoragePlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import storageSyrup from '../support/storage.js'
import groupSyrup from './group.js'
import {followSession} from './util/session.js'
import {STALL_TIMEOUT, pushFromStorage} from './util/storage-push.js'

type Sync = Awaited<ReturnType<ReturnType<Adb['client']['getDevice']>['syncService']>>

const OPEN_TIMEOUT = 30000
// The device reports no progress while it lists a directory, and a big one can take long
const LIST_TIMEOUT = 120000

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

// Once the storage has the whole file, it can still have to convert it or send it on to S3
function answerTimeout(size: number) {
  return 300000 + size / 1000
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(storageSyrup)
  .dependency(groupSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , storage: StoragePlugin
  , group: GroupPlugin
  ) {
    var log = logger.createLogger('device:plugins:filesystem')
    var plugin = Object.create(null) as FilesystemPlugin
    const session = followSession(group)

    // Closes the connection to the device also when the time is up, which adb.stat() and
    // adb.readdir() can't do.
    async function withSync<T>(
      run: (sync: Sync) => Promise<T>
    , timeoutMs: number
    , message: string
    ): Promise<T> {
      const opening = adb.client.getDevice(options.serial).syncService()
      const sync = await withTimeout(opening, OPEN_TIMEOUT, message).catch(function(err) {
        opening.then(late => late.end(), () => {})
        throw err
      })
      try {
        return await withTimeout(run(sync), timeoutMs, message)
      }
      finally {
        sync.end()
      }
    }

    plugin.retrieve = async function(file) {
      log.info('Retrieving file "%s"', file)

      const message = 'The device did not send the file in time'
      // Fails for a missing file. The size is not used: it can be wrong, as for files in /proc.
      await withSync(sync => sync.stat(file), OPEN_TIMEOUT, message)
      const transfer = await openWithTimeout(
        adb.pull(options.serial, file), OPEN_TIMEOUT, message)

      // A big file may take hours, but not stop moving. Data goes through here only when the
      // storage has taken what came before it.
      const stop = new AbortController()
      let received = 0
      let timer: NodeJS.Timeout
      function expectProgress(timeoutMs: number) {
        clearTimeout(timer)
        timer = setTimeout(function() {
          const storageIsLate = transfer.writableEnded || passing.readableLength > 0
          stop.abort(new TimeoutError(
            storageIsLate ? 'The storage did not take the file in time' : message))
        }, timeoutMs)
      }
      const passing = new Transform({
        transform: function(chunk: Buffer, _encoding, callback) {
          received += chunk.length
          expectProgress(STALL_TIMEOUT)
          callback(null, chunk)
        }
      })
      passing.on('end', () => expectProgress(answerTimeout(received)))
      expectProgress(STALL_TIMEOUT)
      pipeline(transfer, passing, function(err) {
        if (err) {
          stop.abort(err)
        }
      })

      // We may have add new storage plugins for various file types
      // in the future, and add proper detection for the mimetype.
      // But for now, let's just use application/octet-stream for
      // everything like it's 2001.
      try {
        return await storage.store('blob', passing, {
          filename: path.basename(file)
        , contentType: 'application/octet-stream'
        }, stop.signal)
      }
      finally {
        passing.destroy()
        transfer.destroy()
        clearTimeout(timer!)
      }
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
    plugin.store = async function(href, file, onProgress, signal) {
      var dir = path.posix.dirname(file)
      var temp = path.posix.join(dir, '.stf-upload-' + randomUUID())
      log.info('Storing "%s" as "%s"', href, file)

      try {
        await pushFromStorage({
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
        , signal
        })

        const target = shellQuote(file)
        // mv into an existing directory would move the file inside it instead. No -f: old
        // toolbox mv takes no options, and without a terminal mv replaces files unasked.
        const output = await withTimeout(adb.shell(options.serial, util.format(
          'if [ -d %s ]; then echo STF_IS_DIR; else mv %s %s 2>&1 && echo STF_OK; fi'
        , target
        , shellQuote(temp)
        , target
        )).then(adb.util.readAll), 30000)
        const result = output.toString().trim()
        if (result === 'STF_IS_DIR') {
          throw Object.assign(
            new Error('A directory with that name exists'), {code: 'FS_ERROR_IS_DIR'})
        }
        if (!/(^|\n)STF_OK$/.test(result)) {
          // Name the file the user chose, not the hidden one it was pushed to.
          throw new Error(result.split(temp).join(file) || 'Unable to move the file in place')
        }
        return file
      }
      catch (err) {
        try {
          await withTimeout(
            adb.shell(options.serial, ['rm', '-f', temp]).then(adb.util.readAll), 10000)
        }
        catch (rmErr) {
          log.warn('Unable to remove "%s" from the device: %s', temp, (rmErr as Error).message)
        }
        throw err
      }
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
      }, session())
        .finally(function() {
          clearInterval(heartbeat)
        })
        .then(function() {
          push.send([channel, reply.okay('success')])
        })
        .catch(function(err) {
          if (err instanceof TimeoutError) {
            log.error('Storing "%s" timed out', file, err.stack)
            push.send([channel, reply.fail('FS_ERROR_TIMEOUT')])
            return
          }
          log.warn('Unable to store "%s"', file, err.stack)
          var code = err.code && /^FS_ERROR_/.test(err.code) ? err.code : err.message
          push.send([channel, reply.fail(code)])
        })
    })

    router.on(wire.FileSystemListMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)
      withSync(
        sync => sync.readdir(message.dir)
      , LIST_TIMEOUT
      , 'The device did not list the directory in time'
      )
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
