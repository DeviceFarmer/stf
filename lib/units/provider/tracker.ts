import EventEmitter from 'eventemitter3'

import logger from '../../util/logger.js'
import type {Device} from '@devicefarmer/adbkit'
import type adbutil from '../../util/adbutil.js'

type Adb = Pick<ReturnType<typeof adbutil>, 'trackDevices'>
type Connection = Awaited<ReturnType<Adb['trackDevices']>>

// How long to wait before connecting again, twice as long after each failure up to the maximum. It
// counts from the beginning again after a connection that lasted for longer than the maximum.
const RECONNECT_DELAY = 500
const MAX_RECONNECT_DELAY = 5 * 1000

// How long a new connection may take until it has listed the devices
const CONNECT_TIMEOUT = 10 * 1000

// A quiet track-devices stream may have stopped delivering updates without an error or EOF.
const REFRESH_AFTER = 60 * 1000

// Without a device list for this long the ADB server itself is gone, and with it every connection
// of the device workers. The devices then count as removed, so that nobody waits for them.
const REMOVE_TIME = 10 * 1000

// When to give up, which ends the provider: whatever runs it can then see the problem and start it
// anew. Long enough for the ADB server's container to be replaced, which can take 30 seconds to stop
// and some more to start. Its devices then come back at once, not only after the growing delay with
// which Docker and Kubernetes restart a provider that keeps ending.
const GIVE_UP_TIME = 2 * 60 * 1000

export interface DeviceTracker {
  on(event: 'add' | 'change' | 'remove', listener: (device: Device) => void): unknown
  on(event: string, listener: (err: Error) => void): unknown
  end(): void
}

// Reports the devices of the ADB server like adbkit's own tracker, but connects again when the
// connection ends, and then reports only what is different from before. There is an error if the
// first connection fails before it has listed the devices, or if the ADB server stays away for too
// long.
export default function(adb: Adb): DeviceTracker {
  const log = logger.createLogger('provider:tracker')
  const events = new (EventEmitter as unknown as typeof EventEmitter.default)()
  // The state of each device that was reported and not removed since
  const known = new Map<string, Device['type']>()
  let delay = RECONNECT_DELAY
  // Set while there is no device list
  let outage: {
    reconnect?: NodeJS.Timeout
    remove: NodeJS.Timeout
    giveUp: NodeJS.Timeout
  } | null = null
  let lastError: Error
  // Keep the current subscription until its replacement has supplied a complete list.
  let active: {close(): void, scheduleRefresh(): void} | null = null
  let cancelPending: (() => void) | null = null

  function removeExcept(ids: Set<string>) {
    for (const [id, type] of [...known]) {
      if (!ids.has(id)) {
        known.delete(id)
        events.emit('remove', {id, type})
      }
    }
  }

  function endOutage() {
    if (outage) {
      clearTimeout(outage.reconnect)
      clearTimeout(outage.remove)
      clearTimeout(outage.giveUp)
      outage = null
    }
  }

  function end() {
    endOutage()
    cancelPending?.()
    active?.close()
  }

  function lost(err: Error) {
    lastError = err
    log.warn('Not connected to the ADB server: %s; trying again in %dms', err.message, delay)
    outage ??= {
      remove: setTimeout(function() {
        log.error('No connection to the ADB server, removing all devices')
        removeExcept(new Set())
      }, REMOVE_TIME)
    , giveUp: setTimeout(function() {
        end()
        events.emit('error', new Error('No connection to the ADB server for ' +
          GIVE_UP_TIME / 1000 + ' seconds: ' + lastError.message))
      }, GIVE_UP_TIME)
    }
    outage.reconnect = setTimeout(connect, delay)
    delay = Math.min(delay * 2, MAX_RECONNECT_DELAY)
  }

  function connect() {
    const first = !outage && !active
    const controller = new AbortController()
    let connection: Connection | null = null
    let timer: NodeJS.Timeout | undefined
    let listedAt: number | null = null
    let over = false

    // Whatever the connection still reports after this is ignored
    function close() {
      over = true
      clearTimeout(timer)
      if (cancelPending === close) {
        cancelPending = null
      }
      if (active?.close === close) {
        active = null
        // A planned refresh also retires a stable connection.
        if (listedAt !== null && Date.now() - listedAt > MAX_RECONNECT_DELAY) {
          delay = RECONNECT_DELAY
        }
      }
      if (connection) {
        connection.end()
      }
      else {
        controller.abort()
      }
    }

    function scheduleRefresh() {
      // An update on the original connection supersedes a refresh still in flight.
      cancelPending?.()
      clearTimeout(timer)
      timer = setTimeout(connect, REFRESH_AFTER)
      timer.unref()
    }

    // A connection that ends can report an error, an end, or both
    function fail(err: Error) {
      if (over) {
        return
      }
      close()
      if (active) {
        // A failed refresh says nothing about the health of the current subscription.
        log.debug('Could not refresh the ADB device list: %s', err.message)
        active.scheduleRefresh()
        return
      }
      cancelPending?.()
      if (first && listedAt === null) {
        events.emit('error', err)
        return
      }
      lost(err)
    }

    cancelPending = close
    timer = setTimeout(function() {
      fail(new Error('the ADB server does not answer'))
    }, first ? GIVE_UP_TIME : CONNECT_TIMEOUT)

    adb.trackDevices(controller.signal).then(function(tracker) {
      connection = tracker
      if (over) {
        tracker.end()
        return
      }

      function report(event: string, device: Device) {
        known.set(device.id, device.type)
        events.emit(event, device)
      }

      const listed = new Map<string, Device>()

      // A new connection reports every device as added
      tracker.on('add', function(device: Device) {
        if (over) {
          return
        }
        if (listedAt === null) {
          listed.set(device.id, device)
        }
        else if (known.get(device.id) !== device.type) {
          report(known.has(device.id) ? 'change' : 'add', device)
        }
      })

      tracker.on('change', function(device: Device) {
        if (!over && listedAt !== null) {
          report('change', device)
        }
      })

      tracker.on('remove', function(device: Device) {
        if (!over && listedAt !== null) {
          known.delete(device.id)
          events.emit('remove', device)
        }
      })

      // Comes after the events of each list
      tracker.on('changeSet', function() {
        if (over) {
          return
        }
        if (listedAt !== null) {
          scheduleRefresh()
          return
        }
        const refreshing = !!active
        active?.close()
        cancelPending = null
        active = {close, scheduleRefresh}
        listedAt = Date.now()
        scheduleRefresh()
        endOutage()
        for (const [id, device] of listed) {
          if (known.get(id) !== device.type) {
            report(known.has(id) ? 'change' : 'add', device)
          }
        }
        removeExcept(new Set(listed.keys()))
        listed.clear()
        if (!refreshing) {
          log.info('Tracking devices')
        }
      })

      tracker.on('error', fail)
      tracker.on('end', function() {
        fail(new Error('Connection ended'))
      })
    }, fail)
  }

  connect()

  return Object.assign(events, {end}) as unknown as DeviceTracker
}
