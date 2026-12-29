/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import syrup from '@devicefarmer/stf-syrup'
import _ from 'lodash'

import lifecycle from '../../../util/lifecycle.js'
import logger from '../../../util/logger.js'
import timeutil from '../../../util/timeutil.js'
import {TimeoutError, delay, withTimeout} from '../../../util/timeout.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import util from 'util'
import type {
  Adb
, CleanupPlugin
, ConnectPlugin
, DevicePluginOptions
, GroupPlugin
, InstallPlugin
, Router
, RunningInstall
, ServicePlugin
, SessionGate
, StfServiceResource
, ZmqSocket
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import pushSyrup from '../support/push.js'
import routerSyrup from '../support/router.js'
import serviceResourceSyrup from '../resources/service.js'
import groupSyrup from './group.js'
import serviceSyrup from './service.js'
import connectSyrup from './connect.js'
import installSyrup from './install.js'
import sessionGateSyrup from './session-gate.js'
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
, connectionStateCommand
, isToolboxPs
, killCommand
, parseAdbRoot
, parseDisconnected
, parseIgnoringHangup
, parsePs
, selectLeftoverProcesses
, selectNewCommands
, selectNewEntries
, shellQuote
, type DeviceProcess
} from './util/leftovers.js'
import {
  checkDeviceSettings
, readDeviceSettings
, restoreDeviceSettings
, type DeviceSettings
} from './util/device-settings.js'
import {sessionPath, type SessionRecord} from './util/session-record.js'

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
  // A session that was cut off can be given back to its owner. The processor
  // does that right after its probe, so without a restore by then, the session
  // is over.
, restoreWaitMs: 10000
  // Most restores come by then, and need no change of the reported status.
, restoreSettleMs: 1000
  // The same if no probe comes, as the processor may be busy or restarting.
, probeWaitMs: 60000
  // Switching adbd back from root ends the device worker. If the worker is
  // still there after this long, it did not work.
, unrootWaitMs: 10000
, maxUnroots: 3
  // How often to try to clean up after a session that was cut off.
, maxAttempts: 2
  // How often a device that is held back is checked again.
, holdCheckMs: 30000
  // Listing what is on the device takes about a second. A slow device next to many others on a busy
  // host can need many times that, so only one that takes this long counts as not answering.
, baselineMs: 60000
  // The settings are not worth such a wait, so without an answer they are not put back. An API
  // client waits 5 seconds for the join.
, settingsMs: 3000
  // Changing Wi-Fi can take 10 seconds. The other steps of the cleanup need time too.
, settingsRestoreMs: 20000
  // How long removing the reverse forwards may take, which a device does at once.
, reversesMs: 5000
  // How long a new session waits for its copy on the device.
, copyWaitMs: 2000
  // How long the last messages get to go out before the device worker ends.
, refusalMs: 1000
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
  , sessionPath
  , `${sessionPath}.tmp`
]

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(serviceResourceSyrup)
  .dependency(groupSyrup)
  .dependency(serviceSyrup)
  .dependency(connectSyrup)
  .dependency(installSyrup)
  .dependency(sessionGateSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , stfservice: StfServiceResource
  , group: GroupPlugin
  , service: ServicePlugin
  , connect: ConnectPlugin
  , install: InstallPlugin
  , gate: SessionGate
  , router: Router
  , push: ZmqSocket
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

    // What `adb reverse` set up stays on the device when its client is gone.
    function removeReverses() {
      let late = false
      async function ask(service: string) {
        if (late) {
          // It could remove one of the next user
          throw new Error('Out of time')
        }
        return (await adb.util.readAll(
          await adb.openLocal(options.serial, `reverse:${service}`)
        )).toString()
      }
      async function removeAll() {
        // Lines of <transport> <remote> <target>
        const list = (await ask('list-forward')).matchAll(/^\S+ (.+) (\S+)$/gm)
        for (const [, remote, target] of list) {
          // The adb server updates its record before the device does. The old target is kept under a
          // remote that no device can listen on until the forward is gone, so the two stay in step.
          await ask(`forward:keep:${target};${target}`)
          await ask(`killforward:${remote}`)
          await ask(`killforward:keep:${target}`)
        }
      }
      return withTimeout(removeAll(), cleanupTimings.reversesMs)
        .catch(function(err) {
          late = true
          log.warn('Unable to remove reverse forwards', err)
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

    // The settings before the current session, if they are to be put back
    let settings: DeviceSettings | null = null
    // Those that did not come back after the last one, which must not pass for the device's own. The
    // record of a session that is cleaned up holds only these.
    let unrestored: DeviceSettings = gate.record?.cleaned && gate.record.settings || {}

    async function readSettings() {
      settings = null
      if (!options.cleanupRestoreSettings) {
        return
      }
      try {
        const live = await withTimeout(
          readDeviceSettings(readShell, service), cleanupTimings.settingsMs)
        settings = {...checkDeviceSettings(live), ...unrestored}
      }
      catch (err) {
        log.warn('Unable to read the device settings, so they will not be put back', err)
      }
    }

    function takeOverBaseline() {
      var taken = baseline
      baselineRun++
      baseline = {pids: null, tmpEntries: null}
      return taken
    }

    // The session the last worker did not see the end of
    const cutOff = gate.record && !gate.record.cleaned ? gate.record : null

    // What is on the device now is no baseline while that session is not
    // cleaned up. Only processes are listed anew after a reboot.
    async function startingBaseline() {
      await takeBaseline()
      if (!gate.record) {
        return listPackages()
      }
      // Also after the cleanup: what could not be removed then can be later
      const packages = gate.record.packages.slice()
      if (!cutOff) {
        return packages
      }
      if (gate.bootId && cutOff.bootId === gate.bootId) {
        baseline.pids = cutOff.pids && new Set(cutOff.pids)
      }
      baseline.tmpEntries = cutOff.tmpEntries && new Set(cutOff.tmpEntries)
      return packages
    }

    // Without an answer the provider starts the worker again
    // Those of the last worker lead nowhere now, also if its session goes on
    return removeReverses()
      .then(() => withTimeout(startingBaseline(), cleanupTimings.baselineMs
      , 'Unable to list what is on the device in time'))
      .then(function(initialPackages) {
        if (!initialPackages.includes(stfservice.pkg)) {
          initialPackages.push(stfservice.pkg)
        }

        plugin.removePackages = function(signal) {
          return listPackages()
            .then(function(currentPackages) {
              if (!currentPackages.length) {
                throw new Error('pm listed no packages')
              }
              var remove = _.difference(currentPackages, initialPackages)
              return Promise.all(remove.map(function(pkg) {
                return uninstallPackage(pkg, signal)
              }))
            })
        }
        plugin.disableBluetooth = function(signal) {
          if (!options.cleanupDisableBluetooth) {
            return Promise.resolve()
          }
          log.info('Disabling Bluetooth')
          return service.disableBluetooth(signal)
        }
        plugin.cleanBluetoothBonds = function() {
          if (!options.cleanupBluetoothBonds) {
            return Promise.resolve()
          }
          log.info('Cleanup Bluetooth bonds')
          return service.cleanBluetoothBonds()
        }

        // Whether this worker may have started with a screen size or density that is gone now
        let displayRestored = false

        function restoreShell(command: string) {
          displayRestored ||= cutOff !== null && command.startsWith('wm ')
          return readShell(command)
        }

        async function restoreSettings(saved: DeviceSettings, signal: AbortSignal) {
          unrestored = saved
          const {changed, errors, left} = await restoreDeviceSettings(
            options.serial, saved, restoreShell, service, signal)
          if (changed.length) {
            log.info('Put back the device settings: %s', changed.join(', '))
          }
          for (const err of errors) {
            log.warn('Unable to put back a device setting', err)
          }
          unrestored = left
          if (Object.keys(left).length) {
            log.warn('Device settings that did not come back: %j', left)
          }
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
            .then(async function({procs, labelled}) {
              const commands = selectNewCommands(procs, pids)
              const state = commands.length ?
                await readShell(connectionStateCommand(commands)).catch(function(err) {
                  log.warn('Unable to tell which commands outlive their connection', err)
                  return ''
                }) :
                ''
              const outliving = new Set([
                ...parseIgnoringHangup(state), ...parseDisconnected(state)
              ])
              var leftovers = selectLeftoverProcesses(procs, pids, labelled, outliving)
              if (!leftovers.length || stopped(signal)) {
                return ''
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
        var released = false
        var reported = !gate.record?.unavailable
        // Whether the last cleanup got to the end, with the device still there
        var complete = false
        // Whether the last cleanup found adbd running as root, null if it could not tell
        var rootLeft: boolean | null = null

        function makeRecord(owner: string): SessionRecord {
          return {
            device: gate.device
          , bootId: gate.bootId
          , owner
          , packages: initialPackages
          , pids: baseline.pids && Array.from(baseline.pids)
          , tmpEntries: baseline.tmpEntries && Array.from(baseline.tmpEntries)
          , settings
          , rootByDefault: gate.rootByDefault
          , cleaned: false
          , unroots: 0
          , unavailable: !reported
          , restorableUntil: null
          }
        }

        group.beforeJoin(async function(_signal, _manual, {owner}) {
          if (gate.state === 'restoring') {
            // Before others hear of the owner: the web UI only takes in who uses a device that can
            // be used. It is kept for that owner, so nobody else gets it now.
            report(true)
          }
          // A session that is given back keeps its baseline
          if (gate.state === 'restoring' && gate.record) {
            return
          }
          try {
            await withTimeout(
              Promise.all([takeBaseline(), readSettings()]), cleanupTimings.baselineMs)
          }
          catch (err) {
            // The cleanup would not know what to remove, and the session could not use the device
            // either. Only a worker that got through its start can offer the device again.
            if (err instanceof TimeoutError) {
              log.fatal('The device does not answer, starting its worker again')
              gate.state = 'closed'
              setTimeout(() => lifecycle.fatal(), cleanupTimings.refusalMs)
            }
            throw err
          }
          // A slow device must not keep the user waiting. The copy is still written then.
          await Promise.race([
            gate.save(makeRecord(owner.email)), delay(cleanupTimings.copyWaitMs)
          ])
        })

        // An owner restored before this plugin loaded has no record yet
        function recordOwner(owner: {email: string}) {
          if (!gate.record) {
            gate.save(makeRecord(owner.email))
          }
          else if (gate.record.restorableUntil !== null) {
            // The session goes on
            gate.save({...gate.record, restorableUntil: null})
          }
        }
        group.on('join', recordOwner)
        group.get().then(recordOwner, function() {})

        // Tells the others whether the device can be reserved. The provider only
        // reports changes that adb sees.
        function report(available: boolean) {
          if (available && reported) {
            return
          }
          reported = available
          if (gate.record) {
            gate.save({...gate.record, unavailable: !available})
          }
          push.send([
            wireutil.global
          , wireutil.envelope(new wire.DeviceStatusMessage(
              options.serial
            , available ? wire.DeviceStatus.ONLINE : wire.DeviceStatus.CONNECTING
            , timeutil.now('nano')
            ))
          ])
        }

        async function readAdbRoot() {
          const adbRoot = parseAdbRoot(await readShell(ADB_ROOT_COMMAND))
          return {
            root: adbRoot.root
            // The property alone does not tell, as a root shell can change it
          , remove: adbRoot.requested || adbRoot.root && !gate.rootByDefault
          }
        }

        // Lets others have the device once adbd does not run as root. Until then
        // nobody gets it, also if that takes somebody to look after it.
        async function handBack(cleaned: boolean) {
          gate.state = 'closed'
          const cleanedRecord = () => ({
            ...(gate.record ?? makeRecord('')), cleaned, ...(cleaned && {settings: unrestored})
          })
          if (cleaned && displayRestored) {
            log.important('Starting the worker again, as the screen has another size now')
            report(false)
            await gate.save(cleanedRecord())
            await delay(cleanupTimings.refusalMs)
            lifecycle.fatal()
            return
          }
          for (;;) {
            const {remove} = await withTimeout(readAdbRoot(), 10000).catch(function(err) {
              log.warn('Unable to check whether adbd runs as root', err)
              return {remove: null}
            })
            if (remove === false) {
              report(true)
              // What is left otherwise is up to the next release, or the next worker
              if (cleaned) {
                gate.save(null)
              }
              gate.state = 'open'
              return
            }
            // Every time, as the provider also reports the device when adb sees a change
            report(false)
            const record = cleanedRecord()
            if (remove && record.unroots < cleanupTimings.maxUnroots) {
              log.important('Switching adbd back from root')
              gate.save({...record, unroots: record.unroots + 1})
              // The connection ends as adbd restarts, so the command never answers.
              readShell(UNROOT_COMMAND).catch(function() {})
              await delay(cleanupTimings.unrootWaitMs)
            }
            else {
              gate.save(record)
              if (remove) {
                log.error('adbd still runs as root, so the device is held back. ' +
                'Reboot it, or run `adb unroot`')
              }
              await delay(cleanupTimings.holdCheckMs)
            }
          }
        }

        group.on('leave', function() {
          if (!released) {
            return
          }
          released = false
          if (rootLeft !== false || displayRestored) {
            handBack(complete).catch(log.error.bind(log))
          }
          // Otherwise the next worker does the rest, if this one ends before the next session
          else if (complete) {
            gate.save(null)
          }
        })

        // Installs that an earlier release already waited for
        const waitedFor = new WeakSet<RunningInstall>()

        // Resolves when done, or when the time is up
        function cleanUp(signal: AbortSignal) {
          var taken = takeOverBaseline()
          const savedSettings = options.cleanupRestoreSettings && gate.record?.settings
          rootLeft = null
          complete = false
          var packagesRemoved = false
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
              .catch(function(err) {
                log.warn('Unable to check whether adbd runs as root', err)
                return {root: false, remove: null}
              })
              .then(function(adbRoot) {
                // Too late for this release, and maybe for the next one already
                if (!stop.aborted) {
                  rootLeft = adbRoot.remove
                }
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
          , removeReverses
          , function() {
              return savedSettings ? withTimeout(
                restoreSettings(savedSettings, AbortSignal.any([
                  stop, AbortSignal.timeout(cleanupTimings.settingsRestoreMs)
                ])), cleanupTimings.settingsRestoreMs
              ) : Promise.resolve()
            }
          , function() {
              // Android 10 and later only keep the service from reading the clipboard
              return service.setClipboard('', stop)
            }
          , waitForInstalls
          , removeTmpLeftovers
          , function() {
              packagesListed = true
              return plugin.removePackages(stop).then(function() {
                packagesRemoved = true
              })
            }
          , plugin.cleanBluetoothBonds
          , function() {
              return plugin.disableBluetooth(stop)
            }
          , function() {
              return plugin.cleanFolders(stop)
            }
            // The steps go on when something cannot be removed, also if that is
            // because the device went away
          , function() {
              return readAdbRoot().then(function() {
                complete = packagesRemoved && !stop.aborted
              })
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
        }

        group.beforeLeave(async function(_owner, signal) {
          released = false
          if (gate.record) {
            // It has ended, also if this worker does not get to tell
            gate.save({...gate.record, restorableUntil: 0})
          }
          await cleanUp(signal)
          released = !signal.aborted
        })

        // Waits until it is clear that the last session is not given back
        async function waitForRestore() {
          await withTimeout(probed, cleanupTimings.probeWaitMs).catch(function() {
            log.warn('No probe from the processor, going on without it')
          })
          await delay(cleanupTimings.restoreSettleMs)
          if (gate.state === 'waiting') {
            report(false)
          }
          await delay(cleanupTimings.restoreWaitMs)
          while (gate.state === 'restoring') {
            await delay(cleanupTimings.restoreWaitMs)
          }
        }

        async function finishLastSession() {
          await gate.announced
          // One that is cleaned up already is not given back
          if (gate.record?.cleaned) {
            await handBack(true)
            return
          }
          await waitForRestore()
          if (gate.state !== 'waiting') {
            if (gate.state === 'open') {
              report(true)
            }
            return
          }
          gate.state = 'closed'
          if (reported) {
            // It could not be given back
            report(false)
          }
          if (gate.record) {
            log.important('Cleaning up after "%s", whose session was cut off', gate.record.owner)
            if (options.screenReset) {
              service.pressKey('home')
            }
            await group.restoreRotation()
            const {pids, tmpEntries} = baseline
            for (let i = 0; i < cleanupTimings.maxAttempts && !complete; i++) {
              baseline = {pids, tmpEntries}
              await cleanUp(new AbortController().signal)
            }
            if (!complete) {
              log.error('Unable to clean up all that the last session left')
            }
          }
          await handBack(complete || !gate.record)
        }

        const probed = new Promise<void>(function(resolve) {
          router.on(wire.ProbeMessage, function() {
            resolve()
          })
        })
        if (cutOff && baseline.pids) {
          // From now on the processes of this boot count
          gate.save({...cutOff, bootId: gate.bootId, pids: Array.from(baseline.pids)})
        }
        if (gate.state === 'waiting' || gate.state === 'restoring') {
          if (gate.found && gate.state === 'waiting') {
            // Before the device counts as ready, as the provider did not know that it has to wait
            report(false)
          }
          finishLastSession().catch(log.error.bind(log))
        }
        else {
          // Given back while this plugin was loading
          report(true)
        }
      })
      .then(function() {
        return plugin
      })
  })
