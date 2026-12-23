/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import syrup from '@devicefarmer/stf-syrup'
import _ from 'lodash'

import logger from '../../../util/logger.js'
import {delay, withTimeout} from '../../../util/timeout.js'
import util from 'util'
import type {
  Adb
, CleanupPlugin
, ConnectPlugin
, DevicePluginOptions
, GroupPlugin
, InstallPlugin
, RunningInstall
, ServicePlugin
, StfServiceResource
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import serviceResourceSyrup from '../resources/service.js'
import groupSyrup from './group.js'
import serviceSyrup from './service.js'
import connectSyrup from './connect.js'
import installSyrup from './install.js'
import {rotationBaselinePath} from './util/rotation-state.js'
import {SCRCPY_SERVER_DEST} from '../resources/scrcpy.js'
import {deviceCleanupTimeoutMs} from '../../../util/cleanup-timeout.js'
import {postureMarkerPath, rotationMarkerPath} from './foldable-posture.js'
import {
  ADB_ROOT_COMMAND
, PS_COMMAND
, PS_FALLBACK_COMMAND
, PS_LABEL_COMMAND
, UNROOT_COMMAND
, isToolboxPs
, killCommand
, parseAdbRoot
, parsePs
, selectLeftoverProcesses
, selectNewEntries
, shellQuote
, type DeviceProcess
} from './util/leftovers.js'

const TMP_FOLDER = '/data/local/tmp'

export const cleanupTimings = {
  // How long adbd gets to end the shells of a closed Remote ADB connection, so
  // that what they started in the background is reparented to init before ps.
  orphanSettleMs: 1000
  // An install under way at release cannot be stopped, so cleanup waits this
  // long for it to end, and then goes on to leave time for the other steps.
, installWaitMs: 30000
  // Release waits for cleanup. A device that does not answer must not stay
  // owned, so cleanup stops after this long and the device is released.
, timeoutMs: deviceCleanupTimeoutMs
}

// What is left of a cleanup that ran out of time must not touch the next owner.
function stopped(signal?: AbortSignal) {
  return !!signal && signal.aborted
}

// Files STF itself keeps in /data/local/tmp, some of them written mid-session
// (the scrcpy server on first H.264 use, rotation and posture markers).
const STF_TMP_FILES = [
    '/data/local/tmp/minicap.apk'
  , '/data/local/tmp/minicap'
  , '/data/local/tmp/minicap.so'
  , '/data/local/tmp/minitouch'
  , '/data/local/tmp/minirev'
  , SCRCPY_SERVER_DEST
  , rotationBaselinePath
  , `${rotationBaselinePath}.tmp`
  , postureMarkerPath
  , rotationMarkerPath
]

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(serviceResourceSyrup)
  .dependency(groupSyrup)
  .dependency(serviceSyrup)
  .dependency(connectSyrup)
  .dependency(installSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , stfservice: StfServiceResource
  , group: GroupPlugin
  , service: ServicePlugin
  , connect: ConnectPlugin
  , install: InstallPlugin
  ) {
    var log = logger.createLogger('device:plugins:cleanup')
    var plugin = Object.create(null) as CleanupPlugin
    if (!options.cleanup) {
      return plugin
    }

    // ignore system folders. This is to prevent accidental deletion of system files.
    // It's admin's responsibility to set correct cleanup folders.
    var systemFolders = [
        '/system'
      , '/boot'
      , '/proc'
      , '/vendor'
      , '/dev'
      , '/sys'
    ]
    // if folder starts with system folder, throw an error and stop provider.
    // this is to prevent accidental deletion of system files.
    options.cleanupFolder.forEach(function(folder) {
      if (systemFolders.some(function(systemFolder) {
        return folder.startsWith(systemFolder)
      })) {
        log.warn('Warning, Tried to clean system folder. Ignoring: %s', folder)
        throw new Error(util.format('Cleanup %s is not allowed!', folder))
      }
    })
    log.info('Cleanup folders: %j', options.cleanupFolder)

    function listPackages() {
      return adb.getPackages(options.serial)
    }

    function uninstallPackage(pkg: string, signal?: AbortSignal) {
      if (stopped(signal)) {
        return Promise.resolve(false)
      }
      log.info('Cleaning up package "%s"', pkg)
      return adb.uninstall(options.serial, pkg)
        .catch(function(err) {
          log.warn('Unable to clean up package "%s"', pkg, err)
          return true
        })
    }
    function removeFile(filename: string, signal?: AbortSignal) {
      if (stopped(signal)) {
        return Promise.resolve()
      }
      return adb
        // get file size
        .shell(options.serial, util.format('du -h %s', shellQuote(filename)))
        .then(adb.util.readAll)
        .then(function(output) {
          // output is in format: size filename. extract size;
          var size = output.toString().split('\t')[0]
          if (stopped(signal)) {
            return Promise.resolve(Buffer.alloc(0))
          }
          log.info('Removing %s (%s)', filename, size)
          return adb
            .shell(options.serial, util.format('rm -rf %s', shellQuote(filename)))
            .then(adb.util.readAll)
        })
        .catch(function(err) {
          log.warn(util.format('Unable to clean %s folder', filename), err)
        })
    }
    function listFiles(folder: string, ignoreFiles: string[] = []) {
       return adb.readdir(options.serial, folder)
            .then(function(files) {
              // drop . and .. from list
              return files.filter(function(file) {
                return file.name !== '.' && file.name !== '..'
              })
            })
            .then(function(files) {
              return files.map(function(file) {
                return util.format('%s/%s', folder, file.name)
              })
            })
           .then(function(files) {
              return files.filter(function(file) {
                return !ignoreFiles.includes(file)
              })
           })
    }
    function cleanFolder(folder: string, signal?: AbortSignal) {
      log.info('Cleanup %s folder', folder)
      return listFiles(folder, STF_TMP_FILES)
        .then(function(files) {
          return Promise.all(files.map(function(file) {
            return removeFile(file, signal)
          }))
        })
        .catch(function(err) {
          log.warn('Unable to clean %s folder', folder, err)
        })
    }

    function readShell(command: string) {
      return adb.shell(options.serial, command)
        .then(adb.util.readAll)
        .then(function(output) {
          return output.toString()
        })
    }

    function nonEmpty(procs: DeviceProcess[]) {
      if (!procs.length) {
        throw new Error('ps listed no processes')
      }
      return procs
    }

    function listProcesses(): Promise<DeviceProcess[]> {
      return readShell(PS_COMMAND)
        .then(function(output) {
          var procs = parsePs(output)
          if (procs.length || !isToolboxPs(output)) {
            return nonEmpty(procs)
          }
          return readShell(PS_FALLBACK_COMMAND).then(parsePs).then(nonEmpty)
        })
    }

    function listTmpEntries() {
      return listFiles(TMP_FOLDER)
    }

    interface Baseline {
      pids: Set<number> | null
      tmpEntries: Set<string> | null
    }

    // What was on the device when the current owner got it. Taken before each
    // join, and once at startup for an owner restored before this plugin loaded.
    var baseline: Baseline = {pids: null, tmpEntries: null}
    // Only the newest listing may set the baseline: the one from startup can
    // still be running when the first join or leave comes.
    var baselineRun = 0

    function takeBaseline() {
      var run = ++baselineRun
      return Promise.all([
        listProcesses()
          .then(function(procs) {
            return new Set(procs.map(function(proc) {
              return proc.pid
            }))
          })
          .catch(function(err) {
            log.warn('Unable to list processes for cleanup', err)
            return null
          })
      , listTmpEntries()
          .then(function(entries) {
            return new Set(entries)
          })
          .catch(function(err) {
            log.warn('Unable to list %s for cleanup', TMP_FOLDER, err)
            return null
          })
      ])
        .then(function([pids, tmpEntries]) {
          if (run === baselineRun) {
            baseline = {pids, tmpEntries}
          }
        })
    }

    function takeOverBaseline() {
      var taken = baseline
      baselineRun++
      baseline = {pids: null, tmpEntries: null}
      return taken
    }

    return takeBaseline()
      .then(listPackages)
      .then(function(initialPackages) {
        initialPackages.push(stfservice.pkg)

        plugin.removePackages = function(signal) {
          return listPackages()
            .then(function(currentPackages) {
              var remove = _.difference(currentPackages, initialPackages)
              return Promise.all(remove.map(function(pkg) {
                return uninstallPackage(pkg, signal)
              }))
            })
        }
        plugin.disableBluetooth = function() {
          if (!options.cleanupDisableBluetooth) {
            return Promise.resolve()
          }
          return service.getBluetoothStatus()
            .then(function(enabled) {
              if (enabled) {
                log.info('Disabling Bluetooth')
                return service.setBluetoothEnabled(false)
              }
              return Promise.resolve()
            })
        }
        plugin.cleanBluetoothBonds = function() {
          if (!options.cleanupBluetoothBonds) {
            return Promise.resolve()
          }
          log.info('Cleanup Bluetooth bonds')
          return service.cleanBluetoothBonds()
        }

        plugin.cleanFolders = async function(signal) {
          for (const folder of options.cleanupFolder) {
            await cleanFolder(folder, signal)
          }
        }

        // Background processes started over adb (`adb shell 'cmd &'`) outlive
        // the session, and a leftover one can hold resources such as
        // UiAutomation that the next user needs.
        // Labels tell root leftovers from root services. Without them, only
        // shell-uid leftovers are found.
        interface Listing {
          procs: DeviceProcess[]
          labelled: boolean
        }

        function listLabelledProcesses(): Promise<Listing> {
          return readShell(PS_LABEL_COMMAND)
            .then(function(output): Promise<Listing> | Listing {
              var procs = parsePs(output)
              if (procs.some(function(proc) {
                return 'label' in proc
              })) {
                return {procs, labelled: true}
              }
              return listProcesses().then(function(listed) {
                return {procs: listed, labelled: false}
              })
            })
        }

        plugin.killLeftoverProcesses = function(pids, signal, root) {
          return (root ? listLabelledProcesses() : listProcesses().then(function(procs): Listing {
            return {procs, labelled: false}
          }))
            .then(function({procs, labelled}) {
              var leftovers = selectLeftoverProcesses(procs, pids, labelled)
              if (!leftovers.length || stopped(signal)) {
                return Promise.resolve('')
              }
              leftovers.forEach(function(proc) {
                log.info('Killing leftover process %d "%s"', proc.pid, proc.name)
              })
              return readShell(killCommand(leftovers.map(function(proc) {
                return proc.pid
              })))
            })
        }

        plugin.removeTmpLeftovers = function(entries, signal) {
          return listTmpEntries()
            .then(function(current) {
              const added = selectNewEntries(entries, current, STF_TMP_FILES)
              return Promise.all(added.map(function(file) {
                return removeFile(file, signal)
              }))
            })
        }

        // The group plugin waits for both hooks: the baseline is complete
        // before the owner gets the device, and the next owner cannot join
        // before this cleanup is done.
        // A session that ran `adb root` hands adbd back as it found it, after
        // the release: adbd restarts, and the device worker with it.
        var unrootAfterLeave = false
        var unrooting = false

        group.beforeJoin(function() {
          if (unrooting) {
            return Promise.reject(new Error('adbd is switching back from root'))
          }
          return takeBaseline()
        })

        group.on('leave', function() {
          if (!unrootAfterLeave) {
            return
          }
          unrootAfterLeave = false
          unrooting = true
          log.important('Switching adbd back from root')
          // The connection ends as adbd restarts, so the command never answers.
          readShell(UNROOT_COMMAND).catch(function() {
            return ''
          })
        })

        function readAdbRoot() {
          return readShell(ADB_ROOT_COMMAND)
            .then(parseAdbRoot)
            .catch(function(err) {
              log.warn('Unable to check whether adbd runs as root', err)
              return {requested: false, root: false}
            })
        }

        // Installs that an earlier release already waited for
        const waitedFor = new WeakSet<RunningInstall>()

        group.beforeLeave(function(_owner, signal) {
          var taken = takeOverBaseline()
          unrootAfterLeave = false
          var stop = AbortSignal.any([signal, AbortSignal.timeout(cleanupTimings.timeoutMs)])
          var abandoned = new Promise<void>(function(resolve) {
            stop.addEventListener('abort', function() {
              resolve()
            }, {once: true})
          })

          const installs = install.running().filter((running) => !waitedFor.has(running))
          var packagesListed = false
          installs.forEach(function(running) {
            waitedFor.add(running)
            running.settled.then(function(installed) {
              // Too late for the list of packages, so it is removed on its own, unless the next
              // owner asked for the same app
              if (installed && (packagesListed || stop.aborted) && !signal.aborted &&
                  !install.isRequested(running.pkg) && !initialPackages.includes(running.pkg)) {
                uninstallPackage(running.pkg)
              }
            })
          })

          function killLeftovers() {
            // The owner's Remote ADB connection ends first: until then, what
            // its shells run in the background is not an orphan yet.
            return connect.stop()
              .then(readAdbRoot)
              .then(function(adbRoot) {
                unrootAfterLeave = adbRoot.requested && !stop.aborted
                const pids = taken.pids
                return pids ?
                  delay(cleanupTimings.orphanSettleMs).then(function() {
                    return plugin.killLeftoverProcesses(pids, stop, adbRoot.root)
                  }) :
                  Promise.resolve()
              })
          }

          // Until its installs end, an app the session asked for can still appear.
          function waitForInstalls() {
            return withTimeout(
              Promise.all(installs.map(({settled}) => settled)), cleanupTimings.installWaitMs
            )
              .catch(function() {
                log.warn('Installs are still running, going on with the cleanup')
              })
          }

          function removeTmpLeftovers() {
            const entries = taken.tmpEntries
            return entries ? plugin.removeTmpLeftovers(entries, stop) : Promise.resolve()
          }

          var steps: Array<() => PromiseLike<unknown>> = [
            killLeftovers
          , waitForInstalls
          , removeTmpLeftovers
          , function() {
              packagesListed = true
              return plugin.removePackages(stop)
            }
          , plugin.cleanBluetoothBonds
          , plugin.disableBluetooth
          , function() {
              return plugin.cleanFolders(stop)
            }
          ]

          async function runSteps() {
            for (const fn of steps) {
              if (stop.aborted) {
                return
              }
              // One failing step must not skip the others.
              try {
                await fn()
              }
              catch (err) {
                log.warn('Cleanup step failed', err)
              }
            }
          }

          return Promise.race([runSteps(), abandoned])
            .then(function() {
              if (signal.aborted) {
                return
              }
              if (stop.aborted) {
                log.warn(
                  'Cleanup did not finish in %dms, releasing anyway', cleanupTimings.timeoutMs
                )
                return
              }
              log.info('Cleanup done')
            })
        })
      })
      .then(function() {
        return plugin
      })
  })
