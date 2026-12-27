/**
* Copyright © 2019-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import util from 'util'
import {setTimeout as delay} from 'node:timers/promises'

import _ from 'lodash'
import * as uuid from 'uuid'
import adbutil from '../../../util/adbutil.js'
import dbapi from '../../../db/api.js'
import logger from '../../../util/logger.js'
import datautil from '../../../util/datautil.js'
import deviceutil from '../../../util/deviceutil.js'
import grouputil, {adbReservationCapability} from '../../../util/grouputil.js'
import {
  automationReleaseTimeoutMs, iosAutomationCaptureTimeoutMs, iosScreenLifecycleCaptureTimeoutMs
, iosScreenWakeFailed, isAutomationLeaseTimeout
} from '../../../util/automation-lease.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import wirerouter from '../../../wire/router.js'
import {numbered} from '../../../wire/ordered.js'

import apiutil from '../../../util/apiutil.js'
import {deviceCleanupTimeoutMs} from '../../../util/cleanup-timeout.js'
import {getUserUsage, getUserUsageTotals} from './usage.js'
import jwtutil from '../../../util/jwtutil.js'
import type {AccessTokenDocument, DeviceDocument, UserDocument} from '../../../types/stf.js'
import lockutil from '../../../util/lockutil.js'
import type {Response} from 'express'
import type {
  AddUserDeviceBody
, AutomationLeaseBody
, ApiLock
, ApiRequest
, MessageListener
} from '../../../types/units-api.js'

var adb = adbutil()

var log = logger.createLogger('api:controllers:user')

// How long a release can still arrive after its device went away. The provider gives the worker 10 s
// to end.
const absentReleaseTimeoutMs = 15000

// How long the owner of a device whose worker is back can take to get it again. It is well below a
// second, unless the processor or the database is slow.
const handBackTimeoutMs = 5000

const missingAdbReservationCapability =
  new grouputil.RequirementMismatchError(adbReservationCapability.name).message

function reservationTimeout(device: DeviceDocument, screenLifecycle = false) {
  // The iOS provider drains CoreDevice and hands WDA over before acknowledging.
  if (device.platform === 'iOS') {
    return screenLifecycle ? iosScreenLifecycleCaptureTimeoutMs : iosAutomationCaptureTimeoutMs
  }
  return 5000
}

function releaseTimeout(device: DeviceDocument) {
  // An Android device first cleans up after its owner.
  return device.platform === 'iOS' ? reservationTimeout(device) : deviceCleanupTimeoutMs + 5000
}

function getUser(req: ApiRequest, res: Response) {
  // delete req.user.groups.lock
  res.json({
    success: true
  , description: 'User Profile'
  , user: req.user
  })
}

function getUserDevices(req: ApiRequest, res: Response) {
  var fields = req.swagger.params.fields.value

  dbapi.loadUserDevices(req.user.email)
    .then(function(cursor) {
      return cursor.toArray()
        .then(function(list: DeviceDocument[]) {
          var deviceList: Partial<DeviceDocument>[] = []

          list.forEach(function(device) {
            datautil.normalize(device, req.user)
            var responseDevice: Partial<DeviceDocument> = device
            if (fields) {
              responseDevice = _.pick(device, fields.split(','))
            }
            deviceList.push(responseDevice)
          })

          res.json({
            success: true
          , description: 'Controlled devices information'
          , devices: deviceList
          })
        })
    })
    .catch(function(err) {
      log.error('Failed to load device list: ', err.stack)
      res.status(500).json({
        success: false
      , description: 'Internal Server Error'
      })
    })
}

function withVisibleDevice(
  req: ApiRequest
, res: Response
, serial: string
, handler: (device: DeviceDocument) => unknown
) {
  return dbapi.loadDevice(req.user.groups.subscribed, serial)
    .then(function(cursor) {
      return cursor.toArray()
    })
    .then(function([device]) {
      if (!device) {
        return apiutil.respond(res, 404, 'Device not found')
      }
      datautil.normalize(device, req.user)
      return handler(device)
    })
    .catch(function(err) {
      apiutil.internalError(res, 'Failed to load device "%s": ', serial, err.stack)
    })
}

function withOwnedDevice(
  req: ApiRequest
, res: Response
, serial: string
, notOwnedMessage: string | ((device: DeviceDocument) => string)
, handler: (device: DeviceDocument) => void
, access: 'manual' | 'read' = 'manual'
) {
  return withVisibleDevice(req, res, serial, device =>
    handleOwnedDevice(req, res, device, notOwnedMessage, handler, access))
}

function handleOwnedDevice(
  req: ApiRequest
, res: Response
, device: DeviceDocument
, notOwnedMessage: string | ((device: DeviceDocument) => string)
, handler: (device: DeviceDocument) => void
, access: 'manual' | 'read' = 'manual'
) {
  if (!deviceutil.isOwnedByUser(device, req.user)) {
    apiutil.respond(res, 403, typeof notOwnedMessage === 'function' ?
      notOwnedMessage(device) :
      notOwnedMessage)
    return
  }

  if (device.automationLeaseId && access === 'manual') {
    apiutil.respond(res, 409,
      'Device has a coordinator lease; use its fenced automation release endpoint')
    return
  }
  handler(device)
}

// Like withVisibleDevice, but a device that waits to go back to the requester is released right
// away: nobody has it, so there is no worker to ask, and it would be theirs again later. A request
// for one reservation leaves that alone, as a claim does not tell which one it comes from.
function withoutOwnClaim(
  req: ApiRequest
, res: Response
, serial: string
, reservationId: string | undefined
, handler: (device: DeviceDocument) => void
) {
  type VisibleDevice = DeviceDocument & {claimedByYou?: boolean}
  const deadline = Date.now() + handBackTimeoutMs
  const attempt = (): Promise<unknown> => withVisibleDevice(req, res, serial
  , async(device: VisibleDevice) => {
    if (!device.claimedByYou || reservationId) {
      handler(device)
      return
    }
    // With its worker ready, the processor may be handing the device over already. Then there is an
    // owner to release soon.
    const handingBack = device.present && device.ready &&
      device.status === wire.DeviceStatus.ONLINE
    if (!handingBack || Date.now() >= deadline) {
      if (await dbapi.dropRestoreClaim(serial, req.user.email)) {
        // No worker leaves a group, which is what others would hear of otherwise
        req.options.pushdev.send([
          wireutil.global
        , wireutil.envelope(new wire.DeviceClaimDroppedMessage(serial))
        ])
        apiutil.respond(res, 200, 'Device successfully removed')
        return
      }
      // The owner has the device again, or is still on the row of an absent device until the old
      // worker has said goodbye
      if (Date.now() >= deadline + 1000) {
        apiutil.respond(res, 409, 'Device reservation changed')
        return
      }
    }
    await delay(100)
    await attempt()
  })
  return attempt()
}

function getUserDeviceBySerial(req: ApiRequest, res: Response) {
  var serial = req.swagger.params.serial.value
  var fields = req.swagger.params.fields.value

  withOwnedDevice(req, res, serial, 'Device is not owned by you'
  , function(device) {
    var responseDevice: Partial<DeviceDocument> = device
    if (fields) {
      responseDevice = _.pick(device, fields.split(','))
    }

    return res.json({
      success: true
    , description: 'Controlled device information'
    , device: responseDevice
    })
  }, 'read')
}

function authorizeAutomationLease(
  req: ApiRequest<AddUserDeviceBody | AutomationLeaseBody>, res: Response
) {
  if (req.options.automationLeaseAccounts?.includes(req.user.email)) {
    return true
  }
  apiutil.respond(res, 403, 'Managed automation leases require an authorized service account')
  return false
}

// Names the session a request is for, as it can reach the device after a release and the next
// reservation. An administrator may act on the device of somebody else, whoever has it by then.
function ownReservation(req: ApiRequest, device: DeviceDocument) {
  return device.owner?.email === req.user.email ? device.owner.reservationId : null
}

function ungroupDevice(
  push: ReturnType<typeof numbered>
, serial: string
, channel: string
, reservationId?: string | null
) {
  const requirements = wireutil.toDeviceRequirements({serial: {value: serial, match: 'exact'}})
  push.send([
    channel, wireutil.envelope(new wire.UngroupMessage(requirements, reservationId))
  ])
}

async function captureUserDevice(
  req: ApiRequest
, res: Response
, capture: {
    serial: string
    timeout: number | null
    usage: 'automation' | 'adb' | null
    leaseId: string | null
    screenLifecycle?: boolean
  }
) {
  const {serial, timeout, usage, leaseId, screenLifecycle} = capture
  const lock: ApiLock = {}
  let settled = false
  let cleanupWait: (() => void) | undefined
  let cancelAdbReservation: (() => void) | null = null
  const cleanup = (confirmed = false) => {
    const pending = !settled
    if (pending) {
      settled = true
      res.off('close', cleanup)
      cleanupWait?.()
      if (!confirmed) {
        cancelAdbReservation?.()
      }
    }
    // A pending DB call can acquire the lock after the response has closed.
    const device = lock.device
    if (device) {
      delete lock.device
      lockutil.unlockDevice({device})
    }
    return pending
  }
  if (res.destroyed) {
    return
  }
  res.once('close', cleanup)

  const deviceRequest = {swagger: req.swagger, user: req.user, body: {serial}}
  await lockutil.lockGenericDevice(deviceRequest, res, lock, dbapi.lockDeviceByCurrent)
    .then(async function(lockingSuccessed) {
      if (!lockingSuccessed || settled || res.destroyed) {
        cleanup()
      }
      else {
        const device: DeviceDocument & {claimed?: boolean} = lock.device!

        datautil.normalize(device, req.user)
        if (!deviceutil.maintenanceAllows(device, req.user, usage)) {
          cleanup()
          res.status(403).json({
            success: false
          , description: 'Device is under maintenance'
          })
          return
        }
        if (!deviceutil.isAddable(device, req.user, usage) || (usage === 'adb' &&
            (device.platform !== 'Android' || device.automationLeaseId || device.claimed))) {
          cleanup()
          res.status(403).json({
            success: false
          , description: 'Device is being used or not available'
          })
          return
        }
        const released = leaseId &&
          await dbapi.hasDeviceAutomationRelease(serial, req.user.email, leaseId)
        if (settled || res.destroyed) {
          cleanup()
          return
        }
        if (released) {
          cleanup()
          apiutil.respond(res, 409, 'Automation lease ID was already released')
          return
        }

        const adbReservationId = usage === 'adb' ? uuid.v4() : null
        const responseChannel = adbReservationId || (device.platform === 'iOS' && leaseId) ?
          'txn_' + uuid.v4() : null

        // Stop waiting if the provider has not acknowledged the reservation.
        const responseTimer = setTimeout(function() {
          if (cleanup() && !res.destroyed) {
            res.status(504).json({
              success: false
            , description: 'Device is not responding'
            })
          }
        }, reservationTimeout(device, screenLifecycle))

        const messageListener = wirerouter()
          .on(wire.JoinGroupMessage, function(channel, message) {
            if (String(channel) === wireutil.global && message.serial === serial &&
                message.owner.email === req.user.email && (message.leaseId || null) === leaseId &&
                // A concurrent reservation by the same user in the other mode is not this one.
                (message.usage || null) === usage &&
                (usage !== 'adb' ||
                  (message.owner.group === req.user.group &&
                    message.owner.reservationId === adbReservationId)) &&
                !res.destroyed && cleanup(true)) {
              if (cancelAdbReservation) {
                res.once('close', () => {
                  if (!res.writableFinished) {
                    cancelAdbReservation?.()
                  }
                })
              }
              res.json({
                success: true
              , description: 'Device successfully added'
              , owner: message.owner
              , deviceChannel: device.channel
              , ...(leaseId ? {leaseId} : {})
              })
            }
          })
          .on(wire.TransactionDoneMessage, function(channel, message) {
            if (String(channel) !== responseChannel ||
                message.source !== serial || message.success || settled || res.destroyed) {
              return
            }
            if (adbReservationId) {
              const unsupported = message.data === missingAdbReservationCapability
              if (unsupported) {
                // An older worker rejects the required capability before attempting the join.
                cancelAdbReservation = null
              }
              cleanup()
              const description = unsupported ?
                'The Android provider must be upgraded to support fenced ADB reservations' :
                'The device could not be reserved for ADB'
              apiutil.respond(res, unsupported ? 501 : 409, description)
              return
            }
            // Only a confirmed pre-capture wake refusal can resolve a failed transaction.
            if (message.data === iosScreenWakeFailed && cleanup() && !res.destroyed) {
              res.status(409).json({success: false, code: iosScreenWakeFailed
                , description: 'iPhone screen could not be unlocked'})
            }
          })
          .handler()

        cleanupWait = () => {
          clearTimeout(responseTimer)
          req.options.channelRouter.removeListener(wireutil.global, messageListener)
          if (responseChannel) {
            req.options.channelRouter.removeListener(responseChannel, messageListener)
            req.options.sub.unsubscribe(responseChannel)
          }
        }
        req.options.channelRouter.on(wireutil.global, messageListener)
        if (responseChannel) {
          req.options.channelRouter.on(responseChannel, messageListener)
          req.options.sub.subscribe(responseChannel)
        }
        if (res.destroyed) {
          cleanup()
          return
        }
        const requirements: Record<string, wireutil.RequirementSpec> = {
          serial: {value: serial, match: 'exact'}
        }
        if (adbReservationId) {
          // The worker checks the capability before joining, even if it replaced
          // a newer worker on the stable device channel during a rolling update.
          const {name, version} = adbReservationCapability
          requirements[name] = {value: version, match: 'exact'}
        }
        const group = new wire.GroupMessage(
          new wire.OwnerMessage(req.user.email, req.user.name, req.user.group, adbReservationId)
        , timeout
        , wireutil.toDeviceRequirements(requirements)
        , usage
        , leaseId
        , device.platform === 'iOS' && screenLifecycle === true ? true : null
        )
        const push = numbered(req.options.push)
        if (adbReservationId) {
          // A disconnect can arrive before the worker publishes the owner. The numbers
          // preserve the order and the worker waits for its pending join.
          cancelAdbReservation = () => {
            try {
              ungroupDevice(push, serial, device.channel, adbReservationId)
            }
            catch (error) {
              log.warn('Could not cancel an unconfirmed ADB reservation: %s', error)
            }
          }
        }
        push.send([device.channel, responseChannel ?
          wireutil.transaction(responseChannel, group) : wireutil.envelope(group)])
      }
    })
    .catch(function(err) {
      if (cleanup() && !res.destroyed) {
        apiutil.internalError(res, `Failed to take control of ${serial} device: `, err.stack)
      }
    })
}

function addUserDevice(req: ApiRequest<AddUserDeviceBody>, res: Response) {
  var serial = req.hasOwnProperty('body') ? req.body.serial : req.swagger.params.serial.value
  const requestedTimeout = (req.hasOwnProperty('body') ? req.body.timeout :
    req.swagger.params.timeout.value) ?? null
  const leaseId = req.body?.leaseId ?? null
  const screenLifecycle = req.body?.screenLifecycle
  const usage = req.body?.usage ?? req.swagger?.params.usage?.value ?? 'automation'
  if (usage !== 'automation' && usage !== 'manual') {
    apiutil.respond(res, 400, 'Usage must be "automation" or "manual"')
    return
  }
  const leaseOptions = leaseId !== null || Object.hasOwn(req.body || {}, 'screenLifecycle')
  if (usage === 'manual' && leaseOptions) {
    apiutil.respond(res, 400, 'Manual usage cannot be combined with leaseId or screenLifecycle')
    return
  }
  // Manual reservations carry no usage, like the UI's Use button, so the owner keeps control.
  const groupUsage = usage === 'automation' ? 'automation' : null
  if (Object.hasOwn(req.body || {}, 'screenLifecycle') &&
      (typeof screenLifecycle !== 'boolean' || leaseId === null)) {
    apiutil.respond(res, 400, 'Screen lifecycle requires a managed automation lease')
    return
  }
  if (leaseId !== null) {
    if (!authorizeAutomationLease(req, res)) {
      return
    }
    if (typeof leaseId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(leaseId) ||
        (requestedTimeout !== null && !isAutomationLeaseTimeout(requestedTimeout))) {
      apiutil.respond(res, 400, 'Invalid automation lease ID or timeout')
      return
    }
  }
  captureUserDevice(req, res, {
    serial, timeout: requestedTimeout || null, usage: groupUsage, leaseId
  , screenLifecycle: screenLifecycle === true
  })
}

function reserveAdbDevice(req: ApiRequest, res: Response) {
  return captureUserDevice(req, res, {
    serial: req.swagger.params.serial.value, timeout: null, usage: 'adb', leaseId: null
  })
}

function automationLeaseOperation(
  req: ApiRequest<AutomationLeaseBody>, res: Response, action: 'renew' | 'release'
) {
  if (action === 'renew' && !authorizeAutomationLease(req, res)) {
    return
  }
  const {leaseId, timeout} = req.body || {}
  if (typeof leaseId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(leaseId) ||
      (action === 'renew' && !isAutomationLeaseTimeout(timeout))) {
    apiutil.respond(res, 400, 'Invalid automation lease request')
    return
  }
  const serial = req.swagger.params.serial.value
  const releasing = action === 'release'
  const hasReceipt = () => dbapi.hasDeviceAutomationRelease(serial, req.user.email, leaseId)
  withVisibleDevice(req, res, serial, async device => {
    if (releasing && await hasReceipt()) {
      res.json({success: true, leaseId})
      return
    }
    if (device.owner && device.owner.email !== req.user.email) {
      apiutil.respond(res, 403, 'Device is not owned by you')
      return
    }
    if (!device.present || !device.ready || !device.owner || device.usage !== 'automation' ||
        device.automationLeaseId !== leaseId) {
      apiutil.respond(res, 409, 'Stale automation lease')
      return
    }
    const responseChannel = 'txn_' + uuid.v4()
    const pending = new AbortController()
    const cleanup = () => {
      if (pending.signal.aborted) {
        return
      }
      pending.abort()
      clearTimeout(timer)
      res.off('close', cleanup)
      stopListening()
      req.options.sub.unsubscribe(responseChannel)
    }
    const giveUp = (description: string) => {
      cleanup()
      apiutil.respond(res, 504, description)
    }
    let timer = setTimeout(giveUp, releasing ? automationReleaseTimeoutMs : 5000
    , 'Device is not responding')
    let absent = false
    const confirmRelease = (message: {success: boolean, data?: string | null}) => {
      const confirm = async() => {
        let retryMs = 50
        // A different STF processor may still be committing the matching LeaveGroup.
        while (!pending.signal.aborted) {
          const released = await hasReceipt()
          if (pending.signal.aborted) {
            return
          }
          if (released || !message.success) {
            cleanup()
            if (released) {
              res.json({success: true, leaseId})
            }
            else {
              apiutil.respond(res, 409, message.data || 'Stale automation lease')
            }
            return
          }
          await delay(retryMs, null, {signal: pending.signal})
          retryMs = Math.min(500, retryMs * 2)
        }
      }
      confirm().catch(error => {
        if (!pending.signal.aborted) {
          cleanup()
          apiutil.internalError(res, 'Failed to confirm automation release: ', error.stack)
        }
      })
    }
    const listener = wirerouter().on(wire.TransactionDoneMessage, (_channel, message) => {
      if (message.source !== serial) {
        return
      }
      if (releasing) {
        stopListening()
        confirmRelease(message)
        return
      }
      cleanup()
      if (!message.success) {
        apiutil.respond(res, 409, message.data || 'Stale automation lease')
        return
      }
      const body = message.body ? JSON.parse(message.body) : {}
      res.json({success: true, leaseId, ...body})
    }).handler()
    // As in the release of a device without a lease
    const wentAway = (_channel: unknown, message: {serial: string}) => {
      if (releasing && device.platform !== 'iOS' && message.serial === serial && !absent) {
        absent = true
        clearTimeout(timer)
        timer = setTimeout(giveUp, absentReleaseTimeoutMs
        , 'Device went away before it was released')
      }
    }
    // A device that goes away during its release leaves, but does not answer
    const leaveListener = wirerouter().on(wire.LeaveGroupMessage, (_channel, message) => {
      if (releasing && device.platform !== 'iOS' && message.serial === serial &&
          message.leaseId === leaseId) {
        stopListening()
        confirmRelease({success: true})
      }
    }).on(wire.DeviceAbsentMessage, wentAway)
      // A new worker: the one that was asked is gone
      .on(wire.DeviceReadyMessage, wentAway).handler()
    const stopListening = () => {
      req.options.channelRouter.removeListener(responseChannel, listener)
      req.options.channelRouter.removeListener(wireutil.global, leaveListener)
    }
    res.once('close', cleanup)
    req.options.sub.subscribe(responseChannel)
    req.options.channelRouter.on(responseChannel, listener)
    req.options.channelRouter.on(wireutil.global, leaveListener)
    req.options.push.send([device.channel, wireutil.transaction(responseChannel,
      new wire.AutomationLeaseMessage(serial, new wire.OwnerMessage(
        req.user.email, req.user.name, req.user.group
      ), leaseId, action, timeout)
    )])
  })
}

function renewAutomationLease(req: ApiRequest<AutomationLeaseBody>, res: Response) {
  return automationLeaseOperation(req, res, 'renew')
}

function releaseAutomationLease(req: ApiRequest<AutomationLeaseBody>, res: Response) {
  return automationLeaseOperation(req, res, 'release')
}

function deleteUserDeviceBySerial(req: ApiRequest, res: Response) {
  var serial = req.swagger.params.serial.value
  const reservationId = req.swagger.params.reservationId?.value
  const deviceChannel = req.swagger.params.deviceChannel?.value
  if (Boolean(reservationId) !== Boolean(deviceChannel)) {
    apiutil.respond(res, 400, 'Both reservationId and deviceChannel are required')
    return
  }

  const notOwned = (device: DeviceDocument) => device.owner ?
    'You cannot release this device. Not owned by you' :
    'You cannot release this device. It is not in use'
  withoutOwnClaim(req, res, serial, reservationId, device =>
    handleOwnedDevice(req, res, device, notOwned, release))

  function release(device: DeviceDocument) {
    if (reservationId && (device.owner?.reservationId !== reservationId ||
        device.channel !== deviceChannel)) {
      apiutil.respond(res, 409, 'Device reservation changed')
      return
    }
    var messageListener: MessageListener

    let absent = false
    let answered = false
    function stopWaiting() {
      answered = true
      clearTimeout(responseTimer)
      req.options.channelRouter.removeListener(wireutil.global, messageListener)
    }
    function giveUp(description: string) {
      stopWaiting()
      return res.status(504).json({
          success: false
        , description
      })
    }

    function succeed() {
      stopWaiting()
      res.json({
        success: true
      , description: 'Device successfully removed'
      })
    }
    function wentAway() {
      if (!absent && !answered) {
        absent = true
        clearTimeout(responseTimer)
        responseTimer = setTimeout(
          giveUp, absentReleaseTimeoutMs, 'Device went away before it was released'
        )
      }
    }

    // Stop waiting if the provider has not acknowledged release.
    var responseTimer = setTimeout(giveUp, releaseTimeout(device), 'Device is not responding')

    messageListener = wirerouter()
      .on(wire.LeaveGroupMessage, function(channel, message) {
        if (message.serial === serial &&
            (!reservationId || message.owner.reservationId === reservationId) &&
            (message.owner.email === req.user.email || req.user.privilege === 'admin')) {
          succeed()
        }
      })
      .on(wire.DeviceAbsentMessage, function(channel, message) {
        // The request can be lost with the device. If it was not, the release is on its way.
        if (message.serial === serial && device.platform !== 'iOS') {
          wentAway()
        }
      })
      .on(wire.DeviceReadyMessage, function(channel, message) {
        if (message.serial !== serial || device.platform === 'iOS') {
          return
        }
        // The worker that was asked is gone without a goodbye. That ended the reservation, unless
        // its owner gets the device back.
        dbapi.loadDeviceBySerial(serial)
          .then(function(current) {
            const holder = current && (current.owner || current.restoreOwner)
            if (current && holder?.email !== device.owner!.email) {
              if (!answered) {
                succeed()
              }
            }
            else {
              wentAway()
            }
          })
          .catch(function(err) {
            log.error('Failed to load device "%s": ', serial, err.stack)
            wentAway()
          })
      })
      .handler()

    req.options.channelRouter.on(wireutil.global, messageListener)

    ungroupDevice(req.options.push, serial, device.channel, reservationId ||
      (device.platform === 'iOS' ? null : ownReservation(req, device)))
  }
}

function rebootUserDeviceBySerial(req: ApiRequest, res: Response) {
  var serial = req.swagger.params.serial.value
  var keepOwnership = req.swagger.params.keepOwnership.value

  withOwnedDevice(req, res, serial, 'Device is not owned by you or is not available'
  , function(device) {
    // Claimed before the reboot is asked for, since the device can be gone before the next
    // write would land. Reboot itself is dispatched and not waited on: it takes the adb
    // connection with it, so the worker that would acknowledge dies first.
    // A device in maintenance is not given back after a reboot, so it is not claimed either
    const keeping = Boolean(keepOwnership) && !device.maintenance
    Promise.resolve(keeping ?
        dbapi.reserveDeviceOwner(serial) :
        null
      )
      .then(function() {
        req.options.push.send([
          device.channel
        , wireutil.envelope(new wire.RebootMessage(ownReservation(req, device)))
        ])

        let message = 'Device reboot requested'
        if (keeping) {
          message += ', and it is being kept for you'
        }
        else if (keepOwnership) {
          message += ', but it is under maintenance, so it will not be kept for you'
        }
        apiutil.respond(res, 200, message)
      })
      .catch(function(err) {
        apiutil.internalError(res, 'Failed to keep device "%s" for its owner: ', serial
        , err.stack)
      })
  })
}

function remoteConnectUserDeviceBySerial(req: ApiRequest, res: Response) {
  var serial = req.swagger.params.serial.value

  withOwnedDevice(req, res, serial, 'Device is not owned by you or is not available'
  , function(device) {
    var responseChannel = 'txn_' + uuid.v4()
    req.options.sub.subscribe(responseChannel)

    var messageListener: MessageListener
    var timedOut = false

	// Timer will be called if no JoinGroupMessage is received till 5 seconds
    var timer = setTimeout(function() {
      timedOut = true
      req.options.channelRouter.removeListener(responseChannel, messageListener)
      req.options.sub.unsubscribe(responseChannel)
      return res.status(504).json({
          success: false
        , description: 'Device is not responding'
      })
    }, 5000)

    messageListener = wirerouter()
      .on(wire.ConnectStartedMessage, function(channel, message) {
        if (message.serial === serial) {
          clearTimeout(timer)
          req.options.sub.unsubscribe(responseChannel)
          req.options.channelRouter.removeListener(responseChannel, messageListener)
          res.json({
            success: true
          , description: 'Remote connection is enabled'
          , remoteConnectUrl: message.url
          })
        }
      })
      .handler()

    req.options.channelRouter.on(responseChannel, messageListener)

    dbapi.loadUserAdbPublicKeys(req.user.email)
      .catch(function(err) {
        log.error('Failed to load ADB public keys of "%s"', req.user.email, err.stack)
        return []
      })
      .then(function(adbPublicKeys) {
        if (timedOut) {
          return
        }
        req.options.push.send([
          device.channel
        , wireutil.transaction(
            responseChannel
          , new wire.ConnectStartMessage(
              req.user.email, adbPublicKeys, ownReservation(req, device)
            )
          )
        ])
      })
      .catch(function(err) {
        clearTimeout(timer)
        req.options.sub.unsubscribe(responseChannel)
        req.options.channelRouter.removeListener(responseChannel, messageListener)
        apiutil.internalError(res, 'Failed to connect to device "%s": ', serial, err.stack)
      })
  })
}

function remoteDisconnectUserDeviceBySerial(req: ApiRequest, res: Response) {
  var serial = req.swagger.params.serial.value

  withOwnedDevice(req, res, serial, 'Device is not owned by you or is not available'
  , function(device) {
    var responseChannel = 'txn_' + uuid.v4()
    req.options.sub.subscribe(responseChannel)

    var messageListener: MessageListener

    // Timer will be called if no JoinGroupMessage is received till 5 seconds
    var timer = setTimeout(function() {
      req.options.channelRouter.removeListener(responseChannel, messageListener)
      req.options.sub.unsubscribe(responseChannel)
      return res.status(504).json({
        success: false
      , description: 'Device is not responding'
      })
    }, 5000)

    messageListener = wirerouter()
      .on(wire.ConnectStoppedMessage, function(channel, message) {
        if (message.serial === serial) {
          clearTimeout(timer)
          req.options.sub.unsubscribe(responseChannel)
          req.options.channelRouter.removeListener(responseChannel, messageListener)
          res.json({
            success: true
          , description: 'Device remote disconnected successfully'
          })
        }
      })
      .handler()

    req.options.channelRouter.on(responseChannel, messageListener)

    req.options.push.send([
      device.channel
    , wireutil.transaction(
        responseChannel
      , new wire.ConnectStopMessage(ownReservation(req, device))
      )
    ])
  })
}

function getUserAccessTokens(req: ApiRequest, res: Response) {
  dbapi.loadAccessTokens(req.user.email)
    .then(function(cursor) {
      return cursor.toArray()
        .then(function(list: AccessTokenDocument[]) {
          var titles: string[] = []
          list.forEach(function(token) {
            titles.push(token.title)
          })
          res.json({
            success: true
          , titles: titles
          })
        })
    })
    .catch(function(err) {
      log.error('Failed to load tokens: ', err.stack)
      res.status(500).json({
        success: false
      })
    })
}

class InvalidAdbKeyError extends Error {}

// An added key goes to every device, like the websocket does, so a connection waiting on a device
// nobody owns gets let in too. A removed key only matters to the devices the user controls.
function adbKeysUpdated(req: ApiRequest, removedFingerprint?: string) {
  req.options.push.send([
    removedFingerprint ? req.user.group : wireutil.global
  , wireutil.envelope(new wire.AdbKeysUpdatedMessage(removedFingerprint))
  ])
}

function addAdbPublicKey(req: ApiRequest, res: Response) {
  var data = req.swagger.params.adb.value
  Promise.resolve().then(function() {
    return adb.util.parsePublicKey(data.publickey)
  })
    .catch(function(err) {
      throw new InvalidAdbKeyError(err.message)
    })
    .then(function(key) {
      return dbapi.lookupUsersByAdbKey(key.fingerprint)
        .then(function(cursor) {
          return cursor.toArray()
        })
        .then(function(users: Pick<UserDocument, 'email' | 'adbKeys'>[]) {
          var own = users.find(function(user) {
            return user.email === req.user.email
          })
          if (own) {
            var stored = (own.adbKeys || []).find(function(adbKey) {
              return adbKey.fingerprint === key.fingerprint
            })
            // Same shape as a new key, so a caller always gets the fingerprint to delete it by
            apiutil.respond(res, 200, 'Unchanged (adb public key)', {
              adbPublicKey: {
                title: stored && stored.title || data.title || key.comment
              , fingerprint: key.fingerprint
              }
            })
            return null
          }
          if (users.length) {
            // Whose key it is stays private
            apiutil.respond(res, 409, 'Conflict (adb public key belongs to another user)')
            return null
          }
          return dbapi.insertUserAdbKey(req.user.email, {
            title: data.title || key.comment
          , fingerprint: key.fingerprint
          , publicKey: data.publickey.trim()
          })
            .then(function() {
              adbKeysUpdated(req)
              apiutil.respond(res, 200, 'Added (adb public key)', {
                adbPublicKey: {
                  title: data.title || key.comment
                , fingerprint: key.fingerprint
                }
              })
            })
        })
    })
    // Kept apart from the next catch, which also covers a failure to answer here
    .catch(function(err) {
      if (!(err instanceof InvalidAdbKeyError)) {
        throw err
      }
      apiutil.respond(res, 400, 'Bad Request (invalid adb public key: ' + err.message + ')')
    })
    .catch(function(err) {
      apiutil.internalError(res, 'Failed to insert new adb key fingerprint: ', err.stack)
    })
}

function getAdbPublicKeys(req: ApiRequest, res: Response) {
  dbapi.loadUserAdbKeys(req.user.email)
    .then(function(keys) {
      apiutil.respond(res, 200, 'Adb Public Keys Information', {adbPublicKeys: keys})
    })
    .catch(function(err) {
      apiutil.internalError(res, 'Failed to load adb public keys: ', err.stack)
    })
}

function deleteAdbPublicKey(req: ApiRequest, res: Response) {
  var fingerprint = req.swagger.params.fingerprint.value

  // The update only touches the user's own document, so a key that belongs to somebody else
  // looks exactly like an unknown one
  dbapi.deleteUserAdbKey(req.user.email, fingerprint)
    .then(function(stats) {
      if (!stats.replaced) {
        apiutil.respond(res, 404, 'Not Found (adb public key)')
        return
      }
      adbKeysUpdated(req, fingerprint)
      apiutil.respond(res, 200, 'Deleted (adb public key)')
    })
    .catch(function(err) {
      apiutil.internalError(res, 'Failed to delete adb public key "%s": ', fingerprint, err.stack)
    })
}

function getAccessToken(req: ApiRequest, res: Response) {
  const id = req.swagger.params.id.value

  dbapi.loadAccessToken(id).then(function(token) {
    if (!token || token.email !== req.user.email) {
      apiutil.respond(res, 404, 'Not Found (access token)')
    }
    else {
      apiutil.respond(res, 200, 'Access Token Information', {
        token: apiutil.publishAccessToken(token)
      })
    }
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to get an access token: ', err.stack)
  })
}

function getAccessTokens(req: ApiRequest, res: Response) {
  dbapi.loadAccessTokens(req.user.email).then(function(cursor) {
    return cursor.toArray().then(function(tokens: AccessTokenDocument[]) {
      const tokenList: Partial<AccessTokenDocument>[] = []

      tokens.forEach(function(token) {
        tokenList.push(apiutil.publishAccessToken(token))
      })
      apiutil.respond(res, 200, 'Access Tokens Information', {tokens: tokenList})
    })
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to get access tokens: ', err.stack)
  })
}

function createAccessToken(req: ApiRequest, res: Response) {
  const title = req.swagger.params.title.value
  const jwt = jwtutil.encode({
    payload: {
      email: req.user.email
    , name: req.user.name
    }
  , secret: req.options.secret
  })
  const id = util.format('%s-%s', uuid.v4(), uuid.v4()).replace(/-/g, '')

  dbapi.saveUserAccessToken(req.user.email, {
    title: title
  , id: id
  , jwt: jwt
  })
  .then(function(stats) {
    req.options.pushdev.send([
      req.user.group
    , wireutil.envelope(new wire.UpdateAccessTokenMessage())
    ])
    apiutil.respond(res, 201, 'Created (access token)',
      {token: apiutil.publishAccessToken(stats.changes[0]!.new_val)})
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to create access token "%s": ', title, err.stack)
  })
}

function deleteAccessTokens(req: ApiRequest, res: Response) {
  dbapi.removeUserAccessTokens(req.user.email).then(function(stats) {
    if (!stats.deleted) {
     apiutil.respond(res, 200, 'Unchanged (access tokens)')
    }
    else {
      req.options.pushdev.send([
        req.user.group
      , wireutil.envelope(new wire.UpdateAccessTokenMessage())
      ])
      apiutil.respond(res, 200, 'Deleted (access tokens)')
    }
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to delete access tokens: ', err.stack)
  })
}

function deleteAccessToken(req: ApiRequest, res: Response) {
  const id = req.swagger.params.id.value

  dbapi.loadAccessToken(id).then(function(token) {
    if (!token || token.email !== req.user.email) {
      return apiutil.respond(res, 404, 'Not Found (access token)')
    }
    return dbapi.removeAccessToken(id).then(function(stats) {
      if (!stats.deleted) {
        return apiutil.respond(res, 404, 'Not Found (access token)')
      }
      req.options.pushdev.send([
        req.user.group
      , wireutil.envelope(new wire.UpdateAccessTokenMessage())
      ])
      return apiutil.respond(res, 200, 'Deleted (access token)')
    })
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to delete an access token: ', err.stack)
  })
}

export {
  withOwnedDevice
, getUser
, getUserDevices
, addUserDevice
, reserveAdbDevice
, getUserDeviceBySerial
, deleteUserDeviceBySerial
, renewAutomationLease
, releaseAutomationLease
, rebootUserDeviceBySerial
, remoteConnectUserDeviceBySerial
, remoteDisconnectUserDeviceBySerial
, getUserAccessTokens
, addAdbPublicKey
, getAdbPublicKeys
, deleteAdbPublicKey
, addUserDevice as addUserDeviceV2
, getAccessTokens
, getAccessToken
, createAccessToken
, deleteAccessToken
, deleteAccessTokens
, getUserUsage
, getUserUsageTotals
}
