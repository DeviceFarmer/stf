/**
* Copyright © 2019-2025 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import logger from '../../util/logger.js'
import wire from '../../wire/index.js'
import wirerouter from '../../wire/router.js'
import wireutil from '../../wire/util.js'
import db from '../../db/index.js'
import dbapi from '../../db/api.js'
import type {DeviceOwnershipWriteResult} from '../../db/api.js'
import lifecycle from '../../util/lifecycle.js'
import deviceutil from '../../util/deviceutil.js'
import srv from '../../util/srv.js'
import simchange from '../../util/simchange.js'
import zmqutil from '../../util/zmqutil.js'
import type {DeviceDocument, UserIdentity} from '../../types/stf.js'
import type {WriteResult} from 'rethinkdb'
import adbutil from '../../util/adbutil.js'
import checkWritten from '../../util/check-written.js'
import {readIosProperties} from '../../util/ios-device-status.js'

var adb = adbutil()

interface ProcessorOptions {
  name?: string
  autoRestoreOwner: boolean
  simChangeWebhookUrl?: string
  simChangeWebhookSecret?: string
  endpoints: {
    appDealer: string[]
    devDealer: string[]
  }
}


export default db.ensureConnectivity(function(options: ProcessorOptions) {
  var log = logger.createLogger('processor')

  // Kept empty when the feature is not configured, so the identity handler
  // below behaves exactly as it did without it.
  var simChangeWebhookUrl = options.simChangeWebhookUrl || ''
  var simChangeWebhookSecret = options.simChangeWebhookSecret || ''

  if (options.name) {
    logger.setGlobalIdentifier(options.name)
  }

  // Said out loud because it is fleet-wide policy set per process: a fleet whose processors
  // disagree restores an arbitrary subset of departures, with nothing else to show for it.
  log.info('Automatic owner restore is %s', options.autoRestoreOwner ? 'on' : 'off')

  // For writes that nothing waits for: a failed one is logged and the unit carries on
  function logFailure(action: string, serial: string, write: Promise<WriteResult>) {
    write.then(checkWritten).catch(function(err) {
      log.error('Unable to %s of device "%s"', action, serial, err.stack)
    })
  }

  // App side
  const ownershipWrites = new Map<string, Promise<void>>()
  function persistOwnership(
    serial: string, update: () => Promise<DeviceOwnershipWriteResult>, publish: () => void
  ) {
    const pending: Promise<void> = (ownershipWrites.get(serial) ?? Promise.resolve())
      .then(update)
      .then(checkWritten)
      .then(stats => {
        if (stats.applied) {
          publish()
        }
      })
      .catch(error => log.error('Failed to persist device ownership', error))
      .finally(() => {
        if (ownershipWrites.get(serial) === pending) {
          ownershipWrites.delete(serial)
        }
      })
    ownershipWrites.set(serial, pending)
    return pending
  }

  var appDealer = zmqutil.socket('dealer')
  Promise.all(options.endpoints.appDealer.map(async function(endpoint) {
    return srv.resolve(endpoint).then(function(records) {
      return srv.attempt(records, function(record) {
        log.info('App dealer connected to "%s"', record.url)
        appDealer.connect(record.url)
        return Promise.resolve(true)
      })
    })
  }))
  .catch(function(err) {
    log.fatal('Unable to connect to app dealer endpoint', err)
    lifecycle.fatal()
  })

  // Device side
  var devDealer = zmqutil.socket('dealer')

  appDealer.on('message', function(channel, data) {
    devDealer.send([channel, data])
  })

  // A release gets lost while there is no device worker, and the owner must not get the device back
  // from the next one
  if (options.autoRestoreOwner) {
    appDealer.on('message', function(channel, data) {
      let request
      try {
        const envelope = wire.Envelope.decode(data)
        if (envelope.type !== wire.UngroupMessage.$code) {
          return
        }
        request = wire.UngroupMessage.decode(envelope.message)
      }
      catch {
        // Up to the receiver
        return
      }
      logFailure('save the requested release', String(channel)
      , dbapi.requestDeviceRelease(String(channel), request.reservationId))
    })
  }

  Promise.all(options.endpoints.devDealer.map(async function(endpoint) {
    return srv.resolve(endpoint).then(function(records) {
      return srv.attempt(records, function(record) {
        log.info('Device dealer connected to "%s"', record.url)
        devDealer.connect(record.url)
        return Promise.resolve(true)
      })
    })
  }))
  .catch(function(err) {
    log.fatal('Unable to connect to dev dealer endpoint', err)
    lifecycle.fatal()
  })

  // Puts a device into a user's group without them asking, for the three cases where the system
  // knows who it belongs to: an adb fingerprint, a VNC response, and a claim held over a reboot.
  // Keys added by fingerprint alone, or before full keys were kept, get theirs the first time the
  // user connects with them. The key comes from the device, so it has to hash to the fingerprint
  // it is filed under before it is trusted.
  function storeAdbPublicKey(fingerprint: string, publicKey: string) {
    return adb.util.parsePublicKey(publicKey)
      .then(function(key) {
        if (key.fingerprint !== fingerprint) {
          throw new Error('Public key does not match its fingerprint')
        }
        return dbapi.setUserAdbPublicKey(fingerprint, publicKey)
      })
      .catch(function(err) {
        log.warn('Unable to store ADB public key "%s"', fingerprint, err.message)
      })
  }

  function sendAutoGroup(
    deviceChannel: string | Buffer
  , user: UserIdentity
  , identifier: string
  , usage?: string | null
  , timeout?: number | null
  ) {
    devDealer.send([
      deviceChannel
    , wireutil.envelope(new wire.AutoGroupMessage(
        new wire.OwnerMessage(
          user.email
        , user.name
        , user.group
        )
      , identifier
      , usage || null
      , timeout || null
      ))
    ])
  }

  // notifyGroup is only for ownership conflicts that should notify the current group's UI;
  // non-conflict rejections (such as KEPT) settle only the pending worker auth on devDealer.
  function rejectAdbKey(
    deviceChannel: string | Buffer
  , serial: string
  , fingerprint: string
  , code: number
  , reason: string
  , comment?: string | null
  , notifyGroup?: string | null
  ) {
    var rejected = wireutil.envelope(new wire.AdbKeyRejectedMessage(
      serial
    , fingerprint
    , comment || null
    , reason
    , code
    ))
    devDealer.send([deviceChannel, rejected])
    if (notifyGroup) {
      appDealer.send([notifyGroup, rejected])
    }
  }

  // Not an unknown credential, so it must not be offered to the current group to confirm either
  const KEPT = Symbol('kept for its previous user')
  const MAINTENANCE = Symbol('under maintenance')
  const CONFLICT = Symbol('registered to another user')
  type JoinCandidate =
    UserIdentity | typeof KEPT | typeof MAINTENANCE | typeof CONFLICT | null | undefined

  // A credential join must not hand a device that is kept for someone else to another user, nor a
  // device in maintenance to anyone but an administrator. Resolves to the user when they may have
  // it, to KEPT when the device is kept for someone else, or to MAINTENANCE.
  function unlessKeptForOther<T extends {email: string, privilege?: string}>(
    serial: string
  , user: T | null | undefined
  ) {
    if (!user) {
      return Promise.resolve(user)
    }
    return dbapi.loadDeviceBySerial(serial)
      .then(function(device) {
        if (deviceutil.isClaimedForOther(device, user.email, Date.now())) {
          log.info('Not giving device "%s" to "%s": it is kept for its previous user'
          , serial
          , user.email
          )
          return KEPT
        }
        if (!deviceutil.maintenanceAllows(device, user)) {
          log.info('Not giving device "%s" to "%s": it is under maintenance'
          , serial
          , user.email
          )
          return MAINTENANCE
        }
        return user
      })
  }

  // Hands a device that only left to reboot back to whoever was using it, by replaying the join
  // its dead worker can no longer do. Settles the claim either way, so it never outlives one boot.
  function restoreDeviceOwner(device: DeviceDocument | null, deviceChannel: string) {
    if (!device || !device.restoreOwner) {
      return Promise.resolve()
    }

    var claim = device.restoreOwner

    // Everything but the user's group access is on the row already, so an expired or superseded
    // claim is dropped without a users read. Expiry is the common case, on any boot that ran long.
    if (!deviceutil.isClaimLive(device, Date.now())) {
      log.info('Not restoring device "%s" to "%s"', device.serial, claim.email)
      return dbapi.clearDeviceRestoreOwner(device.serial)
        .then(checkWritten)
        .catch(function(err) {
          // An expired claim no longer holds the device, so it is announced all the same
          log.error('Unable to clear the claim on device "%s"', device.serial, err.stack)
        })
    }

    // The claim stays on the row until the join lands and clears it, because it is what stops the
    // device being handed to someone else in the moment between being ready and being owned again
    return dbapi.loadUser(claim.email)
      .then<WriteResult | void>(function(user) {
        if (!deviceutil.isRestorable(device, user, Date.now()) ||
            !deviceutil.maintenanceAllows(device, user, claim.usage)) {
          log.info(
            'Not restoring device "%s" to "%s"'
          , device.serial
          , claim.email
          )
          return dbapi.clearDeviceRestoreOwner(device.serial)
        }

        log.important('Restoring device "%s" to "%s"', device.serial, user.email)

        // The identifier names the credential an autojoin listener is waiting for. A restore has
        // none, and an empty one never matches a pending ADB or VNC authorization.
        return sendAutoGroup(deviceChannel, user, '', claim.usage, claim.timeout)
      })
      .catch(function(err) {
        log.error(
          'Unable to restore the owner of device "%s"'
        , device.serial
        , err.stack
        )
      })
  }

  devDealer.on('message', wirerouter()
    .on(wire.UpdateAccessTokenMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.DeleteUserMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.DeviceChangeMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.UserChangeMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.GroupChangeMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.DeviceGroupChangeMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.DeviceMaintenanceMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.DeviceClaimDroppedMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.GroupUserChangeMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    // Initial device message
    .on(wire.DeviceIntroductionMessage, function(channel, message) {
      dbapi.saveDeviceInitialState(message.serial, message)
        .then(function(device) {
          devDealer.send([
            message.provider.channel
          , wireutil.envelope(new wire.DeviceRegisteredMessage(
              message.serial
            ))
          ])
          appDealer.send([
            channel
            , wireutil.envelope(new wire.DeviceIntroductionMessage(
                message.serial
              , message.status
              , new wire.ProviderMessage(
                  message.provider.channel
                , message.provider.name
                )
              , message.statusTimeStamp
              , new wire.DeviceGroupMessage(
                  device!.group.id
                , device!.group.name
                , new wire.DeviceGroupOwnerMessage(
                    device!.group.owner.email
                  , device!.group.owner.name
                  )
                , new wire.DeviceGroupLifetimeMessage(
                    device!.group.lifeTime.start.getTime()
                  , device!.group.lifeTime.stop.getTime()
                  )
                , device!.group.class
                , device!.group.repetitions
                , device!.group.originName
                )
              ))
          ])
        })
        .catch(function(err) {
          log.error(
           'Unable to save the initial state of Device "%s"'
          , message.serial
          , err.stack
          )
        })
    })
    // Workerless messages
    .on(wire.DevicePresentMessage, function(channel, message, data) {
      logFailure('save the presence', message.serial
      , dbapi.setDevicePresent(message.serial))
      appDealer.send([channel, data])
    })
    .on(wire.DeviceAbsentMessage, function(channel, message, data) {
      // A missed unplug may be discovered after another provider has taken over the phone.
      // Only a matching provider may change its presence, claim its owner or notify clients.
      const {serial, providerChannel} = message
      if (providerChannel !== null) {
        persistOwnership(serial
        , () => dbapi.setProviderDeviceAbsent(serial, providerChannel, options.autoRestoreOwner)
        , () => appDealer.send([channel, data]))
        return
      }

      // Off by default: a device that disappears releases its owner, as it always has. Turned on,
      // every departure of a device in use is treated as a reboot it will come back from, whether
      // that was a reboot, a pulled cable or a reaped heartbeat.
      if (options.autoRestoreOwner) {
        dbapi.reserveDeviceOwner(message.serial)
          .catch(function(err) {
            log.error(
              'Unable to reserve the owner of device "%s"'
            , message.serial
            , err.stack
            )
          })
      }
      logFailure('save the absence', message.serial
      , dbapi.setDeviceAbsent(message.serial))
      appDealer.send([channel, data])
    })
    .on(wire.DeviceStatusMessage, function(channel, message, data) {
      // The previous provider of a moved phone may still restart its worker. Only a provider that
      // really has the phone gets it online.
      const channelToCheck = message.status === wire.DeviceStatus.ONLINE ? null :
        message.providerChannel
      dbapi.saveDeviceStatus(message.serial, message.status, message.statusTimeStamp
      , channelToCheck)
        .then(checkWritten)
        .then(function(stats) {
          if (stats.replaced) {
            appDealer.send([channel, data])
          }
        })
        .catch(function(err) {
          log.error('Unable to save the status of device "%s"', message.serial, err.stack)
        })
    })
    .on(wire.DeviceHeartbeatMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    // Worker initialized
    .on(wire.DeviceReadyMessage, function(channel, message, data) {
      dbapi.setDeviceReady(message.serial, message.channel, options.autoRestoreOwner)
        .then(checkWritten)
        .then(function(stats) {
          devDealer.send([
            message.channel
          , wireutil.envelope(new wire.ProbeMessage())
          ])

          // Settled before the device is announced, so it is never offered to anyone else first
          return restoreDeviceOwner(
            stats.changes && stats.changes[0] ? stats.changes[0].new_val : null
          , message.channel
          )
        })
        .then(function() {
          appDealer.send([channel, data])
        })
        .catch(function(err) {
          log.error('Unable to save that device "%s" is ready', message.serial, err.stack)
        })
    })
    // Worker messages
    .on(wire.JoinGroupByAdbFingerprintMessage, function(channel, message) {
      dbapi.lookupUserByAdbFingerprint(message.fingerprint)
        .then<JoinCandidate>(function(user) {
          if (user && message.currentGroup && user.group !== message.currentGroup) {
            log.info(
              'Refusing ADB key "%s" on device "%s": registered to another user'
            , message.fingerprint
            , message.serial
            )
            rejectAdbKey(
              channel
            , message.serial
            , message.fingerprint
            , wire.AdbKeyRejectionCode.REGISTERED_TO_OTHER_USER
            , 'ADB key belongs to another user'
            , message.comment
            , message.currentGroup
            )
            return CONFLICT
          }
          return unlessKeptForOther(message.serial, user)
        })
        .then(function(user) {
          if (user === CONFLICT) {
            return
          }
          if (user === KEPT) {
            rejectAdbKey(
              channel
            , message.serial
            , message.fingerprint
            , wire.AdbKeyRejectionCode.KEPT_FOR_PREVIOUS_USER
            , 'Device is kept for its previous user'
            )
            return
          }
          if (user === MAINTENANCE) {
            rejectAdbKey(
              channel
            , message.serial
            , message.fingerprint
            , wire.AdbKeyRejectionCode.UNDER_MAINTENANCE
            , 'Device is under maintenance'
            )
            return
          }
          if (user) {
            sendAutoGroup(channel, user, message.fingerprint)
            if (message.publicKey) {
              storeAdbPublicKey(message.fingerprint, message.publicKey)
            }
          }
          else if (message.currentGroup) {
            appDealer.send([
              message.currentGroup
            , wireutil.envelope(new wire.JoinGroupByAdbFingerprintMessage(
                message.serial
              , message.fingerprint
              , message.comment
              ))
            ])
          }
        })
        .catch(function(err) {
          log.error(
            'Unable to lookup user by ADB fingerprint "%s"'
          , message.fingerprint
          , err.stack
          )
          if (err instanceof dbapi.MultipleAdbKeyOwnersError) {
            rejectAdbKey(
              channel
            , message.serial
            , message.fingerprint
            , wire.AdbKeyRejectionCode.MULTIPLE_USERS
            , err.message
            , message.comment
            , message.currentGroup
            )
          }
        })
    })
    .on(wire.JoinGroupByVncAuthResponseMessage, function(channel, message) {
      dbapi.lookupUserByVncAuthResponse(message.response, message.serial)
        .then(function(user) {
          return unlessKeptForOther(message.serial, user)
        })
        .then(function(user) {
          if (user === KEPT || user === MAINTENANCE) {
            return
          }
          if (user) {
            sendAutoGroup(channel, user, message.response)
          }
          else if (message.currentGroup) {
            appDealer.send([
              message.currentGroup
            , wireutil.envelope(new wire.JoinGroupByVncAuthResponseMessage(
                message.serial
              , message.response
              ))
            ])
          }
        })
        .catch(function(err) {
          log.error(
            'Unable to lookup user by VNC auth response "%s"'
          , message.response
          , err.stack
          )
        })
    })
    .on(wire.ConnectStartedMessage, function(channel, message, data) {
      logFailure('save the connect URL', message.serial
      , dbapi.setDeviceConnectUrl(message.serial, message.url, message.reservationId))
      appDealer.send([channel, data])
    })
    .on(wire.ConnectStoppedMessage, function(channel, message, data) {
      logFailure('clear the connect URL', message.serial
      , dbapi.unsetDeviceConnectUrl(message.serial, message.reservationId))
      appDealer.send([channel, data])
    })
    .on(wire.JoinGroupMessage, function(channel, message, data) {
      // Forward only after the ownership commit so the app can read the resulting row.
      return persistOwnership(message.serial, () =>
        dbapi.setDeviceOwner(
          message.serial, message.owner, message.usage, message.leaseId, message.timeout
        )
      , () => appDealer.send([channel, data]))
    })
    .on(wire.LeaveGroupMessage, function(channel, message, data) {
      // A recorded early Leave does not change the current owner.
      return persistOwnership(message.serial, () =>
        dbapi.releaseDeviceOwner(
          message.serial, message.owner, message.leaseId, message.reason, options.autoRestoreOwner
        )
      , () => appDealer.send([channel, data]))
    })
    .on(wire.DeviceLogMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.DeviceIdentityMessage, function(channel, message, data) {
      if (simChangeWebhookUrl) {
        // The event is built from the write itself: with two processors
        // racing on the same serial, reading the device before the write
        // could emit the same change twice or miss the reverse one.
        dbapi.saveDeviceIdentity(message.serial, message)
          .then(checkWritten)
          .then(function(stats) {
            var change = stats.changes && stats.changes[0] ?
              stats.changes[0] : null
            if (!change || !change.new_val) {
              return null
            }
            var event = simchange.buildSimChangeEvent(
              change.old_val || null
            , change.new_val
            )
            if (event) {
              log.important(
                'SIM card change ("%s") detected on device "%s"'
              , event.change
              , message.serial
              )
              return simchange.sendSimChangeEvent(
                simChangeWebhookUrl
              , simChangeWebhookSecret
              , event
              )
            }
            return null
          })
          .catch(function(err) {
            log.error(
              'Unable to process the SIM card change of device "%s"'
            , message.serial
            , err.stack
            )
          })
      }
      else {
        logFailure('save the identity', message.serial
        , dbapi.saveDeviceIdentity(message.serial, message))
      }
      appDealer.send([channel, data])
    })
    .on(wire.DevicePropertiesMessage, function(channel, message, data) {
      const status = readIosProperties(message.properties)
      if (status) {
        logFailure('save the iOS status', message.serial
        , dbapi.setDeviceIosStatus(message.serial, status))
        appDealer.send([channel, data])
      }
    })
    .on(wire.TransactionProgressMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.TransactionDoneMessage, function(channel, message, data) {
      // Keep group.invite and group.kick replies behind local ownership commits and events.
      if (!ownershipWrites.size) {
        appDealer.send([channel, data])
        return
      }
      Promise.all(ownershipWrites.values()).then(function() {
        appDealer.send([channel, data])
      })
    })
    .on(wire.DeviceLogcatEntryMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.DeviceLogcatEndedMessage, function(channel, message, data) {
      appDealer.send([channel, data])
    })
    .on(wire.AirplaneModeEvent, function(channel, message, data) {
      logFailure('save the airplane mode', message.serial
      , dbapi.setDeviceAirplaneMode(message.serial, message.enabled))
      appDealer.send([channel, data])
    })
    .on(wire.BatteryEvent, function(channel, message, data) {
      logFailure('save the battery state', message.serial
      , dbapi.setDeviceBattery(message.serial, message))
      appDealer.send([channel, data])
    })
    .on(wire.DeviceBrowserMessage, function(channel, message, data) {
      logFailure('save the browsers', message.serial
      , dbapi.setDeviceBrowser(message.serial, message))
      appDealer.send([channel, data])
    })
    .on(wire.ConnectivityEvent, function(channel, message, data) {
      logFailure('save the connectivity', message.serial
      , dbapi.setDeviceConnectivity(message.serial, message))
      appDealer.send([channel, data])
    })
    .on(wire.PhoneStateEvent, function(channel, message, data) {
      logFailure('save the phone state', message.serial
      , dbapi.setDevicePhoneState(message.serial, message))
      appDealer.send([channel, data])
    })
    .on(wire.RotationEvent, function(channel, message, data) {
      logFailure('save the rotation', message.serial
      , dbapi.setDeviceRotation(message.serial, message.rotation))
      appDealer.send([channel, data])
    })
    .on(wire.ReverseForwardsEvent, function(channel, message, data) {
      logFailure('save the reverse forwards', message.serial
      , dbapi.setDeviceReverseForwards(message.serial, message.forwards))
      appDealer.send([channel, data])
    })
    .handler())

  lifecycle.observe(function() {
    [appDealer, devDealer].forEach(function(sock) {
      try {
        sock.close()
      }
      catch (err) {
        // No-op
      }
    })
  })
})
