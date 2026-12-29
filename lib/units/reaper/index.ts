import logger from '../../util/logger.js'
import wire from '../../wire/index.js'
import wireutil from '../../wire/util.js'
import wirerouter from '../../wire/router.js'
import dbapi from '../../db/api.js'
import lifecycle from '../../util/lifecycle.js'
import srv from '../../util/srv.js'
import TtlSet from '../../util/ttlset.js'
import zmqutil from '../../util/zmqutil.js'
import type {DeviceDocument} from '../../types/stf.js'

const USAGE_SWEEP_INTERVAL = 5 * 60 * 1000

interface ReaperOptions {
  name?: string
  heartbeatTimeout: number
  usageRetentionDays?: number
  endpoints: {
    sub: string[]
    push: string[]
  }
}

export default function(options: ReaperOptions) {
  var log = logger.createLogger('reaper')
  var ttlset = new TtlSet(options.heartbeatTimeout)
  var usageTimer: NodeJS.Timeout | null = null

  if (options.name) {
    logger.setGlobalIdentifier(options.name)
  }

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

  ttlset.on('insert', function(serial) {
    log.info('Device "%s" is present', serial)
    push.send([
      wireutil.global
    , wireutil.envelope(new wire.DevicePresentMessage(
        serial
      ))
    ])
  })

  ttlset.on('drop', function(serial) {
    log.info('Reaping device "%s" due to heartbeat timeout', serial)
    push.send([
      wireutil.global
    , wireutil.envelope(new wire.DeviceAbsentMessage(
        serial
      ))
    ])
  })

  function loadInitialState() {
    return dbapi.loadPresentDevices()
      .then(function(cursor) {
        return cursor.toArray<DeviceDocument>()
          .then(function(list) {
            var now = Date.now()
            list.forEach(function(device) {
              ttlset.bump(device.serial, now, TtlSet.SILENT)
            })
          })
      })
  }

  function listenToChanges() {
    sub.on('message', wirerouter()
      .on(wire.DeviceIntroductionMessage, function(channel, message) {
        ttlset.drop(message.serial, TtlSet.SILENT)
        ttlset.bump(message.serial, Date.now())
      })
      .on(wire.DeviceHeartbeatMessage, function(channel, message) {
        ttlset.bump(message.serial, Date.now())
      })
      // The first heartbeat of a new worker can come long after it is ready, and the time since the
      // last one of the worker before it still counts. Only for a device that is present, as this
      // message can arrive after the one about its absence.
      .on(wire.DeviceReadyMessage, function(channel, message) {
        if (ttlset.has(message.serial)) {
          ttlset.bump(message.serial, Date.now())
        }
      })
      .on(wire.DeviceAbsentMessage, function(channel, message) {
        ttlset.drop(message.serial, TtlSet.SILENT)
      })
      .handler())
  }

  log.info('Reaping devices with no heartbeat')

  lifecycle.observe(function() {
    [push, sub].forEach(function(sock) {
      try {
        sock.close()
      }
      catch (err) {
        // No-op
      }
    })

    ttlset.stop()
    if (usageTimer) {
      clearInterval(usageTimer)
      usageTimer = null
    }
  })

  // Closes usage sessions nobody ended and drops history past the retention. A failure is only
  // logged: the next tick tries again, and the reaping above must go on.
  function startUsageSweep() {
    var retentionMs = (options.usageRetentionDays || 0) * 86400000
    usageTimer = setInterval(function() {
      var now = new Date()
      Promise.resolve(dbapi.sweepDeviceUsage(now, options.heartbeatTimeout))
        .then(function(counts) {
          if (counts.closed || counts.opened) {
            log.info('Device usage sweep closed %d and opened %d sessions'
            , counts.closed, counts.opened)
          }
        })
        .catch(function(err) {
          log.error('Device usage sweep failed', err)
        })
      if (retentionMs > 0) {
        Promise.resolve(dbapi.pruneDeviceUsage(new Date(now.getTime() - retentionMs)))
          .catch(function(err) {
            log.error('Device usage pruning failed', err)
          })
      }
    }, USAGE_SWEEP_INTERVAL)
  }

  loadInitialState().then(listenToChanges).then(startUsageSweep).catch(function(err) {
    log.fatal('Unable to load initial state', err)
    lifecycle.fatal()
  })
}
