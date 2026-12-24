import events from 'events'
import stream from 'stream'
import url from 'url'
import util from 'util'

import request from '@cypress/request'

import {TimeoutError, withTimeout} from '../../../../util/timeout.js'
import type Logger from '../../../../util/logger.js'
import type {Adb} from '../../../../types/device-plugins.js'
type PushTransfer = import('@devicefarmer/adbkit/dist/src/adb/sync/pushtransfer.js').default

// How long a transfer may go without a byte from storage or a progress report from adb.
export const STALL_TIMEOUT = 60000

export interface StoragePushError extends Error {
  code?: string
}

export interface StoragePushOptions {
  adb: Adb
  serial: string
  storageUrl: string
  // Path of the file in storage, resolved against storageUrl.
  href: string
  // Where the file goes on the device.
  target: string
  log: Logger.Instance
  // The code a failed download is rejected with, so callers can tell it from a device error.
  downloadErrorCode: string
  // Whether an empty file is a valid download rather than a failed one.
  allowEmpty?: boolean
  // Bytes handed to adb so far, and the size storage announced (null or NaN without one).
  onProgress?: (transferred: number, contentLength: number | null) => void
  // Stops the transfer, which then rejects with the reason of the signal.
  signal?: AbortSignal
}

// Streams a file from storage to the device. Resolves with the target once the whole file
// is on the device.
export async function pushFromStorage(options: StoragePushOptions): Promise<string> {
  var {adb, serial, target, log} = options
  const {signal} = options
  signal?.throwIfAborted()
  var resolve_!: (value: string) => void, reject_!: (err: Error) => void
    , source!: stream.Transform
  var promise = new Promise<string>(function(resolve, reject) {
    resolve_ = resolve
    reject_ = reject
  })
  // The download can fail before adb.push() hands over the transfer.
  promise.catch(function() {})

  function downloadFailed(err: StoragePushError) {
    log.error('Downloading "%s" for the device failed: %s', options.href, err.message)
    err.code = options.downloadErrorCode
    reject_(err)
  }

  var href = url.resolve(options.storageUrl, options.href)
  var req = request({
    url: href
  })

  // We need to catch the Content-Length on the fly or we risk
  // losing some of the initial chunks.
  var contentLength: number | null = null // NaN when storage sends none
  req.on('response', function(res) {
    var status = res.statusCode || 0
    if (status < 200 || status >= 300) {
      // Don't push an error page to the device as the file.
      req.abort()
      downloadFailed(new Error(util.format('Storage responded %d to %s', status, href)))
      return
    }
    contentLength = parseInt(res.headers['content-length'] as string, 10)
    // A connection that drops mid-body may not emit an error.
    res.on('close', function() {
      if (!res.complete) {
        source.destroy(new Error(util.format('Connection to %s closed early', href)))
      }
    })
  })

  var downloaded = 0
  var downloadDone = false
  var transferred = 0
  var stall: {timer?: NodeJS.Timeout, over?: boolean} = {}
  var finishIfComplete = function() {}

  // Whatever happens to the download or the device, a transfer that stops moving
  // must not leave the caller waiting for ever.
  function noteActivity() {
    clearTimeout(stall.timer)
    if (stall.over) {
      return
    }
    stall.timer = setTimeout(function() {
      reject_(new TimeoutError('Transfer of "' + target + '" stalled'))
    }, STALL_TIMEOUT)
  }

  function stopWatchingForStall() {
    stall.over = true
    clearTimeout(stall.timer)
  }
  promise.then(stopWatchingForStall, stopWatchingForStall)

  if (signal) {
    const listener = events.addAbortListener(signal, function() {
      reject_(signal.reason)
    })
    const stopListening = () => listener[Symbol.dispose]()
    promise.then(stopListening, stopListening)
  }

  // A failed push must not leave the download running.
  promise.catch(function() {
    req.abort()
    source.destroy()
  })

  // Not Readable.wrap(): it destroys the wrapper as soon as the request closes, which
  // drops a file that finished downloading before adbkit started reading it.
  source = new stream.Transform({
    transform: function(chunk: Buffer, encoding, callback) {
      downloaded += chunk.length
      noteActivity()
      callback(null, chunk)
    }
  , flush: function(callback) {
      var truncated = Number.isFinite(contentLength) && contentLength !== downloaded
      if ((downloaded === 0 && !options.allowEmpty) || truncated) {
        callback(new Error(util.format(
          'Storage sent %d of %s bytes of %s', downloaded, contentLength || 'some', href)))
        return
      }
      downloadDone = true
      finishIfComplete()
      callback()
    }
  })
  req.on('error', function(err: Error) {
    source.destroy(err)
  })
  source.on('error', downloadFailed)
  req.pipe(source)

  let transfer: PushTransfer
  try {
    transfer = await withTimeout(adb.push(serial, source, target), 10000)
  }
  catch (err) {
    // Stop the download, or a push that starts late still writes the file.
    reject_(err as Error)
    throw err
  }

  function endListener() {
    resolve_(target)
  }

  var waitingForDeviceFile = false
  function waitForDeviceFile(size: number) {
    if (waitingForDeviceFile) {
      return
    }
    waitingForDeviceFile = true
    var deadline = Date.now() + 60000
    var lastSize = -1
    ;(function check() {
      // The transfer failed or finished in the meantime.
      if (stall.over) {
        return
      }
      adb.stat(serial, target)
        .then(function(fileStats) {
          if (fileStats.size === size) {
            endListener()
          }
          else if (fileStats.size !== lastSize) {
            // The device is still writing, so the transfer has not stalled.
            lastSize = fileStats.size
            noteActivity()
            setTimeout(check, 250)
          }
          else if (Date.now() > deadline) {
            reject_(new Error(
              'Device has ' + fileStats.size + ' of ' + size + ' bytes of ' + target))
          }
          else {
            setTimeout(check, 250)
          }
        })
        .catch(function(err: Error) {
          if (Date.now() > deadline) {
            reject_(err)
          }
          else {
            setTimeout(check, 250)
          }
        })
    })()
  }

  // 'end' never fires on Node >= 16, and bytesTransferred counts bytes handed to adb, not
  // bytes written on the device: once the whole download is handed over, wait for the
  // file to reach its full size before resolving. The size comes from the download
  // itself, as storage may not send a Content-Length.
  finishIfComplete = function() {
    if (downloadDone && transferred >= downloaded) {
      waitForDeviceFile(downloaded)
    }
  }

  function progressListener(stats: PushTransfer['stats']) {
    transferred = stats.bytesTransferred
    noteActivity()
    options.onProgress?.(transferred, contentLength)
    finishIfComplete()
  }

  function errorListener(err: Error) {
    reject_(err)
  }

  transfer.on('progress', progressListener)
  transfer.on('error', errorListener)
  transfer.on('end', endListener)
  transferred = transfer.stats.bytesTransferred
  noteActivity()
  finishIfComplete()

  try {
    return await promise
  }
  catch (err) {
    // Stop feeding the device, or the push waits for the aborted download forever.
    transfer.cancel()
    throw err
  }
  finally {
    transfer.removeListener('progress', progressListener)
    transfer.removeListener('end', endListener)
    // Keep the 'error' listener: a late error from the aborted
    // download would otherwise be emitted with no listener and throw.
  }
}
