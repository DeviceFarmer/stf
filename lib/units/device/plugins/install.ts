//
// Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
//

import {randomUUID} from 'node:crypto'
import util from 'util'

import syrup from '@devicefarmer/stf-syrup'
import Promise from 'bluebird'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import promiseutil from '../../../util/promiseutil.js'
import type {Adb, DevicePluginOptions, Router, ZmqSocket} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import {pushFromStorage, type StoragePushError as InstallError} from './util/storage-push.js'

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
        onDevice = true
        return pushFromStorage({
          adb
        , serial: options.serial
        , storageUrl: options.storageUrl
        , href: message.href
        , target
        , log
        , downloadErrorCode: 'INSTALL_ERROR_DOWNLOAD'
        , onProgress: function(transferred, contentLength) {
            if (contentLength && reportProgress) {
              // Progress 0% to 50%
              sendProgress(
                'pushing_app'
              , 50 * Math.max(0, Math.min(1, transferred / contentLength))
              )
            }
          }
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
