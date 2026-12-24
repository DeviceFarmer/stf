/**
* Copyright © 2019 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import util from 'util'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {withTimeout} from '../../../util/timeout.js'
import grouputil from '../../../util/grouputil.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import lifecycle from '../../../util/lifecycle.js'
import adbkeyutil from '../../../util/adbkeyutil.js'
import type {ExtendedPublicKey} from '@devicefarmer/adbkit'
type TcpUsbServer = import('@devicefarmer/adbkit/dist/src/adb/tcpusb/server.js').default
import type {EventEmitter} from 'events'
import type {
  AdbKeyRejectedMessage
, AdbKeysUpdatedMessage
, ConnectStartMessageFields
, OwnerMessage
} from '../../../types/wire.js'
import type {
  Adb
, ConnectPlugin
, DevicePluginOptions
, GroupPlugin
, Router
, SoloPlugin
, UrlFormat
, ZmqSocket
} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import groupSyrup from './group.js'
import soloSyrup from './solo.js'
import {followSession} from './util/session.js'
import urlformatSyrup from './util/urlformat.js'

interface RemoteAdbConnection extends EventEmitter {
  remoteAddress?: string
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(groupSyrup)
  .dependency(soloSyrup)
  .dependency(urlformatSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , group: GroupPlugin
  , solo: SoloPlugin
  , urlformat: UrlFormat
  ) {
    var log = logger.createLogger('device:plugins:connect')
    var plugin = Object.create(null) as ConnectPlugin
    const session = followSession(group)
    var activeServer: TcpUsbServer | null = null
    // The owner's full adb public keys. A signature made with one of them is accepted at once, the
    // way a device accepts a key in its adb_keys, so the adb client reports "connected" instead of
    // falling back to sending its public key and reporting "failed to authenticate". The bridge
    // reads this array on every signature, so it is only ever changed in place. It holds nothing
    // but the current owner's keys, and the bridge stops when the owner leaves, so accepting a
    // signature from it is the same outcome the auth handler below would reach for that owner.
    var knownKeys: ExtendedPublicKey[] = []

    // Fingerprints removed while the current owner has the device. A key list read before the
    // removal (a ConnectStart still being handled) or a join that was already under way could
    // otherwise put the key back into knownKeys for the rest of the session.
    var removedFingerprints = new Set<string>()

    // How often it was stopped, so that a start can tell whether that happened in between
    var stops = 0
    let leaves = 0
    let lastRequest: Promise<unknown> = Promise.resolve()

    plugin.port = options.connectPort
    plugin.url = urlformat(options.connectUrlPattern, plugin.port)

    function addKnownKey(key: ExtendedPublicKey) {
      if (removedFingerprints.has(key.fingerprint)) {
        return
      }
      var known = knownKeys.some(function(knownKey) {
        return knownKey.fingerprint === key.fingerprint
      })
      if (!known) {
        knownKeys.push(key)
      }
    }

    function forgetKnownKey(fingerprint?: string | null) {
      if (!fingerprint) {
        return
      }
      removedFingerprints.add(fingerprint)
      // In place, the bridge holds on to this array
      var index = knownKeys.findIndex(function(knownKey) {
        return knownKey.fingerprint === fingerprint
      })
      if (index !== -1) {
        knownKeys.splice(index, 1)
        log.info('Forgot removed ADB key "%s"', fingerprint)
      }
    }

    async function currentOwner() {
      try {
        return await group.get()
      }
      catch (err) {
        if (!(err instanceof grouputil.NoGroupError)) {
          throw err
        }
        return null
      }
    }

    // A request can arrive when its session is over. Without a reservation it is for whoever has the
    // device, or for nobody.
    async function requestedOwner(reservationId?: string | null) {
      const owner = await currentOwner()
      if (reservationId && owner?.reservationId !== reservationId) {
        throw new Error('The device was released')
      }
      return owner
    }

    // Requests to start and stop run one after another, unless the owner leaves meanwhile. Whose
    // they are is decided when they arrive.
    function inTurn<T>(
      reservationId: string | null | undefined
    , run: (owner: Awaited<ReturnType<typeof currentOwner>>) => Promise<T>
    ) {
      const leavesBefore = leaves
      const requested = requestedOwner(reservationId)
      const result = Promise.allSettled([requested, lastRequest]).then(async function() {
        const owner = await requested
        if (leaves !== leavesBefore) {
          throw new Error('The device was released')
        }
        return {owner, value: await run(owner)}
      })
      lastRequest = result.catch(() => {})
      return result
    }

    async function readKeys(message: ConnectStartMessageFields | null) {
      const owner = await currentOwner()
      const publicKeys = message && owner && message.email === owner.email ?
        message.adbPublicKeys || [] : []
      return Promise.all(publicKeys.map(async function(publicKey) {
        try {
          return await adb.util.parsePublicKey(publicKey)
        }
        catch (err) {
          log.warn('Ignoring unparseable ADB public key', (err as Error).message)
          return null
        }
      }))
    }

    function encodePublicKey(key: ExtendedPublicKey) {
      try {
        return adbkeyutil.encodePublicKey(key)
      }
      catch (err) {
        log.warn('Unable to encode ADB public key "%s"', key.fingerprint, (err as Error).message)
        return null
      }
    }

    function listen() {
      return new Promise<string>(function(resolve, reject) {
        if (plugin.isRunning()) {
          resolve(plugin.url)
          return
        }

        var server = adb.createTcpUsbBridge(options.serial, {
          knownPublicKeys: knownKeys
        , auth: function(key) {
            var resolve_!: () => void, reject_!: (err: Error) => void
            var promise = new Promise<void>(function(resolve, reject) {
              resolve_ = resolve
              reject_ = reject
            })
            // Sent along so the full key can be stored for the user it belongs to
            var publicKey = encodePublicKey(key)

            async function askForOwner() {
              const owner = await currentOwner()
              push.send([
                solo.channel
              , wireutil.envelope(new wire.JoinGroupByAdbFingerprintMessage(
                  options.serial
                , key.fingerprint
                , key.comment
                , owner && owner.group
                , publicKey
                ))
              ])
            }

            function notify() {
              askForOwner().catch(function(err) {
                log.error('Unable to ask for the owner of ADB key "%s"', key.fingerprint, err.stack)
              })
            }

            function joinListener(group: OwnerMessage, identifier?: string) {
              if (identifier !== key.fingerprint) {
                reject_(new Error('Somebody else took the device'))
              }
            }

            function autojoinListener(identifier: string, joined: boolean) {
              if (identifier === key.fingerprint) {
                if (joined) {
                  // Later connections in this session go through without the round trip
                  addKnownKey(key)
                  resolve_()
                }
                else {
                  reject_(new Error('Device is already in use'))
                }
              }
            }

            // A removed key can't be what this connection is waiting for, and asking again would
            // show the user another "add adb key" dialog for it
            function keysUpdatedListener(channel: unknown, message: AdbKeysUpdatedMessage) {
              if (!message.removedFingerprint) {
                notify()
              }
            }

            function keyRejectedListener(channel: unknown, message: AdbKeyRejectedMessage) {
              if (message.fingerprint === key.fingerprint) {
                var reason = message.reason || 'ADB key rejected'
                log.info('Rejected ADB key "%s": %s', key.fingerprint, reason)
                reject_(new Error(reason))
              }
            }

            group.on('join', joinListener)
            group.on('autojoin', autojoinListener)
            router.on(wire.AdbKeysUpdatedMessage, keysUpdatedListener)
            router.on(wire.AdbKeyRejectedMessage, keyRejectedListener)

            notify()

            return withTimeout(promise, 120000)
              .finally(function() {
                group.removeListener('join', joinListener)
                group.removeListener('autojoin', autojoinListener)
                router.removeListener(wire.AdbKeysUpdatedMessage, keysUpdatedListener)
                router.removeListener(wire.AdbKeyRejectedMessage, keyRejectedListener)
              })
          }
        })

        server.on('listening', function() {
          resolve(plugin.url)
        })

        server.on('connection', function(conn: RemoteAdbConnection) {
          log.info('New remote ADB connection from %s', conn.remoteAddress)
          conn.on('userActivity', function() {
            group.keepalive()
          })
        })

        server.on('error', reject)

        server.on('close', function() {
          reject(new Error('Remote connect was stopped while it was starting'))
        })

        log.info(util.format('Listening on port %d', plugin.port))
        server.listen(plugin.port)

        activeServer = server
        lifecycle.share('Remote ADB', activeServer!)
      })
    }

    plugin.start = async function(message) {
      const stopsBefore = stops
      const keys = await readKeys(message)
      // The owner may have left meanwhile. Starting now would let their keys in for the next one.
      if (stops !== stopsBefore) {
        throw new Error('Remote connect was stopped while it was starting')
      }
      knownKeys.length = 0
      keys.forEach(function(key) {
        if (key) {
          addKnownKey(key)
        }
      })
      return listen()
    }

    plugin.stop = async function() {
      stops++
      knownKeys.length = 0
      removedFingerprints.clear()
      if (plugin.isRunning()) {
        activeServer!.close()
        activeServer!.end()
        activeServer = null
      }
    }

    plugin.end = async function() {
      if (plugin.isRunning()) {
        activeServer!.end()
      }
    }

    plugin.isRunning = function() {
      return !!activeServer
    }

    lifecycle.observe(plugin.stop)
    group.on('leave', function() {
      leaves++
      plugin.stop().catch(function(err) {
        log.error('Failed to stop connect service', err.stack)
      })
    })

    router
      // A removed key must not keep getting in through knownKeys. Without it, a later connection
      // with that key goes to the auth handler, and the processor no longer finds its owner.
      .on(wire.AdbKeysUpdatedMessage, function(channel, message) {
        forgetKnownKey(message.removedFingerprint)
      })
      .on(wire.ConnectStartMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        const signal = session()
        inTurn(message.reservationId, async function(owner) {
          // The cleanup has stopped it, or is about to
          if (owner && signal.aborted) {
            throw new Error('The device was released')
          }
          return plugin.start(message)
        })
          .then(function({owner, value: url}) {
            push.send([
              channel
            , reply.okay(url)
            ])

            // Update DB
            push.send([
              channel
            , wireutil.envelope(new wire.ConnectStartedMessage(
                options.serial
              , url
              , owner ? owner.reservationId : ''
              ))
            ])
            log.important('Remote Connect Started for device "%s" at "%s"', options.serial, url)
          })
          .catch(function(err) {
            log.error('Unable to start remote connect service', err.stack)
            push.send([
              channel
            , reply.fail(err.message)
            ])
          })
      })
      .on(wire.ConnectStopMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        inTurn(message.reservationId, plugin.stop)
          .then(function({owner}) {
            push.send([
              channel
            , reply.okay()
            ])
            // Update DB
            push.send([
              channel
            , wireutil.envelope(new wire.ConnectStoppedMessage(
                options.serial
              , owner ? owner.reservationId : ''
              ))
            ])
            log.important('Remote Connect Stopped for device "%s"', options.serial)
          })
          .catch(function(err) {
            log.error('Failed to stop connect service', err.stack)
            push.send([
              channel
            , reply.fail(err.message)
            ])
          })
      })

    return(plugin)
  })
