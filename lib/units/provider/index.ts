/**
* Copyright © 2024-2025 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import _ from 'lodash'
import EventEmitter from 'eventemitter3'

import logger from '../../util/logger.js'
import wire from '../../wire/index.js'
import wireutil from '../../wire/util.js'
import wirerouter from '../../wire/router.js'
import procutil from '../../util/procutil.js'
import lifecycle from '../../util/lifecycle.js'
import srv from '../../util/srv.js'
import zmqutil from '../../util/zmqutil.js'

import {
  isSessionMessage
, type SessionRecord
, type SessionReply
} from '../device/plugins/util/session-record.js'
import deviceutil from '../../util/deviceutil.js'
import timeutil from '../../util/timeutil.js'
import trackDevices, {type DeviceTracker} from './tracker.js'
import type {ChildProcess, Serializable} from 'child_process'
import type {Device} from '@devicefarmer/adbkit'
import type adbutil from '../../util/adbutil.js'
import type {ProviderOptions} from '../../types/provider.js'

var require = createRequire(import.meta.url)

// A worker that ends by itself starts again after this long, twice as long each time it ends again
// soon, up to the maximum. It counts from the beginning again once a worker was ready for a while.
const RESTART_DELAY = 500
const MAX_RESTART_DELAY = 60 * 1000
const STABLE_TIME = 60 * 1000

interface WorkerPromise extends Promise<void> {
  // Settles once the worker is gone or given up on, and never fails
  stop(): Promise<void>
  // Settles once the provider has forgotten the worker
  released: Promise<void>
}

interface TrackedDevice extends Device {
  present?: boolean
}

export default function(options: ProviderOptions) {
  var log = logger.createLogger('provider')
  var client: ReturnType<typeof adbutil> = require('../../util/adbutil.js').default(options)
  var workers: {[serial: string]: WorkerPromise} = {}
  // Sessions a device was not cleaned up after yet, for the next worker of the device. Kept here as
  // the worker, or the device, can go away in the middle of a session.
  var sessions = new Map<string, SessionRecord>()
  // Devices whose introduction is over
  const registered = new Set<string>()
  // Set when the provider shuts down; no new workers are started after that
  var ending = false
  var solo = wireutil.makePrivateChannel()
  var lists = {
    all: [] as string[]
  , ready: [] as string[]
  , waiting: [] as string[]
  }
  var totalsTimer: NodeJS.Timeout | undefined

  // To make sure that we always bind the same type of service to the same
  // port, we must ensure that we allocate ports in fixed groups.
  var ports = options.ports.slice(
    0
  , options.ports.length - options.ports.length % 4
  )

  // Information about total devices
  var delayedTotals = (function() {
    function totals() {
      if (lists.waiting.length) {
        log.info(
          'Providing %d of %d device(s); waiting for "%s"'
        , lists.ready.length
        , lists.all.length
        , lists.waiting.join('", "')
        )

        delayedTotals()
      }
      else if (lists.ready.length < lists.all.length) {
        log.info(
          'Providing all %d of %d device(s); ignoring "%s"'
        , lists.ready.length
        , lists.all.length
        , _.difference(lists.all, lists.ready).join('", "')
        )
      }
      else {
        log.info(
          'Providing all %d device(s)'
        , lists.all.length
        )
      }
    }

    return function() {
      clearTimeout(totalsTimer)
      totalsTimer = setTimeout(totals, 10000)
    }
  })()

  // Output
  var push = zmqutil.socket('push')
  Promise.all(options.endpoints.push.map(async function(endpoint) {
    return srv.resolve(endpoint).then(function(records) {
      return srv.attempt(records, function(record) {
        log.info('Sending output to "%s"', record.url)
        push.connect(record.url)
        return Promise.resolve(true)
      })
    })
  }))
  .catch(function(err) {
    log.fatal('Unable to connect to push endpoint', err)
    lifecycle.fatal()
  })

  // Input
  var sub = zmqutil.socket('sub')
  Promise.all(options.endpoints.sub.map(async function(endpoint) {
    return srv.resolve(endpoint).then(function(records) {
      return srv.attempt(records, function(record) {
        log.info('Receiving input from "%s"', record.url)
        sub.connect(record.url)
        return Promise.resolve(true)
      })
    })
  }))
  .catch(function(err) {
    log.fatal('Unable to connect to sub endpoint', err)
    lifecycle.fatal()
  })

  // Establish always-on channels
  ;[solo].forEach(function(channel) {
    log.info('Subscribing to permanent channel "%s"', channel)
    sub.subscribe(channel)
  })

  // Track and manage devices
  function manageDevices(tracker: DeviceTracker) {
    // This can happen when ADB doesn't have a good connection to
    // the device
    function isWeirdUnusableDevice(device: Device) {
      return device.id === '????????????'
    }

    // Check whether the device is remote (i.e. if we're connecting to
    // an IP address (or hostname) and port pair).
    function isRemoteDevice(device: Device) {
      return device.id.indexOf(':') !== -1
    }

    // Helper for ignoring unwanted devices
    function filterDevice(listener: (device: TrackedDevice) => void) {
      return function(device: TrackedDevice) {
        if (isWeirdUnusableDevice(device)) {
          log.warn('ADB lists a weird device: "%s"', device.id)
          return false
        }
        if (!options.allowRemote && isRemoteDevice(device)) {
          log.info(
            'Filtered out remote device "%s", use --allow-remote to override'
          , device.id
          )
          return false
        }
        if (options.filter && !options.filter(device)) {
          log.info('Filtered out device "%s"', device.id)
          return false
        }
        return listener(device)
      }
    }

    // To make things easier, we're going to cheat a little, and make all
    // device events go to their own EventEmitters. This way we can keep all
    // device data in the same scope.
    var flippedTracker = new (EventEmitter as unknown as typeof EventEmitter.default)()

    // Status of the device for the wire. Warns about adb states that STF
    // does not know, such as recovery, bootloader or "no permissions", since
    // they are reported as offline.
    function deviceStatus(device: TrackedDevice) {
      if (!wireutil.isKnownAdbState(device.type)) {
        log.warn(
          'Device "%s" is in unsupported adb state "%s", reporting it as ' +
          'offline; it cannot be used until adb reports it as "device"'
        , device.id
        , device.type
        )
      }
      return wireutil.toDeviceStatus(device.type)
    }

    tracker.on('add', filterDevice(function(device: TrackedDevice) {
      log.info('Found device "%s" (%s)', device.id, device.type)

      var privateTracker = new (EventEmitter as unknown as typeof EventEmitter.default)()
      var willStop = false
      var timer: NodeJS.Timeout | undefined, worker: WorkerPromise | null | undefined
      // Whether the current worker is being shut down, and whether a new one
      // should be started once it has exited
      var stopping = false
      var respawn = false
      // How often in a row the worker had to be started again
      let restarts = 0
      // When the current worker said that it is ready, if it did
      let readyAt: number | null = null
      // Whether there is a worker that is ready, and whether there ever was one. Others keep a
      // device for ready from then on.
      let serving = false
      let served = false
      // Whether others were told that the device cannot be used, although adb can
      let hidden = false

      // The state of the device in adb, unless it only waits for a worker: for the next one, or for
      // one to give back or clean up a session that was cut off
      function currentStatus() {
        const status = deviceStatus(device)
        const session = sessions.get(device.id)
        hidden = status === wire.DeviceStatus.ONLINE && !serving && (served || !!session)
        if (hidden && session) {
          // The worker reports the device once it is done with the session
          session.unavailable = true
        }
        return hidden ? wire.DeviceStatus.CONNECTING : status
      }

      function reportStatus() {
        push.send([
          wireutil.global
        , wireutil.envelope(new wire.DeviceStatusMessage(
            device.id
          , currentStatus()
          , timeutil.now('nano')
          , solo
          ))
        ])
      }

      // Wait for others to acknowledge the device
      var register = new Promise<void>(function(resolve) {
        var registerTimeout = 15000
        var settled = false
        function settle(viaAck: boolean) {
          if (settled) {
            return
          }
          settled = true
          if (!viaAck) {
            log.warn(
              'Registration ack for "%s" not received in %dms; proceeding anyway'
            , device.id
            , registerTimeout
            )
          }
          resolve()
        }

        // Tell others we found a device
        push.send([
          wireutil.global
        , wireutil.envelope(new wire.DeviceIntroductionMessage(
            device.id
          , currentStatus()
          , new wire.ProviderMessage(
              solo
            , options.name
            )
          , timeutil.now('nano')
          ))
        ])

        privateTracker.once('register', function() {
          settle(true)
        })
        setTimeout(function() {
          settle(false)
        }, registerTimeout)
      })

      // A failure concerns this device only, and must not take the other workers down
      function logFailure(err: Error) {
        log.error('Unable to manage device "%s"', device.id, err.stack)
      }

      function whenRegistered(handler: () => void) {
        register.then(handler).catch(logFailure)
      }

      // Spawn a device worker
      function spawn() {
        // The ports stay in the pool if this throws
        var proc: ChildProcess = options.fork(device, ports.slice(0, 4))
        var allocatedPorts = ports.splice(0, 4)
        var resolve_: (value: void | PromiseLike<void>) => void, reject_: (reason: unknown) => void
        var deferredPromise = new Promise<void>(function(resolve, reject) {
          resolve_ = resolve
          reject_ = reject
        })
        var didExit = false
        let farewell: string | null = null

        function exitListener(code: number | null, signal: NodeJS.Signals | null) {
          didExit = true
          // Ignored if the provider stopped the worker
          reject_(new Error(signal ? 'killed with signal ' + signal : 'exited with code ' + code))
        }

        function errorListener(err: Error) {
          log.error(
            'Device worker "%s" had an error: %s'
            , device.id
            , err.message
          )
          // There is no exit if the process did not even start
          if (!proc.pid && !didExit) {
            didExit = true
            reject_(err)
          }
        }

        function messageListener(message: Serializable) {
          if (isSessionMessage(message)) {
            if (message.type === 'get session') {
              const record = sessions.get(device.id) ?? null
              // A worker that is gone already needs no answer
              proc.send({type: 'session', record} satisfies SessionReply, () => {})
            }
            else if (message.type === 'set farewell') {
              farewell = message.message
            }
            else if (message.type === 'stopping') {
              // Somebody else stops the worker, and it still has to tell that its owner left. Nobody
              // may take the device then, as it does not answer before the next worker is ready.
              const restarts = !stopping && !ending && Boolean(wanted())
              if (restarts) {
                serving = false
                reportStatus()
              }
              proc.send({type: 'stopping', restarts} satisfies SessionReply, () => {})
            }
            else if (message.record) {
              sessions.set(device.id, message.record)
            }
            else {
              sessions.delete(device.id)
            }
            return
          }
          switch (message) {
            case 'ready':
              _.pull(lists.waiting, device.id)
              lists.ready.push(device.id)
              readyAt = Date.now()
              served = true
              serving = !stopping
              if (serving && hidden && !sessions.get(device.id)?.unavailable) {
                reportStatus()
              }
              hidden = false
              break
            default:
              log.warn(
                'Unknown message from device worker "%s": "%s"'
                , device.id
                , message
              )
              break
          }
        }

        proc.on('exit', exitListener)
        proc.on('error', errorListener)
        proc.on('message', messageListener)

        lists.waiting.push(device.id)

        var promise = deferredPromise
          .finally(function() {
            log.info('Cleaning up device worker "%s"', device.id)

            proc.removeListener('exit', exitListener)
            proc.removeListener('error', errorListener)
            proc.removeListener('message', messageListener)

            // Return used ports to the main pool
            Array.prototype.push.apply(ports, allocatedPorts)

            // Update lists
            _.pull(lists.ready, device.id)
            _.pull(lists.waiting, device.id)

            // The worker ended in the middle of a release
            if (farewell && !ending) {
              push.send([wireutil.global, Buffer.from(farewell, 'base64')])
            }
          }) as WorkerPromise

        promise.stop = function() {
          if (didExit) {
            return promise.catch(function() {
              // Whoever keeps the worker alive handles this
            })
          }

          log.info('Gracefully killing device worker "%s"', device.id)

          var killed = Promise.resolve(procutil.gracefullyKill(proc, options.killTimeout))
            .catch(function(err) {
              log.error(
                'Device worker "%s" did not stop in time: %s'
                , device.id
                , err.message
              )
            })

          resolve_(killed)

          return killed
        }

        return promise
      }

      // Whether the device should have a worker right now
      function wanted() {
        return !willStop && device.present &&
          (device.type === 'device' || device.type === 'emulator')
      }

      // Starts a device worker and keeps it alive. There is never more than
      // one worker per device: a running worker is kept, and a worker that
      // is still shutting down is replaced only once it has exited.
      function work() {
        if (ending) {
          return
        }

        if (worker) {
          if (stopping) {
            respawn = true
          }
          return
        }

        // The worker of an earlier connection of the device (unplugged and
        // plugged back in) may still be shutting down
        var previous = workers[device.id]
        if (previous) {
          log.info(
            'Waiting for the previous device worker "%s" to exit'
          , device.id
          )
          previous.released.then(function() {
            if (wanted()) {
              work()
            }
          })
          return
        }

        // Starts the worker again after a while. A change of the device replaces the timer: it starts
        // the worker at once, or not at all.
        function restart() {
          if (ending || !wanted()) {
            return
          }
          const wait = Math.min(RESTART_DELAY * 2 ** restarts++, MAX_RESTART_DELAY)
          log.info('Restarting device worker "%s" in %dms', device.id, wait)
          clearTimeout(timer)
          timer = setTimeout(work, wait)
        }

        stopping = false
        respawn = false
        readyAt = null
        var resolveReleased: () => void, current: WorkerPromise
        try {
          current = worker = spawn()
        }
        catch (err) {
          logFailure(err as Error)
          restart()
          return
        }
        current.released = new Promise<void>(function(resolve) {
          resolveReleased = resolve
        })
        workers[device.id] = current

        // Forget the worker once it is gone for good
        function release() {
          if (workers[device.id] === current) {
            delete workers[device.id]
          }
          worker = null
          serving = false
          // The same limit as for a device that went away, however many workers it takes
          const session = sessions.get(device.id)
          if (session) {
            session.restorableUntil ??= Date.now() + deviceutil.OWNER_CLAIM_TIMEOUT
          }
          if (readyAt !== null && Date.now() - readyAt >= STABLE_TIME) {
            restarts = 0
          }
          resolveReleased()
        }

        // The device came back while the worker was shutting down
        function respawnIfWanted() {
          if (respawn && wanted()) {
            log.info('Starting a new device worker for "%s"', device.id)
            work()
          }
        }

        // A restart is not chained to this, or the promises of a worker that keeps crashing pile up
        current
          .then(function() {
            log.info('Device worker "%s" has retired', device.id)

            // Release first: a failing send must not leave the device unable
            // to get a worker. Waiters run asynchronously, after the send.
            release()

            // Tell others the device is gone, unless its removal already did
            // (it may have been plugged back in by now) or the provider is
            // shutting down and has closed its sockets
            if (device.present && !ending) {
              push.send([
                wireutil.global
                , wireutil.envelope(new wire.DeviceAbsentMessage(
                  device.id, solo
                ))
              ])
              if (wanted()) {
                reportStatus()
              }
            }

            respawnIfWanted()
          }, function(err) {
            log.error('Device worker "%s" ended by itself: %s', device.id, err.message)
            release()
            restart()
            if (!ending && wanted()) {
              reportStatus()
            }
          })
          .catch(logFailure)
      }

      // No more work required
      function stop() {
        // A worker that is already being shut down is not killed twice
        if (worker && !stopping) {
          log.info('Shutting down device worker "%s"', device.id)
          stopping = true
          serving = false
          worker.stop()
        }
      }

      // Check if we can do anything with the device
      function check() {
        clearTimeout(timer)

        if (device.present) {
          // We might get multiple status updates in rapid succession,
          // so let's wait for a while
          switch (device.type) {
            case 'device':
            case 'emulator':
              willStop = false
              timer = setTimeout(work, 100)
              break
            default:
              willStop = true
              timer = setTimeout(stop, 100)
              break
          }
        }
        else {
          willStop = true
          stop()
        }
      }

      whenRegistered(function() {
        log.info('Registered device "%s"', device.id)
        registered.add(device.id)
        check()
      })

      // Statistics
      lists.all.push(device.id)
      delayedTotals()

      // Will be set to false when the device is removed
      _.assign(device, {
        present: true
      })

      // When any event occurs on the added device
      function deviceListener(type: string, updatedDevice: TrackedDevice) {
        // Okay, this is a bit unnecessary but it allows us to get rid of an
        // ugly switch statement and return to the original style.
        privateTracker.emit(type, updatedDevice)
      }

      // When the added device changes
      function changeListener(updatedDevice: TrackedDevice) {
        whenRegistered(function() {
          log.info(
            'Device "%s" is now "%s" (was "%s")'
          , device.id
          , updatedDevice.type
          , device.type
          )

          _.assign(device, {
            type: updatedDevice.type
          })

          // Tell others the device changed
          reportStatus()

          check()
        })
      }

      // When the added device gets removed
      function removeListener() {
        whenRegistered(function() {
          log.info('Lost device "%s" (%s)', device.id, device.type)

          clearTimeout(timer)
          flippedTracker.removeListener(device.id, deviceListener)
          _.pull(lists.all, device.id)
          registered.delete(device.id)
          delayedTotals()

          // Tell others the device is gone
          push.send([
            wireutil.global
          , wireutil.envelope(new wire.DeviceAbsentMessage(
              device.id, solo
            ))
          ])

          _.assign(device, {
            present: false
          })

          check()
        })
      }

      flippedTracker.on(device.id, deviceListener)
      privateTracker.on('change', changeListener)
      privateTracker.on('remove', removeListener)
    }))

    tracker.on('change', filterDevice(function(device: TrackedDevice) {
      flippedTracker.emit(device.id, 'change', device)
    }))

    tracker.on('remove', filterDevice(function(device: TrackedDevice) {
      flippedTracker.emit(device.id, 'remove', device)
    }))

    sub.on('message', wirerouter()
      .on(wire.DeviceRegisteredMessage, function(channel, message) {
        flippedTracker.emit(message.serial, 'register')
      })
      .handler())

    lifecycle.share('Tracker', tracker)
  }

  manageDevices(trackDevices(client))

  lifecycle.observe(async function() {
    // No new workers from now on
    ending = true
    clearTimeout(totalsTimer)

    try {
      sub.close()
    }
    catch (err) {
      // No-op
    }

    // One that is still being introduced is left to the heartbeat timeout, as the two messages could
    // overtake each other
    function reportAbsent() {
      registered.forEach(function(serial) {
        push.send([
          wireutil.global
        , wireutil.envelope(new wire.DeviceAbsentMessage(serial, solo))
        ])
      })
    }

    // Before their owners leave, or the devices look available until the heartbeat times out
    reportAbsent()

    // At once, as the time limits of the workers have to run out before the one of the shutdown
    await Promise.all(Object.keys(workers).map(function(serial) {
      return workers[serial]!.stop()
    }))

    // A last heartbeat of a worker can arrive after the first report, and makes its device present
    reportAbsent()

    // The socket is not closed, as that drops what it has not sent yet. Without a worker to wait
    // for, the process would exit before anything is sent.
    await new Promise(setImmediate)
  })
}
