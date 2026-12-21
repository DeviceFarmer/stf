/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import syrup from '@devicefarmer/stf-syrup'
import Promise from 'bluebird'
import _ from 'lodash'

import logger from '../../../util/logger.js'
import util from 'util'
import type {
  Adb
, CleanupPlugin
, DevicePluginOptions
, GroupPlugin
, ServicePlugin
, StfServiceResource
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import serviceResourceSyrup from '../resources/service.js'
import groupSyrup from './group.js'
import serviceSyrup from './service.js'
import {rotationBaselinePath} from './util/rotation-state.js'
import {SCRCPY_SERVER_DEST} from '../resources/scrcpy.js'
import {postureMarkerPath, rotationMarkerPath} from './foldable-posture.js'
import {
  PS_COMMAND
, PS_FALLBACK_COMMAND
, killCommand
, parsePs
, selectLeftoverProcesses
, selectNewEntries
, shellQuote
, type DeviceProcess
} from './util/leftovers.js'

const TMP_FOLDER = '/data/local/tmp'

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
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , stfservice: StfServiceResource
  , group: GroupPlugin
  , service: ServicePlugin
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

    function uninstallPackage(pkg: string) {
      log.info('Cleaning up package "%s"', pkg)
      return adb.uninstall(options.serial, pkg)
        .catch(function(err) {
          log.warn('Unable to clean up package "%s"', pkg, err)
          return true
        })
    }
    function removeFile(filename: string) {
      return adb
        // get file size
        .shell(options.serial, util.format('du -h %s', shellQuote(filename)))
        .then(adb.util.readAll)
        .then(function(output) {
          // output is in format: size filename. extract size;
          var size = output.toString().split('\t')[0]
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
    function cleanFolder(folder: string) {
      log.info('Cleanup %s folder', folder)
      return listFiles(folder, STF_TMP_FILES)
        .then(function(files) {
          return Promise.map(files, removeFile)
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

    function listProcesses(): Promise<DeviceProcess[]> {
      return readShell(PS_COMMAND)
        .then(function(output) {
          var procs = parsePs(output)
          return procs.length ? procs : readShell(PS_FALLBACK_COMMAND).then(parsePs)
        })
    }

    function listTmpEntries() {
      return listFiles(TMP_FOLDER)
    }

    // What was on the device when the current owner got it. Taken at join, and
    // once at startup for an owner restored before this plugin loaded.
    var baseline = {
      pids: null as Set<number> | null
    , tmpEntries: null as Set<string> | null
    }

    function takeBaseline() {
      return Promise.all([
        listProcesses()
          .then(function(procs) {
            baseline.pids = new Set(procs.map(function(proc) {
              return proc.pid
            }))
          })
          .catch(function(err) {
            baseline.pids = null
            log.warn('Unable to list processes for cleanup', err)
          })
      , listTmpEntries()
          .then(function(entries) {
            baseline.tmpEntries = new Set(entries)
          })
          .catch(function(err) {
            baseline.tmpEntries = null
            log.warn('Unable to list %s for cleanup', TMP_FOLDER, err)
          })
      ])
    }

    return takeBaseline()
      .then(listPackages)
      .then(function(initialPackages) {
        initialPackages.push(stfservice.pkg)

        plugin.removePackages = function() {
          return listPackages()
            .then(function(currentPackages) {
              var remove = _.difference(currentPackages, initialPackages)
              return Promise.map(remove, uninstallPackage)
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

        plugin.cleanFolders = function() {
          return Promise.each(options.cleanupFolder, cleanFolder)
        }

        // Background processes started over adb (`adb shell 'cmd &'`) outlive
        // the session, and a leftover one can hold resources such as
        // UiAutomation that the next user needs.
        plugin.killLeftoverProcesses = function(pids) {
          return listProcesses()
            .then(function(procs) {
              var leftovers = selectLeftoverProcesses(procs, pids)
              if (!leftovers.length) {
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

        plugin.removeTmpLeftovers = function(entries) {
          return listTmpEntries()
            .then(function(current) {
              return Promise.map(selectNewEntries(entries, current, STF_TMP_FILES), removeFile)
            })
        }

        // The group plugin does not wait for cleanup, so the next owner can
        // join while it still runs. Each join starts a new generation: leftover
        // steps of an older one would take the new owner's processes and files
        // for leftovers, so they are skipped instead, and what they would have
        // removed lands in the new owner's baseline.
        var generation = 0

        group.on('join', function() {
          generation++
          takeBaseline()
        })

        group.on('leave', function() {
          var left = generation
          var pids = baseline.pids
          var tmpEntries = baseline.tmpEntries
          baseline.pids = null
          baseline.tmpEntries = null

          function leftovers<T>(snapshot: T | null, step: (snapshot: T) => Promise<unknown>) {
            return function() {
              if (!snapshot) {
                return Promise.resolve()
              }
              if (left !== generation) {
                log.info('Skipping leftover cleanup, the device has a new owner')
                return Promise.resolve()
              }
              return step(snapshot)
            }
          }

          Promise.each([
              leftovers(pids, plugin.killLeftoverProcesses)
            , leftovers(tmpEntries, plugin.removeTmpLeftovers)
            , plugin.removePackages
            , plugin.cleanBluetoothBonds
            , plugin.disableBluetooth
            , plugin.cleanFolders
          ], function(fn: () => Promise<unknown>) {
            // One failing step must not skip the others.
            return Promise.resolve()
              .then(fn)
              .catch(function(err) {
                log.warn('Cleanup step failed', err)
              })
          })
            .then(function() {
              log.info('Cleanup done')
            })
        })
      })
      .return(plugin)
  })
