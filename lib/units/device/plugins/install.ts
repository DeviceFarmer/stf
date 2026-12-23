//
// Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
//

import {randomUUID} from 'node:crypto'
import {text} from 'node:stream/consumers'
import util from 'util'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {TimeoutError, withTimeout} from '../../../util/timeout.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import promiseutil from '../../../util/promiseutil.js'
import type {Adb, DevicePluginOptions, Router, ZmqSocket} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import {pushFromStorage, type StoragePushError as InstallError} from './util/storage-push.js'

interface Launcher {
  name: string
  enabled?: boolean | string
}

interface ApkManifest {
  package: string
  application?: {
    launcherActivities?: Launcher[]
  }
}

const mainAction = 'android.intent.action.MAIN'
const launcherCategory = 'android.intent.category.LAUNCHER'

// Compare bare, relative and fully qualified names in Android's short component format.
function component(pkg: string, name: string) {
  const shortName = name.startsWith(pkg + '.') ? name.slice(pkg.length) : name
  return pkg + '/' + (shortName.includes('.') ? shortName : '.' + shortName)
}

// The error codes are available at https://github.com/android/
// platform_frameworks_base/blob/master/core/java/android/content/
// pm/PackageManager.java
function isInstallationError(err: InstallError) {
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

    async function findLauncher(pkg: string, launchers: Launcher[]) {
      // An update can keep an icon enabled on the device that is disabled in the APK.
      let output: string
      try {
        const stream = await adb.client.getDevice(options.serial).shell([
          'cmd', 'package', 'query-activities', '--components'
        , '-a', mainAction, '-c', launcherCategory, '-p', pkg
        ], {signal: AbortSignal.timeout(3000)})
        output = (await text(stream)).trim()
      }
      catch (err) {
        log.warn('Unable to query launcher activities for "%s": %s', pkg, err)
        // A transport failure leaves the active launcher unknown after an update.
        return null
      }

      const lines = output.split(/\r?\n/).map(line => line.trim())
      const active = new Set<string>()
      for (const line of lines) {
        const match = /^([^/\s]+)\/([^/\s]+)$/.exec(line)
        if (match) {
          active.add(component(match[1]!, match[2]!))
        }
      }
      // Older versions of Android lack query-activities. Only use manifest defaults
      // when the query was unavailable, never to override a device's answer.
      if (!active.size && !lines.includes('No activities found')) {
        return launchers.find(activity => activity.enabled !== false)
      }
      return launchers.find(activity => active.has(component(pkg, activity.name)))
    }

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

      async function installRemote(apk: string) {
        await withTimeout(adb.installRemote(options.serial, apk), 60000 * 5)
        onDevice = false
      }

      async function removeApp() {
        if (!onDevice) {
          return
        }
        try {
          await withTimeout(
            adb.shell(options.serial, ['rm', '-f', target]).then(adb.util.readAll), 10000)
        }
        catch (err) {
          log.warn('Unable to remove "%s" from the device: %s', target, (err as Error).message)
        }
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

      async function installOrReplace(apk: string) {
        try {
          await installRemote(apk)
        }
        catch (err) {
          const {code} = err as InstallError
          switch (code) {
          case 'INSTALL_FAILED_UPDATE_INCOMPATIBLE':
          case 'INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES':
          case 'INSTALL_FAILED_VERSION_DOWNGRADE':
            log.info('Uninstalling "%s" first due to %s', pkg, code)
            // installRemote() removes the APK from the device even
            // when the install fails, so push it again. Push before
            // uninstalling: if the push fails, the old app stays.
            await pushApp(false)
            await withTimeout(adb.uninstall(options.serial, pkg), 15000)
            await installRemote(apk)
            break
          default:
            throw err
          }
        }
      }

      async function launch() {
        const launchers = manifest.application?.launcherActivities
        if (!message.launch || !launchers?.length) {
          return
        }
        const activity = await findLauncher(pkg, launchers)
        if (!activity) {
          return
        }
        const launchComponent = component(pkg, activity.name)
        log.info('Launching activity with action "%s" on component "%s"',
          mainAction, launchComponent)
        sendProgress('launching_app', 90)
        await withTimeout(adb.startActivity(options.serial, {
          action: mainAction
        , component: launchComponent
        , category: [launcherCategory]
        , flags: 0x10200000
        }), 30000)
      }

      async function install() {
        const apk = await pushApp()
        const start = 50
        const end = 90
        let guesstimate = start

        sendProgress('installing_app', guesstimate)
        await promiseutil.periodicNotify(
          installOrReplace(apk)
        , 250
        , function() {
            guesstimate = Math.min(
              end
            , guesstimate + 1.5 * (end - guesstimate) / (end - start)
            )
            sendProgress('installing_app', guesstimate)
          }
        )
        await launch()
      }

      // Logs why the installation failed, and returns the code to reply with
      function failureCode(err: InstallError) {
        if (err instanceof TimeoutError) {
          log.error('Installation of package "%s" failed', pkg, err.stack)
          return 'INSTALL_ERROR_TIMEOUT'
        }
        if (isInstallationError(err)) {
          log.important(
            'Tried to install package "%s", got "%s"'
          , pkg
          , err.code
          )
          return err.code
        }
        log.error('Installation of package "%s" failed', pkg, err.stack)
        return 'INSTALL_ERROR_UNKNOWN'
      }

      // Progress 0%
      sendProgress('pushing_app', 0)
      install()
        .then(function() {
          push.send([
            channel
          , reply.okay('INSTALL_SUCCEEDED')
          ])
        })
        .catch(function(err) {
          push.send([
            channel
          , reply.fail(failureCode(err))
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
