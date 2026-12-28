/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import util from 'util'

import syrup from '@devicefarmer/stf-syrup'
import split from 'split'
import EventEmitter from 'eventemitter3'

import wire from '../../../../wire/index.js'
import logger from '../../../../util/logger.js'
import lifecycle from '../../../../util/lifecycle.js'
import {AndroidDisplayTouch} from './display-input.js'
import {TouchProtocol} from './protocol.js'
import groupSyrup from '../group.js'
import type {GroupPlugin} from '../../../../types/device-plugins.js'
import StateQueue from '../../../../util/statequeue.js'
import RiskyStream from '../../../../util/riskystream.js'
import FailCounter from '../../../../util/failcounter.js'
import {TimeoutError, delay, openWithTimeout, withTimeout} from '../../../../util/timeout.js'
import streamutil from '../../../../util/streamutil.js'
import type {Duplex} from 'stream'
import adbSyrup from '../../support/adb.js'
import routerSyrup from '../../support/router.js'
import minitouchSyrup from '../../resources/minitouch.js'
import flagsSyrup from '../util/flags.js'
import displaySyrup, {type AndroidDisplayRegistry} from '../util/display.js'
import foldablePostureSyrup, {type FoldablePosture} from '../foldable-posture.js'
import {nativeTouchPoint, type NaturalDisplaySize} from './display-geometry.js'

type Adb = ReturnType<typeof import('../../../../util/adbutil.js').default>
type Router = ReturnType<typeof import('../../../../wire/router.js').default>

interface TouchOptions {
  serial: string
}

interface Minitouch {
  run(cmd?: string): Promise<Duplex>
}

interface Flags {
  get(flag: string, defaultValue: string): string
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(minitouchSyrup)
  .dependency(flagsSyrup)
  .dependency(groupSyrup)
  .dependency(displaySyrup)
  .dependency(foldablePostureSyrup)
  .define(function(
    options: TouchOptions
  , adb: Adb
  , router: Router
  , minitouch: Minitouch
  , flags: Flags
  , group: GroupPlugin
  , display: AndroidDisplayRegistry
  , foldablePosture: Pick<FoldablePosture, 'supported'>
  ) {
    var log = logger.createLogger('device:plugins:touch')

    interface TouchPoint {
      x: number
      y: number
    }

    interface TouchContact {
      contact: number
    }

    interface TouchContactPoint extends TouchPoint, TouchContact {
      pressure?: number | null
    }

    interface TouchConsumerEvents {
      start: () => void
      stop: () => void
      error: (err: Error) => void
    }

    interface TouchOrigin {
      x: (point: TouchPoint) => number
      y: (point: TouchPoint) => number
    }

    interface TouchConfig {
      origin: TouchOrigin
      // The size the touch screen covers
      panel: NaturalDisplaySize
    }

    class TouchConsumer extends EventEmitter.EventEmitter<TouchConsumerEvents> {
      static STATE_STOPPED = 1
      static STATE_STARTING = 2
      static STATE_STARTED = 3
      static STATE_STOPPING = 4

      declare actionQueue: unknown[]
      declare runningState: number
      declare desiredState: StateQueue
      declare output: RiskyStream | null
      declare socket: RiskyStream | null
      declare banner: Awaited<ReturnType<TouchConsumer['_readBanner']>> | null
      declare touchConfig: TouchConfig
      declare starter: Promise<boolean | void>
      declare failCounter: FailCounter
      declare failed: boolean
      declare readableListener: () => void
      declare writeQueue: Array<(this: TouchConsumer) => unknown>
      private readonly protocol: TouchProtocol

      // Whether minitouch found no touch screen it may use, and passes the touches to STFService
      private usesAgent = false

      constructor(config: TouchConfig) {
        super()
        this.actionQueue = []
        this.runningState = TouchConsumer.STATE_STOPPED
        this.desiredState = new StateQueue()
        this.output = null
        this.socket = null
        this.banner = null
        this.touchConfig = config
        this.starter = Promise.resolve(true)
        this.failCounter = new FailCounter(3, 10000)
        this.failCounter.on('exceedLimit', this._failLimitExceeded.bind(this))
        this.failed = false
        this.readableListener = this._readableListener.bind(this)
        this.writeQueue = []
        this.protocol = new TouchProtocol(command => this._write(command),
          () => Number(this.banner?.maxContacts || 0))
      }

      _queueWrite(writer: (this: TouchConsumer) => unknown) {
        switch (this.runningState) {
        case TouchConsumer.STATE_STARTED:
          writer.call(this)
          break
        default:
          this.writeQueue.push(writer)
          break
        }
      }

      _place(point: TouchPoint) {
        const {origin, panel} = this.touchConfig
        const {maxX, maxY} = this.banner!
        const place = this.usesAgent ?
          nativeTouchPoint(point, display.target
          , {width: Number(maxX), height: Number(maxY)}, 'agent') :
          nativeTouchPoint(point, display.target, panel, 'panel')
        return {x: Math.floor(origin.x(place) * maxX), y: Math.floor(origin.y(place) * maxY)}
      }

      touchDown(point: TouchContactPoint) {
        this._queueWrite(function(this: TouchConsumer) {
          this.protocol.down(point.contact, {
            ...this._place(point)
          , pressure: Math.floor((point.pressure || 0.5) * this.banner!.maxPressure)
          })
        })
      }

      touchMove(point: TouchContactPoint) {
        this._queueWrite(function(this: TouchConsumer) {
          this.protocol.move(point.contact, {
            ...this._place(point)
          , pressure: Math.floor((point.pressure || 0.5) * this.banner!.maxPressure)
          })
        })
      }

      touchUp(point: TouchContact) {
        this._queueWrite(function(this: TouchConsumer) {
          this.protocol.up(point.contact)
        })
      }

      touchCommit() {
        this._queueWrite(function(this: TouchConsumer) {
          this.protocol.commit()
        })
      }

      touchReset() {
        this._queueWrite(function(this: TouchConsumer) {
          this.protocol.reset()
        })
      }

      touchFinish(heldContacts: ReadonlySet<number>) {
        const contacts = new Set(heldContacts)
        this._queueWrite(function(this: TouchConsumer) {
          this.protocol.finish(contacts)
        })
      }

      tap(point: TouchContactPoint) {
        this.touchDown(point)
        this.touchCommit()
        this.touchUp(point)
        this.touchCommit()
      }

      _ensureState() {
        if (this.desiredState.empty()) {
          return
        }

        if (this.failed) {
          log.warn('Will not apply desired state due to too many failures')
          return
        }

        switch (this.runningState) {
        case TouchConsumer.STATE_STARTING:
        case TouchConsumer.STATE_STOPPING:
          // Just wait.
          break
        case TouchConsumer.STATE_STOPPED:
          if (this.desiredState.next() === TouchConsumer.STATE_STARTED) {
            this.runningState = TouchConsumer.STATE_STARTING
            this.starter = this._openService()
              .then(banner => {
                this.banner = banner
                return this._readUnexpected(this.socket!.stream)
              })
              .then(() => {
                this._processWriteQueue()
              })
              .then(() => {
                this.runningState = TouchConsumer.STATE_STARTED
                this.emit('start')
              })
              .catch(err => {
                return this._stop().finally(() => {
                  this.failCounter.inc()
                  this.emit('error', err)
                })
              })
              .finally(() => {
                this._ensureState()
              })
          }
          else {
            setImmediate(this._ensureState.bind(this))
          }
          break
        case TouchConsumer.STATE_STARTED:
          if (this.desiredState.next() === TouchConsumer.STATE_STOPPED) {
            this.runningState = TouchConsumer.STATE_STOPPING
            this._stop().finally(() => {
              this._ensureState()
            })
          }
          else {
            setImmediate(this._ensureState.bind(this))
          }
          break
        }
      }

      start() {
        log.info('Requesting touch consumer to start')
        this.desiredState.push(TouchConsumer.STATE_STARTED)
        this._ensureState()
      }

      stop() {
        log.info('Requesting touch consumer to stop')
        this.desiredState.push(TouchConsumer.STATE_STOPPED)
        this._ensureState()
      }

      restart() {
        switch (this.runningState) {
        case TouchConsumer.STATE_STARTED:
        case TouchConsumer.STATE_STARTING:
          this.desiredState.push(TouchConsumer.STATE_STOPPED)
          this.desiredState.push(TouchConsumer.STATE_STARTED)
          this._ensureState()
          break
        }
      }

      _configChanged() {
        this.restart()
      }

      _socketEnded() {
        log.warn('Connection to minitouch ended unexpectedly')
        this.failCounter.inc()
        this.restart()
      }

      _outputEnded() {
        log.warn('Shell keeping minitouch running ended unexpectedly')
        this.failCounter.inc()
        this.restart()
      }

      _failLimitExceeded(limit: number, time: number) {
        this._stop()
        this.failed = true
        this.emit('error', new Error(util.format(
          'Failed more than %d times in %dms'
        , limit
        , time
        )))
      }

      _startService() {
        log.info('Launching touch service')
        return openWithTimeout(minitouch.run(), 10000)
      }

      _readOutput(out: Duplex) {
        out.pipe(split()).on('data', (line: string) => {
          var trimmed = line.toString().trim()

          if (trimmed === '') {
            return
          }

          if (/ERROR/.test(line)) {
            log.fatal('minitouch error: "%s"', line)
            lifecycle.fatal()
            return
          }

          if (trimmed === 'using Android InputManager') {
            this.usesAgent = true
          }

          log.info('minitouch says: "%s"', line)
        })
      }

      _connectService() {
        log.info('Connecting to minitouch service')
        return openWithTimeout(
          adb.openLocal(options.serial, 'localabstract:minitouch'), 10000)
      }

      // A minitouch that was just killed can still accept a connection, which then ends without a
      // banner. It also keeps its address until it is gone, and a new minitouch that starts before
      // that exits. Try again in both cases, and launch minitouch again if it has exited.
      async _openService() {
        // SH-03G can be very slow to start sometimes. Make sure we try long
        // enough.
        for (let times = 7, wait = 100; ; --times, wait *= 2) {
          try {
            if (!this.output || this.output.ended) {
              const output = new RiskyStream(await this._startService())
              output.stream.on('error', err => {
                log.warn('Shell keeping minitouch running failed: %s', err.message)
                // minitouch itself may still be alive, so this does not count as ended
                if (!output.expectingEnd && !output.ended) {
                  output.emit('unexpectedEnd')
                }
              })
              this.output = output
              this._readOutput(output.stream)
            }
            const socket = new RiskyStream(await this._connectService())
            socket.stream.on('error', err => {
              log.warn('Connection to minitouch failed: %s', err.message)
              // A connection that was reset gets no 'end'
              if (!socket.ended) {
                socket.endListener()
              }
            })
            this.socket = socket
            const banner = await this._readBanner(this.socket.stream)
            if (this.output.ended || this.socket.ended) {
              throw new Error('Connection to minitouch closed right after the banner')
            }
            this.output.on('unexpectedEnd', this._outputEnded.bind(this))
            this.socket.on('unexpectedEnd', this._socketEnded.bind(this))
            return banner
          }
          catch (err) {
            const nobodyListens = /closed/.test((err as Error).message)
            const retry = err instanceof adb.Parser.PrematureEOFError || nobodyListens ||
              (err as NodeJS.ErrnoException).code === 'ECONNRESET'
            if (!retry || times <= 1 || lifecycle.ending) {
              throw err
            }
            if (nobodyListens && this.output?.stream.destroyed) {
              // The shell was reset, and minitouch ended with it
              this.output = null
            }
            this.socket?.stream.destroy()
            this.socket = null
          }
          await delay(wait)
        }
      }

      _stop() {
        return withTimeout(this._disconnectService(this.socket), 2000)
          .then(() => withTimeout(this._stopService(this.output), 10000))
          .then(() => {
            this.runningState = TouchConsumer.STATE_STOPPED
            this.emit('stop')
          })
          .catch(err => {
            // In practice we _should_ never get here due to _stopService()
            // being quite aggressive. But if we do, well... assume it
            // stopped anyway for now.
            this.runningState = TouchConsumer.STATE_STOPPED
            this.emit('error', err)
            this.emit('stop')
          })
          .finally(() => {
            this.output = null
            this.socket = null
            this.banner = null
          })
      }

      _disconnectService(socket: RiskyStream | null) {
        log.info('Disconnecting from minitouch service')

        if (!socket || socket.ended) {
          return Promise.resolve(true)
        }

        socket.stream.removeListener('readable', this.readableListener)

        var endListener: () => void
        return new Promise<boolean>(function(resolve) {
            socket.on('end', endListener = function() {
              resolve(true)
            })

            socket.stream.resume()
            socket.end()
          })
          .finally(function() {
            socket.removeListener('end', endListener)
          })
      }

      _stopService(output: RiskyStream | null) {
        log.info('Stopping minitouch service')

        if (!output || output.ended) {
          return Promise.resolve()
        }

        var pid = this.banner ? this.banner.pid : -1

        function kill(signal: 'SIGTERM' | 'SIGKILL') {
          if (pid <= 0) {
            return Promise.reject(new Error('Minitouch service pid is unknown'))
          }

          var signum = {
            SIGTERM: -15
          , SIGKILL: -9
          }[signal]

          log.info('Sending %s to minitouch', signal)
          return withTimeout(Promise.all([
            // A shell connection that was reset gets no 'end'
            output!.stream.destroyed || output!.waitForEnd()
          , adb.shell(options.serial, ['kill', signum, pid])
              .then(adb.util.readAll)
          ]), 2000)
        }

        function kindKill() {
          return kill('SIGTERM')
        }

        function forceKill() {
          return kill('SIGKILL')
        }

        function forceEnd() {
          log.info('Ending minitouch I/O as a last resort')
          output!.end()
        }

        return kindKill()
          .catch(function(err) {
            if (err instanceof TimeoutError) {
              return forceKill()
            }
            throw err
          })
          .then(function() {}, forceEnd)
      }

      _readBanner(socket: Duplex) {
        log.info('Reading minitouch banner')

        var parser = new adb.Parser(socket)
        var banner = {
          pid: -1 // @todo
        , version: 0
        , maxContacts: 0
        , maxX: 0
        , maxY: 0
        , maxPressure: 0
        }

        function readVersion() {
          return parser.readLine()
            .then(function(chunk) {
              var args = chunk.toString().split(/ /g)
              switch (args[0]) {
                case 'v':
                  banner.version = Number(args[1])
                  break
                default:
                  throw new Error(util.format(
                    'Unexpected output "%s", expecting version line'
                  , chunk
                  ))
              }
            })
        }

        function readLimits() {
          return parser.readLine()
            .then(function(chunk) {
              var args = chunk.toString().split(/ /g)
              switch (args[0]) {
                case '^':
                  banner.maxContacts = args[1] as unknown as number
                  banner.maxX = args[2] as unknown as number
                  banner.maxY = args[3] as unknown as number
                  banner.maxPressure = args[4] as unknown as number
                  break
                default:
                  throw new Error(util.format(
                    'Unknown output "%s", expecting limits line'
                  , chunk
                  ))
              }
            })
        }

        function readPid() {
          return parser.readLine()
            .then(function(chunk) {
              var args = chunk.toString().split(/ /g)
              switch (args[0]) {
                case '$':
                  banner.pid = Number(args[1])
                  break
                default:
                  throw new Error(util.format(
                    'Unexpected output "%s", expecting pid line'
                  , chunk
                  ))
              }
            })
        }

        return withTimeout(
          readVersion()
            .then(readLimits)
            .then(readPid)
            .then(() => banner)
        , 2000)
      }

      _readUnexpected(socket: Duplex) {
        socket.on('readable', this.readableListener)

        // We may already have data pending.
        this.readableListener()
      }

      _readableListener() {
        var chunk

        while ((chunk = this.socket!.stream.read())) {
          log.warn('Unexpected output from minitouch socket', chunk)
        }
      }

      _processWriteQueue() {
        for (var i = 0, l = this.writeQueue.length; i < l; ++i) {
          this.writeQueue[i]!.call(this)
        }

        this.writeQueue = []
      }

      // Forgets the touches that wait for minitouch. Fingers it has already pressed stay known.
      dropQueue() {
        this.writeQueue = []
      }

      _write(chunk: string) {
        this.socket!.stream.write(chunk)
      }
    }

    const {width, height} = display.properties

    // The screen may have started with a size of "wm size" already
    async function readPanel(): Promise<NaturalDisplaySize> {
      if (!foldablePosture.supported) {
        try {
          const out = await withTimeout(
            adb.shell(options.serial, ['wm', 'size']).then(adb.util.readAll), 5000)
          const sizes = out.toString()
          const panel = /Physical size: (\d+)x(\d+)/.exec(sizes)
          if (panel && sizes.includes('Override size:')) {
            return {width: Number(panel[1]), height: Number(panel[2])}
          }
        }
        catch (err) {
          log.warn('Unable to read the size of the panel: %s', (err as Error).message)
        }
      }
      return {width, height}
    }

    function startConsumer(panel: NaturalDisplaySize) {
      var touchConsumer = new TouchConsumer({
        // Usually the touch origin is the same as the display's origin,
        // but sometimes it might not be.
        origin: (function(origin: string) {
          log.info('Touch origin is %s', origin)
          var origins: Record<string, TouchOrigin> = {
            'top left': {
              x: function(point: TouchPoint) {
                return point.x
              }
            , y: function(point: TouchPoint) {
                return point.y
              }
            }
            // So far the only device we've seen exhibiting this behavior
            // is Yoga Tablet 8.
          , 'bottom left': {
              x: function(point: TouchPoint) {
                return 1 - point.y
              }
            , y: function(point: TouchPoint) {
                return point.x
              }
            }
          }
          if (!origins[origin]) {
            log.warn('Unknown touch origin "%s", using top left', origin)
          }
          return origins[origin] || origins['top left']!
        })(flags.get('forceTouchOrigin', 'top left'))
      , panel
      })

      var startListener: () => void, errorListener: (err: Error) => void

      return new Promise<typeof touchConsumer>(function(resolve, reject) {
        touchConsumer.on('start', startListener = function() {
          resolve(touchConsumer)
        })

        touchConsumer.on('error', errorListener = reject)

        touchConsumer.start()
      })
      .finally(function() {
        touchConsumer.removeListener('start', startListener)
        touchConsumer.removeListener('error', errorListener)
      })
    }

    return readPanel().then(startConsumer)
      .then(function(touchConsumer) {
        const input = new AndroidDisplayTouch(touchConsumer
        , foldablePosture.supported ? {width, height} : null,
          () => display.isTransitioning ? null : display.target,
          async(args, signal) => {
            const commandSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)])
            const stream = await adb.client.getDevice(options.serial)
              .shell(['input', '-d', '0', ...args], {signal: commandSignal})
            try {
              return (await streamutil.readAll(stream)).toString()
            }
            finally {
              stream.destroy()
            }
          }, error => log.warn(error.message))
        input.setOwner(null)
        group.on('join', owner => input.setOwner(owner.reservationId || null))
        group.on('leaving', () => {
          // They must not reach the device once it is released
          touchConsumer.dropQueue()
          input.setOwner(null)
        })
        display.on('change', () => input.displayChanged())
        display.on('transition', () => input.displayChanged())

        touchConsumer.on('error', function(err) {
          if (lifecycle.ending) {
            // Let the shutdown finish
            log.warn('Touch consumer had an error', err.message)
            return
          }
          log.fatal('Touch consumer had an error', err.stack)
          lifecycle.fatal()
        })

        router
          .on(wire.GestureStartMessage, (_channel, message) => input.start(message))
          .on(wire.GestureStopMessage, (_channel, message) => input.stop(message))
          .on(wire.TouchDownMessage, (_channel, message) => input.down(message))
          .on(wire.TouchMoveMessage, (_channel, message) => input.move(message))
          .on(wire.TouchUpMessage, (_channel, message) => input.up(message))
          .on(wire.TouchCommitMessage, (_channel, message) => input.commit(message))
          .on(wire.TouchResetMessage, (_channel, message) => input.reset(message))

        return touchConsumer
      })
  })
