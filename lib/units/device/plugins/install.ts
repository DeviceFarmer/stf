//
// Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
//

import {randomUUID} from 'node:crypto'
import stream from 'stream'
import url from 'url'
import util from 'util'

import syrup from '@devicefarmer/stf-syrup'
import request from '@cypress/request'
import Promise from 'bluebird'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import promiseutil from '../../../util/promiseutil.js'
type PushTransfer = import('@devicefarmer/adbkit/dist/src/adb/sync/pushtransfer.js').default
import type {Adb, DevicePluginOptions, Router, ZmqSocket} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'

// How long a transfer may go without a byte from storage or a progress report from adb.
const STALL_TIMEOUT = 60000

interface InstallError extends Error {
  code?: string
}

interface ApkManifest {
  package: string
  application: {
    launcherActivities: Array<{name: string}>
  }
}

// The error codes are available at https://github.com/android/
// platform_frameworks_base/blob/master/core/java/android/content/
// pm/PackageManager.java
function InstallationError(err: InstallError) {
  return err.code && /^INSTALL_/.test(err.code)
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  ) {
    var log = logger.createLogger('device:plugins:install')

    router.on(wire.InstallMessage, function(channel, message) {
      var manifest: ApkManifest = JSON.parse(message.manifest!)
      var pkg = manifest.package

      log.info('Installing package "%s" from "%s"', pkg, message.href)

      var reply = wireutil.reply(options.serial)

      // Installs can run at the same time, so each one needs its own file.
      var target = util.format('/data/local/tmp/_app-%s.apk', randomUUID())
      // Whether a push may have left the APK on the device. installRemote()
      // removes it after a successful install. It usually does after a failed
      // one too, but not if it never reached the device, and rm -f is cheap.
      var onDevice = false

      function installRemote(apk: string) {
        return adb.installRemote(options.serial, apk)
          .then(function(result) {
            onDevice = false
            return result
          })
      }

      function removeApp() {
        if (!onDevice) {
          return
        }
        return adb.shell(options.serial, ['rm', '-f', target])
          .then(adb.util.readAll)
          .timeout(10000)
          .catch(function(err: Error) {
            log.warn('Unable to remove "%s" from the device: %s', target, err.message)
          })
      }

      function sendProgress(data: string, progress: number) {
        push.send([
          channel
        , reply.progress(data, progress)
        ])
      }

      // The retry after an uninstall pushes the APK again without progress
      // reports: the installing_app ticks are already running by then.
      function pushApp(reportProgress = true) {
        var resolve_!: (value: string) => void, reject_!: (err: Error) => void
          , source!: stream.Transform
        onDevice = true
        var promise = new Promise<string>(function(resolve, reject) {
          resolve_ = resolve
          reject_ = reject
        })
        // The download can fail before adb.push() hands over the transfer.
        promise.catch(function() {})

        function downloadFailed(err: InstallError) {
          log.error('Downloading "%s" for the device failed: %s', message.href, err.message)
          err.code = err.code && /^INSTALL_/.test(err.code) ? err.code : 'INSTALL_ERROR_DOWNLOAD'
          reject_(err)
        }

        var href = url.resolve(options.storageUrl, message.href)
        var req = request({
          url: href
        })

        // We need to catch the Content-Length on the fly or we risk
        // losing some of the initial chunks.
        var contentLength: number | null = null // NaN when storage sends none
        req.on('response', function(res) {
          var status = res.statusCode || 0
          if (status < 200 || status >= 300) {
            // Don't push an error page to the device as the APK.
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
        // must not leave the install waiting for ever.
        function noteActivity() {
          clearTimeout(stall.timer)
          if (stall.over) {
            return
          }
          stall.timer = setTimeout(function() {
            reject_(new Promise.TimeoutError('Transfer of "' + target + '" stalled'))
          }, STALL_TIMEOUT)
        }

        function stopWatchingForStall() {
          stall.over = true
          clearTimeout(stall.timer)
        }
        promise.then(stopWatchingForStall, stopWatchingForStall)

        // A failed install must not leave the download running.
        promise.catch(function() {
          req.abort()
          source.destroy()
        })

        // Not Readable.wrap(): it destroys the wrapper as soon as the request closes, which
        // drops an APK that finished downloading before adbkit started reading it.
        source = new stream.Transform({
          transform: function(chunk: Buffer, encoding, callback) {
            downloaded += chunk.length
            noteActivity()
            callback(null, chunk)
          }
        , flush: function(callback) {
            var truncated = Number.isFinite(contentLength) && contentLength !== downloaded
            if (downloaded === 0 || truncated) {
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

        return adb.push(options.serial, source, target)
          .timeout(10000)
          .catch(function(err: Error) {
            // Stop the download, or a push that starts late still writes the file.
            reject_(err)
            throw err
          })
          .then(function(transfer) {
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
                adb.stat(options.serial, target)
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
            // file to reach its full size before installing it. The size comes from the download
            // itself, as storage may not send a Content-Length.
            finishIfComplete = function() {
              if (downloadDone && transferred >= downloaded) {
                waitForDeviceFile(downloaded)
              }
            }

            function progressListener(stats: PushTransfer['stats']) {
              transferred = stats.bytesTransferred
              noteActivity()
              if (contentLength && reportProgress) {
                // Progress 0% to 50%
                sendProgress(
                  'pushing_app'
                , 50 * Math.max(0, Math.min(1, transferred / contentLength))
                )
              }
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

            return promise
              .catch(function(err) {
                // Stop feeding the device, or the push waits for the aborted download forever.
                transfer.cancel()
                throw err
              })
              .finally(function() {
                transfer.removeListener('progress', progressListener)
                transfer.removeListener('end', endListener)
                // Keep the 'error' listener: a late error from the aborted
                // download would otherwise be emitted with no listener and throw.
              })
          })
      }

      function reinstall(apk: string) {
        return adb.uninstall(options.serial, pkg)
          .timeout(15000)
          .then(function() {
            return installRemote(apk)
              .timeout(60000 * 5)
          })
      }

      // Progress 0%
      sendProgress('pushing_app', 0)
      pushApp()
        .then(function(apk) {
          var start = 50
          var end = 90
          var guesstimate = start

          sendProgress('installing_app', guesstimate)
          return promiseutil.periodicNotify(
              installRemote(apk)
                .timeout(60000 * 5)
                .catch(function(err) {
                  switch (err.code) {
                  case 'INSTALL_FAILED_UPDATE_INCOMPATIBLE':
                  case 'INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES':
                  case 'INSTALL_FAILED_VERSION_DOWNGRADE':
                    log.info(
                      'Uninstalling "%s" first due to %s'
                    , pkg
                    , err.code
                    )
                    // installRemote() removes the APK from the device even
                    // when the install fails, so push it again. Push before
                    // uninstalling: if the push fails, the old app stays.
                    return pushApp(false).then(reinstall)
                  default:
                    return Promise.reject(err)
                  }
                })
            , 250
            , function() {
                guesstimate = Math.min(
                  end
                , guesstimate + 1.5 * (end - guesstimate) / (end - start)
                )
                sendProgress('installing_app', guesstimate)
              }
            )
        })
        .then<boolean | void>(function() {
          if (message.launch) {
            if (manifest.application.launcherActivities.length) {
              var activityName = manifest.application.launcherActivities[0]!.name

              // According to the AndroidManifest.xml documentation the dot is
              // required, but actually it isn't.
              if (activityName.indexOf('.') === -1) {
                activityName = util.format('.%s', activityName)
              }

              var launchActivity = {
                action: 'android.intent.action.MAIN'
              , component: util.format(
                  '%s/%s'
                , pkg
                , activityName
                )
              , category: ['android.intent.category.LAUNCHER']
              , flags: 0x10200000
              }

              log.info(
                'Launching activity with action "%s" on component "%s"'
              , launchActivity.action
              , launchActivity.component
              )
              // Progress 90%
              sendProgress('launching_app', 90)
              return adb.startActivity(options.serial, launchActivity)
                .timeout(30000)
            }
          }
          return Promise.resolve()
        })
        .then(function() {
          push.send([
            channel
          , reply.okay('INSTALL_SUCCEEDED')
          ])
        })
        .catch(Promise.TimeoutError, function(err) {
          log.error('Installation of package "%s" failed', pkg, err.stack)
          push.send([
            channel
          , reply.fail('INSTALL_ERROR_TIMEOUT')
          ])
        })
        .catch(InstallationError as (err: InstallError) => boolean, function(err) {
          log.important(
            'Tried to install package "%s", got "%s"'
          , pkg
          , err.code
          )
          push.send([
            channel
          , reply.fail(err.code)
          ])
        })
        .catch(function(err) {
          log.error('Installation of package "%s" failed', pkg, err.stack)
          push.send([
            channel
          , reply.fail('INSTALL_ERROR_UNKNOWN')
          ])
        })
        .finally(removeApp)
    })

    router.on(wire.UninstallMessage, function(channel, message) {
      log.info('Uninstalling "%s"', message.packageName)

      var reply = wireutil.reply(options.serial)

      adb.uninstall(options.serial, message.packageName)
        .then(function() {
          push.send([
            channel
          , reply.okay('success')
          ])
        })
        .catch(function(err) {
          log.error('Uninstallation failed', err.stack)
          push.send([
            channel
          , reply.fail('fail')
          ])
        })
    })
  })
