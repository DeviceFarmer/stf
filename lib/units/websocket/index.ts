/**
* Copyright © 2019-2025 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import http from 'http'
import events from 'events'
import util from 'util'

import {Server as Socketio} from 'socket.io'
import _ from 'lodash'
import * as uuid from 'uuid'

import logger from '../../util/logger.js'
import wire from '../../wire/index.js'
import wireutil from '../../wire/util.js'
import wirerouter from '../../wire/router.js'
import {numbered} from '../../wire/ordered.js'
import dbapi from '../../db/api.js'
import datautil from '../../util/datautil.js'
import srv from '../../util/srv.js'
import lifecycle from '../../util/lifecycle.js'
import zmqutil from '../../util/zmqutil.js'
import cookieSession from './middleware/cookie-session.js'
import ip from './middleware/remote-ip.js'
import auth from './middleware/auth.js'
import {createDevicePacketGuard} from './ios-access.js'
import type {AuthorizedInput} from './ios-access.js'
import {DevicePacketAccess, isDeviceCommand, requiresOwner} from './device-access.js'
import {readIosProperties} from '../../util/ios-device-status.js'
import {isFoldablePostureMode} from '../../util/displayutil.js'
import jwtutil from '../../util/jwtutil.js'

import apiutil from '../../util/apiutil.js'
import adbutil from '../../util/adbutil.js'
import checkWritten from '../../util/check-written.js'
import cypressRequest from '@cypress/request'
import type {DefaultEventsMap} from 'socket.io'
import type {
  AccountAddMessageFields
, AccountCheckMessageFields
, AccountGetMessageFields
, AccountRemoveMessageFields
, BatteryEvent
, BluetoothSetEnabledMessageFields
, BrowserClearMessageFields
, BrowserOpenMessageFields
, ConnectivityEvent
, DeviceBrowserMessage
, DeviceStatusMessage
, FileSystemGetMessageFields
, FileSystemListMessageFields
, FileSystemPushMessageFields
, ForwardCreateMessageFields
, ForwardRemoveMessageFields
, ForwardTestMessageFields
, LogcatStartMessageFields
, PasteMessageFields
, PhoneStateEvent
, RingerSetMessageFields
, RotateMessageFields
, ShellCommandMessageFields
, ShellKeepAliveMessageFields
, TouchCommitMessageFields
, TouchDownMessageFields
, TouchMoveMessageFields
, TouchUpMessageFields
, TypeMessageFields
, UninstallMessageFields
, WifiSetEnabledMessageFields
} from '../../types/wire.js'
import type {WebsocketOptions, WebsocketRequest} from '../../types/units-websocket.js'

const postRequest = util.promisify(cypressRequest.post) as
  (options: cypressRequest.Options) => Promise<http.IncomingMessage>
var adb = adbutil()

type WireEnvelopeMessage = Parameters<typeof wireutil.envelope>[0]
type MessageListener = ReturnType<ReturnType<typeof wirerouter>['handler']>
type DeviceRequirements = Parameters<typeof wireutil.toDeviceRequirements>[0]
type SerialStripped<M extends {serial: string}> = Omit<M, 'serial'> & {serial?: string}
type StrippedBrowserMessage = SerialStripped<DeviceBrowserMessage>
type LabelledStatusMessage = DeviceStatusMessage & {likelyLeaveReason?: string}

interface KeyEventData {
  key: string
}

interface GroupInviteData {
  timeout?: number | null
  requirements: DeviceRequirements
}

interface GroupKickData {
  reservationId?: string
  requirements: DeviceRequirements
}

interface InstallData {
  href: string
  launch?: boolean
  manifest: unknown
  requestId?: string
}

type ChannelEvent<D> = (channel: string, data: D) => void
type TransactionEvent = (channel: string, responseChannel: string) => void
type TransactionDataEvent<D> = (channel: string, responseChannel: string, data: D) => void

interface WebsocketClientEvents {
  'device.note': (data: {serial: string, note: string}) => void
  'user.settings.update': (data: object) => void
  'user.settings.reset': () => void
  'user.keys.accessToken.generate': (data: {title: string}) => void
  'user.keys.accessToken.remove': (data: {title: string}) => void
  'user.keys.adb.add': (data: {title: string, key: string}) => void
  'user.keys.adb.accept': (data: {serial?: string, title: string, fingerprint: string}) => void
  'user.keys.adb.remove': (data: {fingerprint: string}) => void
  'input.touchDown': ChannelEvent<TouchDownMessageFields>
  'input.touchMove': ChannelEvent<TouchMoveMessageFields>
  'input.touchUp': ChannelEvent<TouchUpMessageFields>
  'input.touchCommit': ChannelEvent<TouchCommitMessageFields>
  'input.touchReset': ChannelEvent<TouchCommitMessageFields>
  'input.gestureStart': ChannelEvent<TouchCommitMessageFields & {displayRevision?: string}>
  'input.gestureStop': ChannelEvent<TouchCommitMessageFields>
  'input.keyDown': ChannelEvent<KeyEventData>
  'input.keyUp': ChannelEvent<KeyEventData>
  'input.keyPress': ChannelEvent<KeyEventData>
  'input.type': ChannelEvent<TypeMessageFields>
  'display.rotate': ChannelEvent<RotateMessageFields>
  'display.foldablePosture': TransactionDataEvent<{mode: unknown, revision: unknown}>
  'clipboard.paste': TransactionDataEvent<PasteMessageFields>
  'clipboard.copy': TransactionEvent
  'device.identify': TransactionEvent
  'device.reboot': TransactionEvent
  'account.check': TransactionDataEvent<AccountCheckMessageFields>
  'account.remove': TransactionDataEvent<AccountRemoveMessageFields>
  'account.addmenu': TransactionEvent
  'account.add': TransactionDataEvent<AccountAddMessageFields>
  'account.get': TransactionDataEvent<AccountGetMessageFields>
  'sd.status': TransactionEvent
  'ringer.set': TransactionDataEvent<RingerSetMessageFields>
  'ringer.get': TransactionEvent
  'wifi.set': TransactionDataEvent<WifiSetEnabledMessageFields>
  'wifi.get': TransactionEvent
  'bluetooth.set': TransactionDataEvent<BluetoothSetEnabledMessageFields>
  'bluetooth.get': TransactionEvent
  'bluetooth.cleanBonds': TransactionEvent
  'group.invite': TransactionDataEvent<GroupInviteData>
  'group.kick': TransactionDataEvent<GroupKickData>
  'tx.cleanup': (channel: string) => void
  'tx.punch': (channel: string) => void
  'shell.command': TransactionDataEvent<ShellCommandMessageFields>
  'shell.keepalive': ChannelEvent<ShellKeepAliveMessageFields>
  'device.install': TransactionDataEvent<InstallData>
  'device.install.status': TransactionDataEvent<{id?: string}>
  'device.install.cancel': TransactionDataEvent<{id: string}>
  'device.shake': TransactionDataEvent<Record<string, never>>
  'device.unlock': TransactionDataEvent<Record<string, never>>
  'device.lock': TransactionDataEvent<Record<string, never>>
  'device.iosPower': TransactionDataEvent<{action: string}>
  'device.source': TransactionEvent
  'device.uninstall': TransactionDataEvent<UninstallMessageFields>
  'storage.upload': TransactionDataEvent<{url: string}>
  'forward.test': TransactionDataEvent<ForwardTestMessageFields>
  'forward.create': TransactionDataEvent<ForwardCreateMessageFields>
  'forward.remove': TransactionDataEvent<ForwardRemoveMessageFields>
  'logcat.start': TransactionDataEvent<LogcatStartMessageFields>
  'logcat.stop': TransactionEvent
  'connect.start': TransactionEvent
  'connect.stop': TransactionEvent
  'browser.open': TransactionDataEvent<BrowserOpenMessageFields>
  'browser.clear': TransactionDataEvent<BrowserClearMessageFields>
  'store.open': TransactionEvent
  'screen.capture': TransactionEvent
  'fs.retrieve': TransactionDataEvent<FileSystemGetMessageFields>
  'fs.list': TransactionDataEvent<FileSystemListMessageFields>
  'fs.push': TransactionDataEvent<FileSystemPushMessageFields>
}

export default function(options: WebsocketOptions) {
  var log = logger.createLogger('websocket')
  var server = http.createServer()
  var io = new Socketio<WebsocketClientEvents, DefaultEventsMap>(server, {
        serveClient: false
      , transports: ['websocket']
      })
  var channelRouter = options.channelRouter || new events.EventEmitter()
  channelRouter.setMaxListeners(0)

  // Output
  var pushSocket = zmqutil.socket('push')
  Promise.all(options.endpoints.push.map(async function(endpoint) {
    return srv.resolve(endpoint).then(function(records) {
      return srv.attempt(records, function(record) {
        log.info('Sending output to "%s"', record.url)
        pushSocket.connect(record.url)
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
  ;[wireutil.global].forEach(function(channel) {
    log.info('Subscribing to permanent channel "%s"', channel)
    sub.subscribe(channel)
  })

  sub.on('message', function(channel: Buffer, data: Buffer) {
    // ZeroMQ matches subscriptions by prefix, so this can be a channel nobody joined
    const name = channel.toString()
    if (channelRouter.listenerCount(name)) {
      channelRouter.emit(name, channel, data)
    }
  })

  io.use(cookieSession({
    name: options.ssid
  , keys: [options.secret]
  }))

  io.use(ip({
    trust: function() {
      return true
    }
  }))

  io.use(auth)

  // Every socket reads a device's row when it becomes ready, to learn whether it is kept for its
  // previous user. A provider restart makes all of its devices ready at once, so share the read
  // between sockets instead of issuing one per socket and device.
  var claimReads = new Map<string, ReturnType<typeof dbapi.loadDeviceBySerial>>()
  function readClaim(serial: string) {
    var pending = claimReads.get(serial)
    if (!pending) {
      pending = dbapi.loadDeviceBySerial(serial)
      claimReads.set(serial, pending)
      var forget = function() {
        if (claimReads.get(serial) === pending) {
          claimReads.delete(serial)
        }
      }
      pending.then(forget, forget)
    }
    return pending
  }

  io.on('connection', function(socket) {
    var req = socket.request as WebsocketRequest
    var user = req.user
    const channels = new Set<string>()
    // For the commands to a device. What goes to a group or to everyone uses the socket itself.
    const push = numbered(pushSocket)
    var messageListener: MessageListener

    const cleanupFences = new Map<string, {channel: string, identity: AuthorizedInput}>()
    const authorizedInput = new WeakMap<object, AuthorizedInput>()
    const authorizedRotations = new WeakMap<object, string>()
    // The user's reservation of a device, by channel, as of the last command that was let through
    const reservations = new Map<string, string>()
    const inputIdentity = (data: object): AuthorizedInput =>
      authorizedInput.get(data) || {gestureId: null, reservationId: null}
    const fenceKey = (channel: string, identity: AuthorizedInput) =>
      JSON.stringify([channel, identity.reservationId, identity.gestureId?.split(':')[0]])
    const cancelGesture = (channel: string, identity: AuthorizedInput) => {
      push.send([channel, wireutil.envelope(new wire.TouchResetMessage({
        seq: 0, ...identity, cancel: true, cancelThrough: true
      }))])
    }
    const resetGesture = (channel: string, identity?: AuthorizedInput) => {
      if (identity) {
        const key = fenceKey(channel, identity)
        const latest = cleanupFences.get(key)
        if (!latest || Number(latest.identity.gestureId?.split(':')[1]) <=
            Number(identity.gestureId?.split(':')[1])) {
          cleanupFences.delete(key)
        }
        cancelGesture(channel, identity)
      }
      else {
        for (const [key, fence] of [...cleanupFences]) {
          if (fence.channel === channel) {
            cleanupFences.delete(key)
            cancelGesture(channel, fence.identity)
          }
        }
      }
    }
    const deviceAccess = new DevicePacketAccess(dbapi.loadDeviceByChannel, dbapi.loadDeviceBySerial)
    socket.use(createDevicePacketGuard(user, dbapi.loadDeviceBySerial, (channel, failure) => {
      socket.emit('tx.cancel', channel, failure)
    }, {
      matches: isDeviceCommand
    , requiresOwner
    , allows: (channel, groups, load) => deviceAccess.allows(channel, groups, load)
    , source: channel => deviceAccess.source(channel)
    , snapshot: device => deviceAccess.snapshot(device)
    , session: channel => deviceAccess.session(channel)
    , checkpoint: () => deviceAccess.checkpoint()
    , current: (channel, checkpoint) => deviceAccess.current(channel, checkpoint)
    , awaitingJoin: (channel, email, groups) =>
        deviceAccess.awaitingJoin(channel, email, groups)
    }, {resetGesture, onAuthorizedRotation(data, reservationId) {
      if (data && typeof data === 'object' && reservationId) {
        authorizedRotations.set(data, reservationId)
      }
    }, onAuthorizedCommand(channel, reservationId) {
      if (reservationId) {
        reservations.set(channel, reservationId)
      }
      else {
        reservations.delete(channel)
      }
    }, onAuthorizedInput(packet, identity) {
      const data = packet[2]
      if (data && typeof data === 'object') {
        authorizedInput.set(data, identity)
      }
      if (packet[0] === 'input.gestureStart' && typeof packet[1] === 'string' &&
          identity.gestureId) {
        const key = fenceKey(packet[1], identity)
        cleanupFences.delete(key)
        cleanupFences.set(key, {channel: packet[1], identity})
        if (cleanupFences.size > 128) {
          const oldest = cleanupFences.values().next().value!
          cleanupFences.delete(fenceKey(oldest.channel, oldest.identity))
          cancelGesture(oldest.channel, oldest.identity)
        }
      }
    }}))
    // Clients can send an event of this name too, with or without data
    const rejected = (error?: Error | null) =>
      log.warn('Socket request rejected: %s', error?.message)
    socket.on('error', rejected)

    user.ip = socket.handshake.query.uip as string | undefined || req.ip
    socket.emit('socket.ip', user.ip)

    // Claim reads still in flight, by serial. A join or leave seen meanwhile is newer than the
    // row being read, so it drops the entry and the read's result is discarded.
    var claimTokens = new Map<string, object>()
    // Last owner seen per serial on this socket, kept across a reboot so restoring the same owner
    // is not reported as someone else taking the device.
    const previousOwners = new Map<string, string>()
    function rememberOwner(serial: string, email?: string | null) {
      if (!email) {
        return
      }
      previousOwners.delete(serial)
      if (previousOwners.size >= 4096) {
        previousOwners.delete(previousOwners.keys().next().value!)
      }
      previousOwners.set(serial, email)
    }
    function sendClaim(serial: string) {
      var token = {}
      claimTokens.set(serial, token)
      readClaim(serial)
        .then(function(device) {
          if (device && claimTokens.get(serial) === token) {
            // Sent even when there is no claim, so that one this viewer saw earlier is cleared
            socket.emit('device.change', {
              important: true
            , data: {serial, ...datautil.claimFor(device, user)}
            })
          }
        })
        .catch(function(err) {
          log.warn('Unable to read the claim on device "%s"', serial, err.message)
        })
        .finally(function() {
          if (claimTokens.get(serial) === token) {
            claimTokens.delete(serial)
          }
        })
    }

    function joinChannel(channel: string) {
      if (channel && typeof channel === 'string' && channel !== wireutil.global &&
          !channels.has(channel)) {
        channels.add(channel)
        if (channelRouter.listenerCount(channel) === 0) {
          sub.subscribe(channel)
        }
        channelRouter.on(channel, messageListener)
      }
    }

    function leaveChannel(channel: string) {
      if (channel && channels.has(channel)) {
        channels.delete(channel)
        channelRouter.removeListener(channel, messageListener)
        if (channel !== wireutil.global && channelRouter.listenerCount(channel) === 0) {
          sub.unsubscribe(channel)
        }
      }
    }

    function createKeyHandler(Klass: new(key: string) => WireEnvelopeMessage) {
      return function(channel: string, data: KeyEventData) {
        push.send([
          channel
        , wireutil.envelope(new Klass(
            data.key
          ))
        ])
      }
    }

    // Anything can arrive as an event's data, so an error costs the client that one event.
    // The only function that can is the client's request for an acknowledgement, which is not
    // supported: sent back as data, it would let the client's answer run outside of the try.
    // Listeners return their promises, so that this also covers an error in their own handlers.
    const client = {
      on<E extends keyof WebsocketClientEvents>(event: E, listener: WebsocketClientEvents[E]) {
        type Listener = (...args: unknown[]) => unknown
        const guarded: Listener = async function(...args) {
          try {
            return await (listener as Listener)(...args.filter(arg => typeof arg !== 'function'))
          }
          catch (err) {
            log.warn('Ignoring event "%s" of "%s"', event, user.email, (err as Error).stack)
            return null
          }
        }
        ;(socket as unknown as events.EventEmitter).on(event, guarded)
        return client
      }
    }

    // Requests to start or stop Remote ADB go out in the order they came, although a start first
    // reads the keys of the user
    let connecting: Promise<void> | null = null
    function sendConnect<T>(ready: Promise<T>, send: (value: T) => void): Promise<void> {
      const sent: Promise<void> = Promise.all([ready, connecting])
        .then(([value]) => send(value))
        .catch(logFailure('start or stop a remote connection for', user.email))
        .finally(function() {
          if (connecting === sent) {
            connecting = null
          }
        })
      connecting = sent
      return sent
    }

    // For writes whose failure the user is not told about
    function logFailure(action: string, subject: string) {
      return function(err: Error) {
        log.error('Unable to %s "%s"', action, subject, err.stack)
      }
    }

    let disconnectSocket: (value?: unknown) => void
    messageListener = wirerouter()
      .on(wire.UpdateAccessTokenMessage, function() {
        socket.emit('user.keys.accessToken.updated')
      })
      .on(wire.DeleteUserMessage, function() {
        disconnectSocket(true)
      })
      .on(wire.DeviceChangeMessage, function(channel, message) {
        deviceAccess.update(message.device.serial, {group: message.device.group!})
        if (user.groups.subscribed.indexOf(message.device.group!.id!) > -1) {
          socket.emit('device.change', {
            important: true
            , data: {
                serial: message.device.serial
              , group: message.device.group
            }
          })
        }
        if (user.groups.subscribed.indexOf(message.device.group!.origin!) > -1 ||
            user.groups.subscribed.indexOf(message.oldOriginGroupId) > -1) {
          socket.emit('user.settings.devices.' + message.action, message)
        }
      })
      .on(wire.UserChangeMessage, function(channel, message) {
        message.targets.forEach(function(target) {
          socket.emit('user.' + target + '.users.' + message.action, message)
        })
      })
      .on(wire.GroupChangeMessage, function(channel, message) {
        if (user.privilege === 'admin' ||
            user.email === message.group.owner.email ||
            !apiutil.isOriginGroup(message.group.class) &&
            (message.action === 'deleted' ||
             message.action === 'updated' &&
             (message.isChangedDates || message.isChangedClass || message.devices.length))) {
          socket.emit('user.settings.groups.' + message.action, message)
        }
        if (message.subscribers.indexOf(user.email) > -1) {
          socket.emit('user.view.groups.' + message.action, message)
        }
      })
      .on(wire.DeviceClaimDroppedMessage, function(channel, message) {
        // The row is written before this is sent, so the guard's next invite and later claim reads
        // see it, but not those still in flight
        deviceAccess.invalidate(message.serial)
        claimReads.delete(message.serial)
        claimTokens.delete(message.serial)
        socket.emit('device.change', {
          important: true
        , data: {serial: message.serial, ...datautil.claimFor({}, user)}
        })
      })
      .on(wire.DeviceMaintenanceMessage, function(channel, message) {
        // The row is written before this is sent, so the guard's next invite reads the flag
        // instead of a snapshot from before it
        deviceAccess.invalidate(message.serial)
        if (message.email) {
          // Flagging drops any reboot claim in the same write, and a claim read still in flight
          // would bring it back
          claimTokens.delete(message.serial)
        }
        if (user.groups.subscribed.indexOf(message.groupId) > -1) {
          socket.emit('device.change', {
            important: true
          , data: {
              serial: message.serial
            , ...(message.email ? datautil.claimFor({}, user) : {})
            , maintenance: message.email ? {
                email: message.email
              , name: message.name || ''
              , reason: message.reason || ''
              , since: message.since || 0
              } : null
            }
          })
        }
      })
      .on(wire.DeviceGroupChangeMessage, function(channel, message) {
        deviceAccess.update(message.serial, {group: message.group})
        if (user.groups.subscribed.indexOf(message.id) > -1) {
          if (user.groups.subscribed.indexOf(message.group.id) > -1) {
            socket.emit('device.updateGroupDevice', {
              important: true
            , data: {
                serial: message.serial
              , group: message.group
              }
            })
          }
          else {
            socket.emit('device.removeGroupDevices', {important: true, devices: [message.serial]})
          }
        }
        else if (user.groups.subscribed.indexOf(message.group.id) > -1) {
          socket.emit('device.addGroupDevices', {important: true, devices: [message.serial]})
        }
      })
      .on(wire.GroupUserChangeMessage, function(channel, message) {
        if (message.users.indexOf(user.email) > -1) {
          deviceAccess.invalidate()
          if (message.isAdded) {
            user.groups.subscribed = _.union(user.groups.subscribed, [message.id])
            if (message.devices.length) {
              socket.emit('device.addGroupDevices', {important: true, devices: message.devices})
            }
          }
          else {
            if (message.devices.length) {
              socket.emit('device.removeGroupDevices', {important: true, devices: message.devices})
            }
            if (message.isDeletedLater) {
              setTimeout(function() {
                deviceAccess.invalidate()
                user.groups.subscribed = _.without(user.groups.subscribed, message.id)
              }, 5000)
            }
            else {
              user.groups.subscribed = _.without(user.groups.subscribed, message.id)
            }
          }
        }
      })
      .on(wire.DeviceLogMessage, function(channel, message) {
        socket.emit('device.log', message)
      })
      .on(wire.DeviceIntroductionMessage, function(channel, message) {
        deviceAccess.update(message.serial, {present: true, ready: false, owner: null
          , usage: null, automationLeaseId: null, group: message.group!})
        if (user.groups.subscribed.indexOf(message.group!.id) > -1) {
          socket.emit('device.add', {
            important: true
          , data: {
              serial: message.serial
            , present: true
            , provider: message.provider
            , owner: null
            , automationLeaseId: null
            , status: message.status
            , ready: false
            , reverseForwards: []
            , group: message.group
            , statusTimeStamp: message.statusTimeStamp
            }
          })
        }
      })
      .on(wire.DeviceReadyMessage, function(channel, message) {
        deviceAccess.released(message.serial)
        deviceAccess.update(message.serial, {ready: true, channel: message.channel})
        socket.emit('device.change', {
          important: true
        , data: {
            serial: message.serial
          , channel: message.channel
          , owner: null // @todo Get rid of need to reset this here.
          , automationLeaseId: null
          , ready: true
          , reverseForwards: [] // @todo Get rid of need to reset this here.
          }
        })
        // A device coming back from a reboot may be kept for its previous user. The wire message
        // does not say, so read the row, or every other viewer would see it as free to take.
        sendClaim(message.serial)
      })
      .on(wire.DevicePresentMessage, function(channel, message) {
        deviceAccess.update(message.serial, {present: true})
        socket.emit('device.change', {
          important: true
        , data: {
            serial: message.serial
          , present: true
          }
        })
      })
      .on(wire.DeviceAbsentMessage, function(channel, message) {
        deviceAccess.released(message.serial)
        deviceAccess.update(message.serial, {present: false})
        socket.emit('device.remove', {
          important: true
        , data: {
            serial: message.serial
          , present: false
          , likelyLeaveReason: 'device_absent'
          }
        })
      })
      .on(wire.JoinGroupMessage, function(channel, message) {
        const previousOwner = previousOwners.get(message.serial)
        rememberOwner(message.serial, message.owner?.email)
        claimTokens.delete(message.serial)
        deviceAccess.joined(message.serial, message.usage, message.owner, message.leaseId)
        const ownerChanged = Boolean(message.owner?.email &&
          message.owner.email !== user.email &&
          message.owner.email !== previousOwner)
        // A join by this user or by the previous owner sends no likelyLeaveReason, so the UI
        // keeps the one it had, such as 'device_absent' after "Restart and Keep Device".
        // The reboot restore in res/app/src/features/control/use-reboot-restore.ts relies on it.
        socket.emit('device.change', {
          important: true
        , data: datautil.applyOwner({
              serial: message.serial
            , owner: message.owner
            , ...(ownerChanged ? {likelyLeaveReason: 'owner_change'} : {})
            , usage: message.usage
            , automationLeaseId: message.leaseId || null
              // Any join ends a claim, in the same write that records the owner
            , ...datautil.claimFor({}, user)
            }
          , user
          )
        })
      })
      .on(wire.JoinGroupByAdbFingerprintMessage, function(channel, message) {
        socket.emit('user.keys.adb.confirm', {
          serial: message.serial
        , title: message.comment
        , fingerprint: message.fingerprint
        })
      })
      .on(wire.AdbKeyRejectedMessage, function(channel, message) {
        if (message.code === wire.AdbKeyRejectionCode.REGISTERED_TO_OTHER_USER ||
            message.code === wire.AdbKeyRejectionCode.MULTIPLE_USERS) {
          socket.emit('user.keys.adb.conflict', {
            serial: message.serial
          , title: message.comment
          , fingerprint: message.fingerprint
          })
        }
      })
      .on(wire.LeaveGroupMessage, function(channel, message) {
        if (message.reason !== 'device_absent') {
          // Also when the device was reported absent first, which already took its owner away
          socket.emit('device.released', {
            serial: message.serial
          , reservationId: message.owner?.reservationId
          })
        }
        if (!deviceAccess.released(message.serial, message.owner)) {
          return
        }
        rememberOwner(message.serial, message.owner?.email)
        claimTokens.delete(message.serial)
        socket.emit('device.change', {
          important: true
        , data: datautil.applyOwner({
              serial: message.serial
            , owner: null
            , usage: null
            , automationLeaseId: null
            , likelyLeaveReason: message.reason
            }
          , user
          )
        })
        // A device leaving because it went away may be kept for this owner while it reboots
        if (message.reason === 'device_absent') {
          sendClaim(message.serial)
        }
      })
      .on(wire.DeviceStatusMessage, function(channel, message: LabelledStatusMessage) {
        deviceAccess.invalidate(message.serial)
        message.likelyLeaveReason = 'status_change'
        socket.emit('device.change', {
          important: true
        , data: message
        })
      })
      .on(wire.DeviceIdentityMessage, function(channel, message) {
        datautil.applyData(message)
        socket.emit('device.change', {
          important: true
        , data: message
        })
      })
      .on(wire.DevicePropertiesMessage, function(_channel, message) {
        const ios = readIosProperties(message.properties)
        if (ios) {
          socket.emit('device.change', {important: false, data: {serial: message.serial, ios}})
        }
      })
      .on(wire.TransactionProgressMessage, function(channel, message) {
        socket.emit('tx.progress', channel.toString(), message)
      })
      .on(wire.TransactionDoneMessage, function(channel, message) {
        deviceAccess.inviteReplied(channel.toString(), message.source, user.email
        , message.success, message.body)
        socket.emit('tx.done', channel.toString(), message)
      })
      .on(wire.DeviceLogcatEntryMessage, function(channel, message) {
        socket.emit('logcat.entry', message)
      })
      .on(wire.DeviceLogcatEndedMessage, function(channel, message) {
        socket.emit('logcat.ended', message)
      })
      .on(wire.AirplaneModeEvent, function(channel, message) {
        socket.emit('device.change', {
          important: true
        , data: {
            serial: message.serial
          , airplaneMode: message.enabled
          }
        })
      })
      .on(wire.BatteryEvent, function(channel, message: SerialStripped<BatteryEvent>) {
        var serial = message.serial
        delete message.serial
        socket.emit('device.change', {
          important: false
        , data: {
            serial: serial
          , battery: message
          }
        })
      })
      .on(wire.DeviceBrowserMessage, function(channel, message: StrippedBrowserMessage) {
        var serial = message.serial
        delete message.serial
        socket.emit('device.change', {
          important: true
        , data: datautil.applyBrowsers({
            serial: serial
          , browser: message
          })
        })
      })
      .on(wire.ConnectivityEvent, function(channel, message: SerialStripped<ConnectivityEvent>) {
        var serial = message.serial
        delete message.serial
        socket.emit('device.change', {
          important: false
        , data: {
            serial: serial
          , network: message
          }
        })
      })
      .on(wire.PhoneStateEvent, function(channel, message: SerialStripped<PhoneStateEvent>) {
        var serial = message.serial
        delete message.serial
        socket.emit('device.change', {
          important: false
        , data: {
            serial: serial
          , network: message
          }
        })
      })
      .on(wire.RotationEvent, function(channel, message) {
        socket.emit('device.change', {
          important: false
        , data: {
            serial: message.serial
          , display: {
              rotation: message.rotation
            }
          }
        })
      })
      .on(wire.ReverseForwardsEvent, function(channel, message) {
        socket.emit('device.change', {
          important: false
        , data: {
            serial: message.serial
          , reverseForwards: message.forwards
          }
        })
      })
      .handler()

    // Global messages
    //
    // @todo Use socket.io to push global events to all clients instead
    // of listening on every connection, otherwise we're very likely to
    // hit EventEmitter's leak complaints (plus it's more work)
    channelRouter.on(wireutil.global, messageListener)

    // User's private group
    joinChannel(user.group)

    new Promise(function(resolve) {
      disconnectSocket = resolve
      socket.on('disconnect', resolve)
      client
        // Global messages for all clients using socket.io
        //
        // Device note
        .on('device.note', function(data) {
          return dbapi.setDeviceNote(data.serial, data.note)
            .then(checkWritten)
            .then(function() {
              return dbapi.loadDevice(user.groups.subscribed, data.serial)
            })
            .then(function(cursor) {
              return cursor.toArray()
            })
            .then(function(devices) {
              // None when the device is not in the user's groups
              devices.forEach(function(device) {
                io.emit('device.change', {
                  important: true
                , data: {
                    serial: device.serial
                  , notes: device.notes
                  }
                })
              })
            })
            .catch(logFailure('save or announce the note of device', data.serial))
        })
        // Client specific messages
        //
        // Settings
        .on('user.settings.update', function(data) {
          return dbapi.updateUserSettings(user.email, data)
            .then(checkWritten)
            .catch(logFailure('save the settings of', user.email))
        })
        .on('user.settings.reset', function() {
          return dbapi.resetUserSettings(user.email)
            .then(checkWritten)
            .catch(logFailure('reset the settings of', user.email))
        })
        .on('user.keys.accessToken.generate', function(data) {
          var jwt = jwtutil.encode({
            payload: {
              email: user.email
            , name: user.name
            }
          , secret: options.secret
          })

          var tokenId = util.format('%s-%s', uuid.v4(), uuid.v4()).replace(/-/g, '')
          var title = data.title

          return dbapi.saveUserAccessToken(user.email, {
            title: title
          , id: tokenId
          , jwt: jwt
          })
            .then(checkWritten)
            .then(function() {
              socket.emit('user.keys.accessToken.generated', {
                title: title
              , tokenId: tokenId
              })
            })
            .catch(logFailure('create an access token for', user.email))
        })
        .on('user.keys.accessToken.remove', function(data) {
          return dbapi.removeUserAccessToken(user.email, data.title)
            .then(checkWritten)
            .then(function() {
              socket.emit('user.keys.accessToken.updated')
            })
            .catch(logFailure('remove an access token of', user.email))
        })
        .on('user.keys.adb.add', function(data) {
          return Promise.resolve(adb.util.parsePublicKey(data.key))
            .then(function(key) {
              return dbapi.lookupUsersByAdbKey(key.fingerprint)
                .then(function(cursor) {
                  return cursor.toArray()
                })
                .then(function(users) {
                  if (users.length) {
                    throw new dbapi.DuplicateSecondaryIndexError()
                  }
                  else {
                    return dbapi.insertUserAdbKey(user.email, {
                      title: data.title
                    , fingerprint: key.fingerprint
                    , publicKey: data.key.trim()
                    })
                      .then(checkWritten)
                  }
                })
                .then(function() {
                  socket.emit('user.keys.adb.added', {
                    title: data.title
                  , fingerprint: key.fingerprint
                  })
                })
            })
            .then(function() {
              pushSocket.send([
                wireutil.global
              , wireutil.envelope(new wire.AdbKeysUpdatedMessage())
              ])
            })
            .catch(function(err) {
              if (!(err instanceof dbapi.DuplicateSecondaryIndexError)) {
                throw err
              }
              socket.emit('user.keys.adb.error', {
                message: 'Someone already added this key'
              })
            })
            .catch(function(err) {
              socket.emit('user.keys.adb.error', {
                message: err.message
              })
            })
        })
        .on('user.keys.adb.accept', function(data) {
          if (!data || typeof data.fingerprint !== 'string' || !data.fingerprint) {
            return Promise.resolve(null)
          }
          var title = typeof data.title === 'string' ? data.title : ''
          var serial = typeof data.serial === 'string' ? data.serial : ''
          return Promise.resolve(dbapi.lookupUsersByAdbKey(data.fingerprint))
            .then(function(cursor) {
              return cursor.toArray()
            })
            .then(function(users) {
              var own = users.some(function(existing) {
                return existing.email === user.email
              })
              if (own) {
                return null
              }
              if (users.length) {
                socket.emit('user.keys.adb.conflict', {
                  serial: serial
                , title: title
                , fingerprint: data.fingerprint
                })
                // Another account registered the key after the dialog opened. Fail the pending
                // connection now instead of leaving it to the 120 s wait for the key.
                pushSocket.send([
                  user.group
                , wireutil.envelope(new wire.AdbKeyRejectedMessage(
                    serial
                  , data.fingerprint
                  , title || null
                  , 'ADB key belongs to another user'
                  , wire.AdbKeyRejectionCode.REGISTERED_TO_OTHER_USER
                  ))
                ])
                return null
              }
              return dbapi.insertUserAdbKey(user.email, {
                title: title
              , fingerprint: data.fingerprint
              })
                .then(checkWritten)
                .then(function() {
                  socket.emit('user.keys.adb.added', {
                    title: title
                  , fingerprint: data.fingerprint
                  })
                  pushSocket.send([
                    user.group
                  , wireutil.envelope(new wire.AdbKeysUpdatedMessage())
                  ])
                })
            })
            .catch(function(err) {
              log.error('Failed to accept ADB key "%s"', data.fingerprint, err.stack)
            })
        })
        .on('user.keys.adb.remove', function(data) {
          return dbapi.deleteUserAdbKey(user.email, data.fingerprint)
            .then(checkWritten)
            .then(function(stats) {
              socket.emit('user.keys.adb.removed', data)
              if (stats.replaced) {
                // So the user's devices stop accepting the key for new connections
                pushSocket.send([
                  user.group
                , wireutil.envelope(new wire.AdbKeysUpdatedMessage({
                    removedFingerprint: data.fingerprint
                  }))
                ])
              }
            })
            .catch(logFailure('remove an ADB key of', user.email))
        })
        // Touch events
        .on('input.touchDown', function(channel, data) {
          push.send([
            channel
          , wireutil.envelope(new wire.TouchDownMessage({
              seq: data.seq, contact: data.contact, x: data.x, y: data.y
            , pressure: data.pressure, ...inputIdentity(data)
            }))
          ])
        })
        .on('input.touchMove', function(channel, data) {
          try {
            push.send([
              channel
            , wireutil.envelope(new wire.TouchMoveMessage({
                seq: data.seq, contact: data.contact, x: data.x, y: data.y
              , pressure: data.pressure, ...inputIdentity(data)
              }))
            ])
          }
          catch(err) {
            // workaround for https://github.com/openstf/stf/issues/1180
            log.error('input.touchMove had an error', (err as Error).stack)
          }
        })
        .on('input.touchUp', function(channel, data) {
          push.send([
            channel
          , wireutil.envelope(new wire.TouchUpMessage({
              seq: data.seq, contact: data.contact, ...inputIdentity(data)
            }))
          ])
        })
        .on('input.touchCommit', function(channel, data) {
          push.send([
            channel
          , wireutil.envelope(new wire.TouchCommitMessage({seq: data.seq, ...inputIdentity(data)}))
          ])
        })
        .on('input.touchReset', function(channel, data) {
          push.send([
            channel
          , wireutil.envelope(new wire.TouchResetMessage({
              seq: data.seq, ...inputIdentity(data), cancel: false
            }))
          ])
        })
        .on('input.gestureStart', function(channel, data) {
          const identity = inputIdentity(data)
          const supplied = data.displayRevision
          let displayRevision: string | null = null
          if (typeof supplied !== 'undefined') {
            displayRevision = typeof supplied === 'string' && /^[a-z0-9-]{1,64}$/i.test(supplied) ?
              supplied : 'invalid'
          }
          push.send([
            channel
          , wireutil.envelope(new wire.GestureStartMessage({
              seq: data.seq, ...identity, displayRevision
            }))
          ])
        })
        .on('input.gestureStop', function(channel, data) {
          const identity = inputIdentity(data)
          // Dispatch does not acknowledge completion at the provider. Keep the
          // source fence so disconnect also cancels buffered, already sent gestures.
          push.send([
            channel
          , wireutil.envelope(new wire.GestureStopMessage({seq: data.seq, ...identity}))
          ])
        })
        // Key events
        .on('input.keyDown', createKeyHandler(wire.KeyDownMessage))
        .on('input.keyUp', createKeyHandler(wire.KeyUpMessage))
        .on('input.keyPress', createKeyHandler(wire.KeyPressMessage))
        .on('input.type', function(channel, data) {
          push.send([
            channel
          , wireutil.envelope(new wire.TypeMessage(
              data.text
            ))
          ])
        })
        .on('display.rotate', function(channel, data) {
          const reservationId = authorizedRotations.get(data)
          push.send([
            channel
          , wireutil.envelope(new wire.RotateMessage({rotation: data.rotation
            , ...(reservationId ? {requester: user.email, reservationId} : {})}))
          ])
        })
        .on('display.foldablePosture', function(channel, responseChannel, data) {
          if (!data || !isFoldablePostureMode(data.mode) ||
            typeof data.revision !== 'string' ||
            !/^[a-z0-9-]{1,64}$/i.test(data.revision) || channel.startsWith('ios:')) {
            socket.emit('tx.cancel', responseChannel, {
              success: false
            , data: 'Invalid Foldable posture request'
            })
            return
          }
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(responseChannel, new wire.FoldablePostureMessage({
              mode: data.mode, revision: data.revision, requester: user.email
            }))
          ])
        })
        // Transactions
        .on('clipboard.paste', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.PasteMessage(data.text)
            )
          ])
        })
        .on('clipboard.copy', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.CopyMessage()
            )
          ])
        })
        .on('device.identify', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.PhysicalIdentifyMessage()
            )
          ])
        })
        .on('device.reboot', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.RebootMessage(reservations.get(channel))
            )
          ])
        })
        .on('account.check', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.AccountCheckMessage(data)
            )
          ])
        })
        .on('account.remove', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.AccountRemoveMessage(data)
            )
          ])
        })
        .on('account.addmenu', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.AccountAddMenuMessage()
            )
          ])
        })
        .on('account.add', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.AccountAddMessage(data.user, data.password)
            )
          ])
        })
        .on('account.get', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.AccountGetMessage(data)
            )
          ])
        })
        .on('sd.status', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.SdStatusMessage()
            )
          ])
        })
        .on('ringer.set', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.RingerSetMessage(data.mode)
            )
          ])
        })
        .on('ringer.get', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.RingerGetMessage()
            )
          ])
        })
        .on('wifi.set', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.WifiSetEnabledMessage(data.enabled)
            )
          ])
        })
        .on('wifi.get', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.WifiGetStatusMessage()
            )
          ])
        })
        .on('bluetooth.set', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
            , wireutil.transaction(
              responseChannel
              , new wire.BluetoothSetEnabledMessage(data.enabled)
            )
          ])
        })
        .on('bluetooth.get', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
            , wireutil.transaction(
              responseChannel
              , new wire.BluetoothGetStatusMessage()
            )
          ])
        })
        .on('bluetooth.cleanBonds', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
            , wireutil.transaction(
              responseChannel
              , new wire.BluetoothCleanBondedMessage()
            )
          ])
        })
        .on('group.invite', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          deviceAccess.invited(responseChannel, channel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.GroupMessage(
                new wire.OwnerMessage(
                  user.email
                , user.name
                , user.group
                )
              , data.timeout || null
              , wireutil.toDeviceRequirements(data.requirements)
              )
            )
          ])
        })
        .on('group.kick', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.UngroupMessage(
                wireutil.toDeviceRequirements(data.requirements)
              , data.reservationId ?? reservations.get(channel)
              )
            )
          ])
        })
        .on('tx.cleanup', function(channel) {
          deviceAccess.forgetInvite(channel)
          leaveChannel(channel)
        })
        .on('tx.punch', function(channel) {
          joinChannel(channel)
          socket.emit('tx.punch', channel)
        })
        .on('shell.command', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.ShellCommandMessage(data)
            )
          ])
        })
        .on('shell.keepalive', function(channel, data) {
          push.send([
            channel
          , wireutil.envelope(new wire.ShellKeepAliveMessage(data))
          ])
        })
        .on('device.install', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.InstallMessage(
                data.href
              , data.launch === true
              , JSON.stringify(data.manifest)
              , data.requestId
              )
            )
          ])
        })
        .on('device.shake', function(channel, responseChannel) {
          if (!channel.startsWith('ios:')) {
            return
          }
          joinChannel(responseChannel)
          push.send([channel, wireutil.transaction(responseChannel, new wire.IosShakeMessage())])
        })
        .on('device.unlock', function(channel, responseChannel) {
          if (!channel.startsWith('ios:')) {
            return
          }
          joinChannel(responseChannel)
          push.send([channel, wireutil.transaction(responseChannel, new wire.IosUnlockMessage())])
        })
        .on('device.lock', function(channel, responseChannel) {
          if (!channel.startsWith('ios:')) {
            return
          }
          joinChannel(responseChannel)
          push.send([channel, wireutil.transaction(responseChannel, new wire.IosLockMessage())])
        })
        .on('device.iosPower', function(channel, responseChannel, data) {
          if (!channel.startsWith('ios:') || !['reboot', 'shutdown'].includes(data?.action)) {
            return
          }
          joinChannel(responseChannel)
          push.send([channel, wireutil.transaction(responseChannel,
            new wire.IosPowerMessage(data.action))])
        })
        .on('device.source', function(channel, responseChannel) {
          if (!channel.startsWith('ios:')) {
            return
          }
          joinChannel(responseChannel)
          push.send([channel, wireutil.transaction(responseChannel, new wire.IosSourceMessage())])
        })
        .on('device.install.status', function(channel, responseChannel, data) {
          if (!channel.startsWith('ios:')) {
            return
          }
          joinChannel(responseChannel)
          push.send([channel, wireutil.transaction(responseChannel,
            new wire.IosInstallStatusMessage(data))])
        })
        .on('device.install.cancel', function(channel, responseChannel, data) {
          if (!channel.startsWith('ios:')) {
            return
          }
          joinChannel(responseChannel)
          push.send([channel, wireutil.transaction(responseChannel,
            new wire.IosInstallCancelMessage(data))])
        })
        .on('device.uninstall', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.UninstallMessage(data)
            )
          ])
        })
        .on('storage.upload', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          return postRequest({
              url: util.format(
                '%sapi/v1/resources?channel=%s'
              , options.storageUrl
              , responseChannel
              )
            , json: true
            , body: {
                url: data.url
              }
            })
            .catch(function(err) {
              log.error('Storage upload had an error', err.stack)
              leaveChannel(responseChannel)
              socket.emit('tx.cancel', responseChannel, {
                success: false
              , data: 'fail_upload'
              })
            })
        })
        .on('forward.test', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          if (!data.targetHost || data.targetHost === 'localhost') {
            data.targetHost = user.ip
          }
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.ForwardTestMessage(data)
            )
          ])
        })
        .on('forward.create', function(channel, responseChannel, data) {
          if (!data.targetHost || data.targetHost === 'localhost') {
            data.targetHost = user.ip
          }
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.ForwardCreateMessage(data)
            )
          ])
        })
        .on('forward.remove', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.ForwardRemoveMessage(data)
            )
          ])
        })
        .on('logcat.start', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.LogcatStartMessage(data)
            )
          ])
        })
        .on('logcat.stop', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.LogcatStopMessage()
            )
          ])
        })
        .on('connect.start', function(channel, responseChannel) {
          joinChannel(responseChannel)
          const reservationId = reservations.get(channel)
          // Read fresh, as keys may have been added or filled in since the socket was opened
          const keys = dbapi.loadUserAdbPublicKeys(user.email)
            .catch(function(err) {
              log.error('Failed to load ADB public keys of "%s"', user.email, err.stack)
              return []
            })
          return sendConnect(keys, function(adbPublicKeys) {
            push.send([
              channel
            , wireutil.transaction(
                responseChannel
              , new wire.ConnectStartMessage(user.email, adbPublicKeys, reservationId)
              )
            ])
          })
        })
        .on('connect.stop', function(channel, responseChannel) {
          joinChannel(responseChannel)
          const message = new wire.ConnectStopMessage(reservations.get(channel))
          const send = () => push.send([channel, wireutil.transaction(responseChannel, message)])
          return connecting ? sendConnect(connecting, send) : send()
        })
        .on('browser.open', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.BrowserOpenMessage(data)
            )
          ])
        })
        .on('browser.clear', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.BrowserClearMessage(data)
            )
          ])
        })
        .on('store.open', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.StoreOpenMessage()
            )
          ])
        })
        .on('screen.capture', function(channel, responseChannel) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.ScreenCaptureMessage()
            )
          ])
        })
        .on('fs.retrieve', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.FileSystemGetMessage(data)
            )
          ])
        })
        .on('fs.list', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.FileSystemListMessage(data)
            )
          ])
        })
        .on('fs.push', function(channel, responseChannel, data) {
          joinChannel(responseChannel)
          push.send([
            channel
          , wireutil.transaction(
              responseChannel
            , new wire.FileSystemPushMessage(data)
            )
          ])
        })
    })
    .finally(function() {
      const cleanupChannels = new Set([...cleanupFences.values()].map(fence => fence.channel))
      for (const channel of cleanupChannels) {
        resetGesture(channel)
      }
      // Clean up all listeners and subscriptions
      channelRouter.removeListener(wireutil.global, messageListener)
      channels.forEach(function(channel) {
        channelRouter.removeListener(channel, messageListener)
        if (channel !== wireutil.global && channelRouter.listenerCount(channel) === 0) {
          sub.unsubscribe(channel)
        }
      })
      channels.clear()
      socket.disconnect(true)
      if (typeof socket.removeAllListeners === 'function') {
        socket.removeAllListeners()
      }
      // A request that was still being checked can be rejected after this
      socket.on('error', rejected)
    })
    .catch(function(err) {
      // Cannot guarantee integrity of client
      log.error(
        'Client had an error, disconnecting due to probable loss of integrity'
      , err.stack
      )
      // move 'socket.disconnect(true)' statement to finally block instead!
    })
  })

  lifecycle.observe(function() {
    [pushSocket, sub].forEach(function(sock) {
      try {
        sock.close()
      }
      catch (err) {
        // No-op
      }
    })
  })

  server.listen(options.port)
  log.info('Listening on port %d', options.port)

  return {
    server
  , io
  , channelRouter
  }
}
