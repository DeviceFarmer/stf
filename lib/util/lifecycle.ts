import logger from './logger.js'
import {TimeoutError, withTimeout} from './timeout.js'
var log = logger.createLogger('util:lifecycle')
import _ from 'lodash'

// How long the observers get in total before the process leaves without them
var SHUTDOWN_TIMEOUT = 10000

interface ShareableEmitter {
  on(event: string, listener: (err: Error) => void): unknown
  end?(): unknown
}

interface ShareOptions {
  end?: boolean
  error?: boolean
}

class Lifecycle {
  declare observers: Array<() => unknown>
  declare ending: boolean
  declare shutdownTimeout: number

  constructor() {
    this.observers = []
    this.ending = false
    this.shutdownTimeout = SHUTDOWN_TIMEOUT
    process.on('SIGINT', this.graceful.bind(this))
    process.on('SIGTERM', this.graceful.bind(this))
  }

  share<T>(name: string, emitter: T & ShareableEmitter, options?: ShareOptions): T {
    var opts = _.assign({
        end: true
      , error: true
      }
    , options
    )

    if (opts.end) {
      emitter.on('end', function(this: Lifecycle) {
        if (!this.ending) {
          log.fatal('%s ended; we shall share its fate', name)
          this.fatal()
        }
      }.bind(this))
    }

    if (opts.error) {
      emitter.on('error', function(this: Lifecycle, err: Error) {
        if (!this.ending) {
          log.fatal('%s had an error', name, err.stack)
          this.fatal()
        }
      }.bind(this))
    }

    if (emitter.end) {
      this.observe(function() {
        emitter.end!()
      })
    }

    return emitter
  }

  // Runs every shutdown observer and resolves once they are all done with, however they end. One
  // observer that throws or never settles used to keep the whole unit alive; a shutdown is not the
  // place to insist every last thing succeeded.
  settle() {
    var timeout = this.shutdownTimeout

    return withTimeout(Promise.all(this.observers.map(async function(fn) {
      try {
        await fn()
      }
      catch (err) {
        log.error('Shutdown observer failed', err instanceof Error && err.stack || err)
      }
    })), timeout)
    .catch(function(err) {
      if (!(err instanceof TimeoutError)) {
        throw err
      }
      log.warn('Shutdown observers did not finish in %dms; exiting anyway', timeout)

      // An observer may have a time limit of its own that ran out just now, as when the provider
      // stops a hung device worker. Bluebird runs its callbacks in setImmediate, so wait for that
      // or the process exits before the worker gets its SIGKILL.
      return new Promise<void>(function(resolve) {
        setImmediate(resolve)
      })
    })
  }

  graceful() {
    log.info('Winding down for graceful exit')

    this.ending = true

    return this.settle().then(function() {
      process.exit(0)
    })
  }

  fatal() {
    log.fatal('Shutting down due to fatal error')
    this.ending = true
    process.exit(1)
  }

  observe(promise: () => unknown) {
    this.observers.push(promise)
  }
}

export default new Lifecycle()
