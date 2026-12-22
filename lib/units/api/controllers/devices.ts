/**
* Copyright © 2019 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import _ from 'lodash'
import Promise from 'bluebird'

import dbapi from '../../../db/api.js'
import logger from '../../../util/logger.js'
var log = logger.createLogger('api:controllers:devices')

import apiutil from '../../../util/apiutil.js'
import lockutil from '../../../util/lockutil.js'
import util from 'util'
import * as uuid from 'uuid'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import wirerouter from '../../../wire/router.js'
import type {DeviceDocument, DeviceMaintenance, GroupDocument} from '../../../types/stf.js'
import type {Response} from 'express'
import type {
  ApiLock
, ApiRequest
, MessageListener
, Responded
, SerialsBody
} from '../../../types/units-api.js'

type OriginGroupResult = {device?: unknown, devices?: unknown[]}

/* ------------------------------------ PRIVATE FUNCTIONS ------------------------------- */

function filterGenericDevices(req: ApiRequest, res: Response, devices: DeviceDocument[]) {
  apiutil.respond(res, 200, 'Devices Information', {
    devices: devices.map(function(device) {
      return apiutil.filterDevice(req, device)
    })
  })
}

function getGenericDevices(
  req: ApiRequest
, res: Response
, loadDevices: typeof dbapi.loadDevices
) {
  loadDevices(req.user.groups.subscribed).then(function(devices) {
    filterGenericDevices(req, res, devices)
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to load device list: ', err.stack)
  })
}

function getDeviceFilteredGroups(
  serial: string
, fields: string | undefined
, bookingOnly: boolean
) {
  return dbapi.getDeviceGroups(serial).then(function(groups: GroupDocument[]) {
    return Promise.map(groups, function(group) {
      return !bookingOnly || !apiutil.isOriginGroup(group.class) ?
        group :
        'filtered'
    })
    .then(function(groups) {
      return (_.without(groups, 'filtered') as GroupDocument[]).map(function(group) {
        if (fields) {
          return _.pick(apiutil.publishGroup(group), fields.split(','))
        }
        return apiutil.publishGroup(group)
      })
    })
  })
}

function extractStandardizableDevices(devices: DeviceDocument[]) {
  return dbapi.getTransientGroups().then(function(groups: GroupDocument[]) {
    return Promise.map(devices, function(device: DeviceDocument) {
      return Promise.map(groups, function(group) {
        if (group.devices.indexOf(device.serial) > -1) {
          return Promise.reject('booked')
        }
        return true
      })
      .then(function() {
        return device
      })
      .catch(function(err) {
         if (err !== 'booked') {
          throw err
        }
        return err
      })
    })
    .then(function(devices) {
      return _.without(devices, 'booked')
    })
  })
}

function getStandardizableDevices(req: ApiRequest, res: Response) {
  dbapi.loadDevicesByOrigin(req.user.groups.subscribed).then(function(devices) {
    return extractStandardizableDevices(devices).then(function(devices) {
      filterGenericDevices(req, res, devices)
    })
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to load device list: ', err.stack)
  })
}

function removeDevice(serial: string, req: ApiRequest, res: Response) {
  const presentState = req.swagger.params.present.value
  const bookingState = req.swagger.params.booked.value
  const notesState = req.swagger.params.annotated.value
  const controllingState = req.swagger.params.controlled.value
  const anyPresentState = typeof presentState === 'undefined'
  const anyBookingState = typeof bookingState === 'undefined'
  const anyNotesState = typeof notesState === 'undefined'
  const anyControllingState = typeof controllingState === 'undefined'
  const lock: ApiLock = {}

  function deleteGroupDevice(email: string, id: string) {
    const lock: ApiLock = {}

    return dbapi.lockGroupByOwner(email, id).then(function(stats) {
      if (!stats.replaced) {
        return apiutil.lightComputeStats(res, stats)
      }
      const group: GroupDocument = lock.group = stats.changes[0]!.new_val

      if (group.devices.indexOf(serial) > -1) {
        return apiutil.isOriginGroup(group.class) ?
          dbapi.removeOriginGroupDevice(group, serial) :
          dbapi.removeGroupDevices(group, [serial])
      }
      return group
    })
    .finally(function() {
      lockutil.unlockGroup(lock)
    })
  }

  function deleteDeviceInDatabase() {
    function wrappedDeleteDeviceInDatabase() {
      const result = {
        status: false
      , data: 'not deleted'
      }

      return dbapi.loadDeviceBySerial(serial).then(function(device) {
        if (device && device.group.id === device.group.origin) {
          return deleteGroupDevice(device.group.owner.email, device.group.id)
            .then<void | false>(function(group) {
              if (group !== 'not found') {
                return dbapi.deleteDevice(serial).then(function() {
                  result.status = true
                  result.data = 'deleted'
                })
              }
              return false
            })
        }
        return false
      })
      .then(function() {
        return result
      })
    }
    return apiutil.setIntervalWrapper(
      wrappedDeleteDeviceInDatabase
    , 10
    , Math.random() * 500 + 50)
  }

  return dbapi.lockDeviceByOrigin(req.user.groups.subscribed, serial).then(function(stats) {
    if (!stats.replaced) {
      return apiutil.lightComputeStats(res, stats)
    }
    const device: DeviceDocument = lock.device = stats.changes[0]!.new_val

    if (!anyPresentState && device.present !== presentState ||
      !anyControllingState && (device.owner === null) === controllingState ||
      !anyNotesState &&
        (typeof device.notes !== 'undefined' && device.notes !== '') !== notesState ||
      !anyBookingState && (device.group.id !== device.group.origin && !bookingState ||
                           device.group.class === apiutil.STANDARD && bookingState)) {
      return 'unchanged'
    }
    if (device.group.class === apiutil.STANDARD) {
      return deleteDeviceInDatabase()
    }
    return dbapi.getDeviceTransientGroups(serial).then(function(groups: GroupDocument[]) {
      if (groups.length && !anyBookingState && !bookingState) {
        return 'unchanged'
      }
      return Promise.each(groups, function(group) {
        return deleteGroupDevice(group.owner.email, group.id)
      })
      .then(function() {
        if (!groups.length && !anyBookingState && bookingState) {
          return 'unchanged'
        }
        return deleteDeviceInDatabase()
      })
    })
  })
  .finally(function() {
    lockutil.unlockDevice(lock)
  })
}

/* ------------------------------------ PUBLIC FUNCTIONS ------------------------------- */

function getDevices(req: ApiRequest, res: Response) {
  const target = req.swagger.params.target.value

  switch(target) {
    case apiutil.BOOKABLE:
      getGenericDevices(req, res, dbapi.loadBookableDevices)
      break
    case apiutil.ORIGIN:
      getGenericDevices(req, res, dbapi.loadDevicesByOrigin)
      break
    case apiutil.STANDARD:
      getGenericDevices(req, res, dbapi.loadStandardDevices)
      break
    case apiutil.STANDARDIZABLE:
      getStandardizableDevices(req, res)
      break
    default:
      getGenericDevices(req, res, dbapi.loadDevices)
  }
}

function getDeviceBySerial(req: ApiRequest, res: Response) {
  var serial = req.swagger.params.serial.value
  var fields = req.swagger.params.fields.value

  dbapi.loadDevice(req.user.groups.subscribed, serial)
    .then(function(cursor) {
      cursor.next(function(err: Error, device: DeviceDocument) {
        if (err) {
          return res.status(404).json({
            success: false
          , description: 'Device not found'
          })
        }
        let responseDevice: Partial<DeviceDocument> = apiutil.publishDevice(device, req.user)

        if (fields) {
          responseDevice = _.pick(device, fields.split(','))
        }
        return res.json({
          success: true
        , device: responseDevice
        })
      })
    })
    .catch(function(err) {
      log.error('Failed to load device "%s": ', serial, err.stack)
      res.status(500).json({
        success: false
      })
    })
}

function getDeviceGroups(req: ApiRequest, res: Response) {
  const serial = req.swagger.params.serial.value
  const fields = req.swagger.params.fields.value

  dbapi.loadDevice(req.user.groups.subscribed, serial).then(function(cursor) {
    return cursor.toArray()
  })
  .then(function(devices) {
    if (!devices.length) {
      return apiutil.respond(res, 404, 'Not Found (device)')
    }
    return getDeviceFilteredGroups(serial, fields, false)
      .then(function(groups) {
        return apiutil.respond(res, 200, 'Groups Information', {groups: groups})
      })
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to get device groups: ', err.stack)
  })
}

function getDeviceBookings(req: ApiRequest, res: Response) {
  const serial = req.swagger.params.serial.value
  const fields = req.swagger.params.fields.value

  dbapi.loadDevice(req.user.groups.subscribed, serial).then(function(cursor) {
    return cursor.toArray()
  })
  .then(function(devices) {
    if (!devices.length) {
      return apiutil.respond(res, 404, 'Not Found (device)')
    }
    return getDeviceFilteredGroups(serial, fields, true)
      .then(function(bookings) {
        return apiutil.respond(res, 200, 'Bookings Information', {bookings: bookings})
      })
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to get device bookings: ', err.stack)
  })
}

function addOriginGroupDevices(req: ApiRequest<SerialsBody>, res: Response) {
  const serials = apiutil.getBodyParameter(req.body, 'serials')
  const fields = apiutil.getQueryParameter(req.swagger.params.fields)
  const target = apiutil.getQueryParameter(req.swagger.params.redirected) ? 'device' : 'devices'
  const lock: ApiLock = {}

  function askUpdateDeviceOriginGroup(group: GroupDocument, serial: string) {
    return new Promise(function(resolve, reject) {
      const signature = util.format('%s', uuid.v4()).replace(/-/g, '')
      let messageListener: MessageListener
      const responseTimer = setTimeout(function() {
        req.options.channelRouter.removeListener(wireutil.global, messageListener)
        apiutil.respond(res, 504, 'Gateway Time-out')
        reject('timeout')
      }, 5000)

      messageListener = wirerouter()
        .on(wire.DeviceOriginGroupMessage, function(channel, message) {
          if (message.signature === signature) {
            clearTimeout(responseTimer)
            req.options.channelRouter.removeListener(wireutil.global, messageListener)
            dbapi.loadDeviceBySerial(serial).then(function(device) {
              if (fields) {
                resolve(_.pick(apiutil.publishDevice(device!, req.user), fields.split(',')))
              }
              else {
                resolve(apiutil.publishDevice(device!, req.user))
              }
            })
            .catch(reject)
          }
        })
        .handler()

      req.options.channelRouter.on(wireutil.global, messageListener)
      dbapi.askUpdateDeviceOriginGroup(serial, group, signature).catch(function(err) {
        clearTimeout(responseTimer)
        req.options.channelRouter.removeListener(wireutil.global, messageListener)
        reject(err)
      })
    })
  }

  function updateDeviceOriginGroup(group: GroupDocument, serial: string) {
    const lock: ApiLock = {}

    return dbapi.lockDeviceByOrigin(req.user.groups.subscribed, serial).then(function(stats) {
      if (!stats.replaced) {
        return apiutil.lightComputeStats(res, stats)
      }
      lock.device = stats.changes[0]!.new_val

      return dbapi.isUpdateDeviceOriginGroupAllowed(serial, group)
        .then(function(updatingAllowed) {
          if (!updatingAllowed) {
            apiutil.respond(res, 403, 'Forbidden (device is currently booked)')
            return Promise.reject('booked')
          }
          return askUpdateDeviceOriginGroup(group, serial)
        })
    })
    .finally(function() {
      lockutil.unlockDevice(lock)
    })
  }

  function updateDevicesOriginGroup(group: GroupDocument, serials: string[]) {
    let results: unknown[] = []

    return Promise.each(serials, function(serial) {
      return updateDeviceOriginGroup(group, serial).then(function(result) {
        results.push(result)
      })
    })
    .then(function() {
      const result: OriginGroupResult = target === 'device' ? {device: {}} : {devices: []}

      results = _.without(results, 'unchanged')
      if (!results.length) {
        return apiutil.respond(res, 200, `Unchanged (${target})`, result)
      }
      results = _.without(results, 'not found')
      if (!results.length) {
        return apiutil.respond(res, 404, `Not Found (${target})`)
      }
      if (target === 'device') {
        result.device = results[0]
      }
      else {
        result.devices = results
      }
      return apiutil.respond(res, 200, `Updated (${target})`, result)
    })
    .catch(function(err) {
      if (err !== 'booked' && err !== 'timeout' && err !== 'busy') {
        throw err
      }
    })
  }

  return lockutil.lockGroup(req, res, lock).then(function(lockingSuccessed) {
    if (lockingSuccessed) {
      const group = lock.group!

      if (!apiutil.isOriginGroup(group.class)) {
        return apiutil.respond(res, 400, 'Bad Request (this group cannot act as an origin one)')
      }
      if (typeof serials !== 'undefined') {
        return updateDevicesOriginGroup(
          group
        , _.without(serials.split(','), '').filter(function(serial) {
            return group.devices.indexOf(serial) < 0
          })
        )
      }
      return dbapi.loadDevicesByOrigin(req.user.groups.subscribed).then(function(devices) {
        if (group.class === apiutil.BOOKABLE) {
          return devices
        }
        return extractStandardizableDevices(devices)
      })
      .then(function(devices) {
        const serials: string[] = []

        devices.forEach(function(device) {
          if (group.devices.indexOf(device.serial) < 0) {
            serials.push(device.serial)
          }
        })
        return updateDevicesOriginGroup(group, serials)
      })
    }
    return false
  })
  .catch(function(err) {
    apiutil.internalError(res, `Failed to update ${target} origin group: `, err.stack)
  })
  .finally(function() {
    lockutil.unlockGroup(lock)
  })
}

function addOriginGroupDevice(req: ApiRequest<SerialsBody>, res: Response) {
  apiutil.redirectApiWrapper('serial', addOriginGroupDevices, req, res)
}

function removeOriginGroupDevices(req: ApiRequest<SerialsBody>, res: Response) {
  const lock: ApiLock = {}

  return lockutil.lockGroup(req, res, lock).then(function(lockingSuccessed) {
    if (lockingSuccessed) {
      const group = lock.group!

      if (!apiutil.checkBodyParameter(req.body, 'serials')) {
        req.body = {serials: group.devices.join()}
      }
      return dbapi.getRootGroup().then(function(group) {
        req.swagger.params.id = {value: group.id}
        return addOriginGroupDevices(req, res)
      })
    }
    return false
  })
  .catch(function(err) {
    apiutil.internalError(res, 'Failed to remove devices from origin group: ', err.stack)
  })
  .finally(function() {
    lockutil.unlockGroup(lock)
  })
}

function removeOriginGroupDevice(req: ApiRequest<SerialsBody>, res: Response) {
  apiutil.redirectApiWrapper('serial', removeOriginGroupDevices, req, res)
}

function putDeviceInfoBySerial(req: ApiRequest, res: Response) {
  const serial = req.swagger.params.serial.value
  const payload = req.swagger.params.device.value
  const body = _.has(payload, 'note') ? payload : payload.device
  dbapi.loadDeviceBySerial(serial)
    .then<Responded>((data) => {
      if (!data) {
        return apiutil.respond(res, 404, `Not Found (${serial})`)
      }
      var updates: Promise<unknown>[] = []
      // Update fields based on given body
      if (_.has(body, 'note')) {
        updates.push(dbapi.setDeviceNote(serial, body!.note!))
      }
      if (updates.length === 0) {
        return apiutil.respond(res, 400, 'No content to update')
      }
      return Promise.all(updates)
        .then(function() {
            apiutil.respond(res, 200)
        })
    })
    .catch(function(err) {
      apiutil.internalError(res, 'Failed to update device: ', err.stack)
    })
}

function deleteDevices(req: ApiRequest<SerialsBody>, res: Response) {
  const serials = apiutil.getBodyParameter(req.body, 'serials')
  const target = apiutil.getQueryParameter(req.swagger.params.redirected) ? 'device' : 'devices'

  function removeDevices(serials: string[]) {
    let results: unknown[] = []

    return Promise.each(serials, function(serial) {
      return removeDevice(serial, req, res).then(function(result) {
        if (result === 'not deleted') {
          apiutil.respond(res, 503, 'Server too busy [code: 2], please try again later')
          return Promise.reject('busy')
        }
        return results.push(result)
      })
    })
    .then(function() {
      results = _.without(results, 'unchanged')
      if (!results.length) {
        return apiutil.respond(res, 200, `Unchanged (${target})`)
      }
      if (!_.without(results, 'not found').length) {
        return apiutil.respond(res, 404, `Not Found (${target})`)
      }
      return apiutil.respond(res, 200, `Deleted (${target})`)
    })
    .catch(function(err) {
      if (err !== 'busy') {
        throw err
      }
    })
  }

  (function() {
    if (typeof serials === 'undefined') {
      return dbapi.loadDevicesByOrigin(req.user.groups.subscribed).then(function(devices) {
        return removeDevices(devices.map(function(device) {
          return device.serial
        }))
      })
    }
    else {
      return removeDevices(_.without(serials.split(','), ''))
    }
  })()
  .catch(function(err) {
    apiutil.internalError(res, `Failed to delete ${target}: `, err.stack)
  })
}

function putDeviceBySerial(req: ApiRequest, res: Response) {
  apiutil.redirectApiWrapper('serial', putDeviceInfoBySerial, req, res)
}

// Longer reasons belong in the device notes
const MAX_MAINTENANCE_REASON = 500

// Writes the flag, then tells every websocket unit, which pass it on to the device's viewers
function writeDeviceMaintenance(
  req: ApiRequest
, res: Response
, maintenance: DeviceMaintenance | null
) {
  const serial = req.swagger.params.serial.value
  return dbapi.setDeviceMaintenance(serial, maintenance)
    .then(function(stats) {
      const device = stats.changes && stats.changes[0] && stats.changes[0].new_val
      if (!device) {
        return apiutil.respond(res, 404, `Not Found (${serial})`)
      }
      req.options.pushdev.send([
        wireutil.global
      , wireutil.envelope(new wire.DeviceMaintenanceMessage(
          serial
        , device.group.id
        , maintenance ? maintenance.email : null
        , maintenance ? maintenance.name : null
        , maintenance ? maintenance.reason : null
        , maintenance ? maintenance.since : null
        ))
      ])
      const description = maintenance ? 'Flagged (maintenance)' : 'Cleared (maintenance)'
      return apiutil.respond(res, 200, description, {maintenance})
    })
    .catch(function(err) {
      apiutil.internalError(res, 'Failed to update device maintenance: ', err.stack)
    })
}

// Whoever holds the device keeps it; nobody but an administrator can take it after them
function putDeviceMaintenance(req: ApiRequest, res: Response) {
  const body = req.swagger.params.maintenance?.value || {}
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!reason || reason.length > MAX_MAINTENANCE_REASON) {
    return apiutil.respond(res, 400,
      `Bad Request (reason must be 1 to ${MAX_MAINTENANCE_REASON} characters)`)
  }
  return writeDeviceMaintenance(req, res, {
    email: req.user.email
  , name: req.user.name
  , reason
  , since: Date.now()
  })
}

function deleteDeviceMaintenance(req: ApiRequest, res: Response) {
  return writeDeviceMaintenance(req, res, null)
}

function deleteDevice(req: ApiRequest<SerialsBody>, res: Response) {
  apiutil.redirectApiWrapper('serial', deleteDevices, req, res)
}

export {
  getDevices
, putDeviceBySerial
, putDeviceMaintenance
, deleteDeviceMaintenance
, getDeviceBySerial
, getDeviceGroups
, getDeviceBookings
, addOriginGroupDevice
, addOriginGroupDevices
, removeOriginGroupDevice
, removeOriginGroupDevices
, deleteDevice
, deleteDevices
}
