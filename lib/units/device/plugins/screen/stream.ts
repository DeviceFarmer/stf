/**
* Copyright © 2022-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import util from 'util'

import Promise from 'bluebird'
import syrup from '@devicefarmer/stf-syrup'
import WebSocket, {WebSocketServer} from 'ws'
import * as uuid from 'uuid'
import EventEmitter from 'eventemitter3'
import split from 'split'

import logger from '../../../../util/logger.js'
import lifecycle from '../../../../util/lifecycle.js'
import bannerutil, {matchesDisplayBanner} from './util/banner.js'
import FrameParser from './util/frameparser.js'
import FrameConfig from './util/frameconfig.js'
import BroadcastSet from './util/broadcastset.js'
import StateQueue from '../../../../util/statequeue.js'
import RiskyStream from '../../../../util/riskystream.js'
import FailCounter from '../../../../util/failcounter.js'
import {isFoldablePostureMode} from '../../../../util/displayutil.js'
import wire from '../../../../wire/index.js'
import wireutil from '../../../../wire/util.js'
import type {Duplex} from 'stream'
import type {ScreenGrabber} from '../../../../types/device.js'
import type {GroupPlugin} from '../../../../types/device-plugins.js'
import type {AndroidDisplayTarget, FoldablePostureMode} from '../../../../types/android-display.js'
import adbSyrup from '../../support/adb.js'
import routerSyrup from '../../support/router.js'
import pushSyrup from '../../support/push.js'
import minicapSyrup from '../../resources/minicap.js'
import displaySyrup from '../util/display.js'
import groupSyrup from '../group.js'
import foldablePostureSyrup, {type PostureTransition} from '../foldable-posture.js'
import serviceSyrup from '../service.js'
import {requiresDisplayInput} from '../touch/display-geometry.js'
import optionsSyrup from './options.js'
import {authorizeScreen} from '../../../../util/screen-access.js'
import {captureVideo} from './video/capture.js'
import {AndroidVideoStream, type VideoDelivery} from './video/stream.js'

type SyrupValue<S> = S extends syrup.Syrup<infer T> ? T : never
type Adb = ReturnType<typeof import('../../../../util/adbutil.js').default>
type ScreenOptions = SyrupValue<typeof import('./options.js').default>

interface ScreenStreamOptions {
  serial: string
  screenGrabber: string
  screenFrameRate: number
  screenJpegQuality: number
  screenPingInterval: number
  adbHost: string
  adbPort: number
  screenVideoApiUrl?: string
  screenVideoOrigin?: string
  screenVideoDelivery?: VideoDelivery
}

interface Minicap {
  grabber: ScreenGrabber
  run(mode: string, cmd: string): Promise<Duplex>
}

interface FrameProducerEvents {
  start: () => void
  captureUnavailable: () => void
  stop: () => void
  readable: () => void
  pid: (pid: number) => void
  error: (err: Error) => void
}

interface BannerRecovery {
  retries: number
  waiting: boolean
  timer?: ReturnType<typeof setTimeout>
}

var log = logger.createLogger('device:plugins:screen:stream')
const foldProjectionWaitMs = 200
const foldBannerRetryDelays = [200, 400]

export interface ScreenClient {
  onStart: (producer?: any) => Promise<unknown>
  onFrame: (frame: Buffer) => Promise<unknown>
  isSendingFrame?: () => boolean
  onDisplays?: () => Promise<unknown>
  onCaptureUnavailable?: () => void
}

export interface ScreenFrameProducer {
  banner: unknown
  displaysCurrentFrame?: () => boolean
  needFrame?: () => void
  updateProjection: (width: number, height: number, revision?: string) => void
  displayState?: () => {
    selected: AndroidDisplayTarget
    singleTouch: boolean
    posture?: FoldablePostureMode
    projection?: true
  } | null
}

interface ScreenVideoConnection {
  stream: AndroidVideoStream
  authorize: (signal: AbortSignal) => PromiseLike<(() => boolean) | null>
}

export function handleScreenConnection(
  ws: WebSocket
, broadcastSet: BroadcastSet<ScreenClient>
, frameProducer: ScreenFrameProducer
, pingInterval: number
, video?: ScreenVideoConnection
) {
  var id = uuid.v4()
  var pingTimer: NodeJS.Timeout
  let pendingFrame: {data: Buffer; banner: unknown} | null = null
  let sendingFrame = false
  let videoRequest: AbortController | null = null
  let stopWatchingVideo: (() => void) | null = null
  let deliveringVideo = false

  function stopVideo() {
    videoRequest?.abort()
    stopWatchingVideo?.()
    stopWatchingVideo = null
    deliveringVideo = false
  }

  function cleanup() {
    stopVideo()
    pendingFrame = null
    clearInterval(pingTimer)
    broadcastSet.remove(id)
  }

  function send(message: string | Buffer, options?: {binary: boolean}) {
    return new Promise<void>(function(resolve, reject) {
      switch (ws.readyState) {
      case WebSocket.CONNECTING:
        // This should never happen.
        log.warn('Unable to send to CONNECTING client "%s"', id)
        reject(new Error(util.format('Unable to send to CONNECTING client "%s"', id)))
        break
      case WebSocket.OPEN:
        // This is what SHOULD happen.
        ws.send(message, options!, function(err) {
          if (err) {
            log.warn('Failed to send to client "%s": %s', id, err.message)
            reject(err)
            return
          }
          resolve()
        })
        break
      case WebSocket.CLOSING:
        // Ok, a 'close' event should remove the client from the set
        // soon.
        reject(new Error(util.format('Unable to send to CLOSING client "%s"', id)))
        break
      case WebSocket.CLOSED:
        // This should never happen.
        log.warn('Unable to send to CLOSED client "%s"', id)
        cleanup()
        reject(new Error(util.format('Unable to send to CLOSED client "%s"', id)))
        break
      }
    })
  }

  function sendPendingFrame(): Promise<void> | null {
    if (sendingFrame || pendingFrame === null) {
      return null
    }
    if (!broadcastSet.get(id) || pendingFrame.banner !== frameProducer.banner) {
      pendingFrame = null
      return null
    }
    if (frameProducer.displaysCurrentFrame?.() === false) {
      // A posture hold can end without a new capture or another frame.
      return null
    }
    const {data} = pendingFrame
    pendingFrame = null
    sendingFrame = true
    return send(data, {binary: true}).finally(() => {
      sendingFrame = false
      const next = sendPendingFrame()
      if (next) {
        next.catch(() => {})
      }
      else if (broadcastSet.get(id)) {
        frameProducer.needFrame?.()
      }
    })
  }

  function wsStartNotifier() {
    const notification = send(util.format(
      'start %s'
    , JSON.stringify(frameProducer.banner)
    )).catch(function(err) {
      log.warn('Failed to notify start to client "%s": %s', id, err.message)
    })
    sendPendingFrame()?.catch(() => {})
    return notification
  }

  function wsPingNotifier() {
    return send('ping').catch(function(err) {
      log.warn('Failed to ping client "%s": %s', id, err.message)
    })
  }

  function wsFrameNotifier(frame: Buffer) {
    pendingFrame = {data: frame, banner: frameProducer.banner}
    return sendPendingFrame() ?? Promise.resolve()
  }

  function wsDisplaysNotifier() {
    const state = frameProducer.displayState?.()
    return state ?
      send('displays ' + JSON.stringify(state)).catch(function(err) {
        log.warn('Failed to notify displays to client "%s": %s', id, err.message)
      }) : Promise.resolve()
  }

  function wsCaptureUnavailableNotifier() {
    if (ws.readyState === WebSocket.OPEN) {
      ws.close(1011, 'capture-unavailable')
    }
    cleanup()
  }

  function subscribeToJpeg() {
    broadcastSet.insert(id, {
      onStart: wsStartNotifier
    , onFrame: wsFrameNotifier
    , isSendingFrame: () => sendingFrame
    , onDisplays: wsDisplaysNotifier
    , onCaptureUnavailable: wsCaptureUnavailableNotifier
    })
  }

  async function startVideo(connection: ScreenVideoConnection) {
    if (videoRequest || stopWatchingVideo) {
      return
    }
    const request = videoRequest = new AbortController()
    try {
      const authorized = await connection.authorize(request.signal)
      if (request.signal.aborted || ws.readyState !== WebSocket.OPEN) {
        return
      }
      if (!authorized?.()) {
        await send('avc unavailable')
        return
      }
      stopWatchingVideo = connection.stream.watch({
        authorized: () => ws.readyState === WebSocket.OPEN && authorized()
      , bufferedBytes: () => ws.bufferedAmount
      , send: data => {
          if (typeof data === 'string') {
            deliveringVideo = true
            pendingFrame = null
            broadcastSet.remove(id)
          }
          ws.send(data, {binary: Buffer.isBuffer(data)}, error => {
            if (error) {
              cleanup()
              ws.terminate()
            }
          })
        }
      , waiting: () => {
          if (deliveringVideo && authorized()) {
            deliveringVideo = false
            send('avc waiting').catch(() => {})
          }
        }
      , unavailable: () => {
          stopVideo()
          send('avc unavailable').catch(() => {})
        }
      , revoke: () => {
          stopVideo()
          ws.close(1008, 'Device access ended')
        }
      })
    }
    finally {
      videoRequest = null
    }
  }

  // Sending a ping message every now and then makes sure that
  // reverse proxies like nginx don't time out the connection [1].
  //
  // [1] http://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_read_timeout
  pingTimer = setInterval(wsPingNotifier, pingInterval)

  ws.on('message', function(data, binary) {
    if (ws.readyState !== WebSocket.OPEN || binary) {
      return
    }
    const message = data.toString()
    if (message === 'avc on' && video) {
      startVideo(video).catch(() => {
        send('avc unavailable').catch(() => {})
      })
      return
    }
    const match = /^(on|off|(size) (?:([a-z0-9-]{1,64}) )?(\d+)x(\d+))$/
      .exec(message)
    if (match) {
      switch (match[2] || match[1]) {
      case 'on':
        stopVideo()
        subscribeToJpeg()
        break
      case 'off':
        stopVideo()
        pendingFrame = null
        broadcastSet.remove(id)
        // Keep pinging even when the screen is off.
        break
      case 'size':
        if (!match[3] || broadcastSet.get(id)) {
          frameProducer.updateProjection(Number(match[4]), Number(match[5]), match[3])
        }
        break
      }
    }
  })

  ws.on('error', function(err) {
    log.warn('Screen WebSocket client "%s" error: %s', id, err.message)
    cleanup()
  })

  ws.on('close', function() {
    cleanup()
  })
  if (video) {
    send('avc available').catch(() => {})
  }
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(minicapSyrup)
  .dependency(displaySyrup)
  .dependency(optionsSyrup)
  .dependency(groupSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(foldablePostureSyrup)
  .dependency(serviceSyrup)
  .define(function(
    options: ScreenStreamOptions
  , adb: Adb
  , minicap: Minicap
  , display: SyrupValue<typeof displaySyrup>
  , screenOptions: ScreenOptions
  , group: GroupPlugin
  , router: SyrupValue<typeof routerSyrup>
  , push: SyrupValue<typeof pushSyrup>
  , foldablePosture: SyrupValue<typeof foldablePostureSyrup>
  , service: SyrupValue<typeof serviceSyrup>
  ) {
    log.info('ScreenGrabber set to %s', minicap.grabber)
    log.info('ScreenFrameRate option set to %d', options.screenFrameRate)
    const trackPosture = foldablePosture.supported
    const initialPrimary = {width: display.properties.width, height: display.properties.height}

    class FrameProducer extends EventEmitter.EventEmitter<FrameProducerEvents> {
      static STATE_STOPPED = 1
      static STATE_STARTING = 2
      static STATE_STARTED = 3
      static STATE_STOPPING = 4

      declare actionQueue: unknown[]
      declare runningState: number
      declare desiredState: StateQueue
      declare output: RiskyStream | null
      declare socket: RiskyStream | null
      declare pid: number
      declare banner: (Awaited<ReturnType<FrameProducer['_readBanner']>> & {
        display?: AndroidDisplayTarget
      }) | null
      declare parser: FrameParser | null
      declare frameConfig: FrameConfig
      declare grabber: ScreenGrabber
      declare runningDisplay: AndroidDisplayTarget
      declare readable: boolean
      declare needsReadable: boolean
      declare failCounter: FailCounter
      declare failed: boolean
      declare readableListener: () => void
      declare broadcastSet: BroadcastSet<ScreenClient>
      private postureHeld = false
      private awaitingProjection: {
        revision: string
        timer: ReturnType<typeof setTimeout>
      } | null = null
      private restartPending = false
      private bannerRecovery: BannerRecovery = {retries: 0, waiting: false}

      constructor(config: FrameConfig) {
        super()
        this.actionQueue = []
        this.runningState = FrameProducer.STATE_STOPPED
        this.desiredState = new StateQueue()
        this.output = null
        this.socket = null
        this.pid = -1
        this.banner = null
        this.parser = null
        this.frameConfig = config
        this.grabber = minicap.grabber
        this.runningDisplay = display.target
        this.readable = false
        this.needsReadable = false
        this.failCounter = new FailCounter(3, 10000)
        this.failCounter.on('exceedLimit', this._failLimitExceeded.bind(this))
        this.failed = false
        this.readableListener = this._readableListener.bind(this)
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
        case FrameProducer.STATE_STARTING:
        case FrameProducer.STATE_STOPPING:
          // Just wait.
          break
        case FrameProducer.STATE_STOPPED:
          if (this.postureHeld || this.awaitingProjection || this.bannerRecovery.waiting) {
            return
          }
          if (this.desiredState.next() === FrameProducer.STATE_STARTED) {
            const recovery = this.bannerRecovery
            this.runningState = FrameProducer.STATE_STARTING
            this._startService().bind(this)
              .then(function(this: FrameProducer, out) {
                this.output = new RiskyStream(out)
                  .on('unexpectedEnd', this._outputEnded.bind(this))
                return this._readOutput(this.output.stream)
              })
              .then(function(this: FrameProducer) {
                return this._waitForPid()
              })
              .then(function(this: FrameProducer) {
                return this._connectService()
              })
              .then(function(this: FrameProducer, socket) {
                this.parser = new FrameParser()
                this.socket = new RiskyStream(socket)
                  .on('unexpectedEnd', this._socketEnded.bind(this))
                return this._readBanner(this.socket.stream)
              })
              .then(function(this: FrameProducer, banner) {
                if (trackPosture) {
                  if (recovery !== this.bannerRecovery ||
                      this.runningDisplay.revision !== display.target.revision) {
                    this.runningState = FrameProducer.STATE_STOPPING
                    return this._stop(true)
                  }
                  if (!matchesDisplayBanner(banner, this.runningDisplay)) {
                    const {width, height, rotation} = this.runningDisplay
                    log.warn('Foldable capture %dx%d/%d did not match the display %dx%d/%d',
                      banner.realWidth, banner.realHeight, banner.orientation,
                      width, height, rotation)
                    return this.recoverBanner(recovery)
                  }
                  recovery.retries = 0
                }
                this.banner = trackPosture ? {...banner, display: this.runningDisplay} : banner
                this.runningState = FrameProducer.STATE_STARTED
                this.emit('start')
                return this._readFrames(this.socket!.stream)
              })
              .catch(function(this: FrameProducer) {
                if (trackPosture && recovery !== this.bannerRecovery) {
                  this.runningState = FrameProducer.STATE_STOPPING
                  return this._stop(true)
                }
                return this._stop().finally(function(this: FrameProducer) {
                  this.failCounter.inc()
                  // Only auto may switch grabbers; an explicit choice is kept
                  if (options.screenGrabber === 'auto' &&
                      this.grabber === 'minicap-bin') {
                    log.warn('minicap-bin failed to start, falling back to minicap-apk')
                    this.grabber = 'minicap-apk'
                  }
                })
              })
              .finally(function(this: FrameProducer) {
                this._ensureState()
              })
          }
          else {
            setImmediate(this._ensureState.bind(this))
          }
          break
        case FrameProducer.STATE_STARTED:
          if (this.desiredState.next() === FrameProducer.STATE_STOPPED) {
            this.runningState = FrameProducer.STATE_STOPPING
            this._stop().finally(function(this: FrameProducer) {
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
        log.info('Requesting frame producer to start')
        this.desiredState.push(FrameProducer.STATE_STARTED)
        this._ensureState()
      }

      stop() {
        log.info('Requesting frame producer to stop')
        this.clearProjectionWait()
        this.restartPending = false
        this.resetBannerRecovery()
        if (trackPosture && this.runningState === FrameProducer.STATE_STOPPING) {
          // Discard starts queued by a projection change during teardown.
          this.desiredState = new StateQueue()
          return
        }
        this.desiredState.push(FrameProducer.STATE_STOPPED)
        this._ensureState()
      }

      private resetBannerRecovery() {
        clearTimeout(this.bannerRecovery.timer)
        this.bannerRecovery = {retries: 0, waiting: false}
      }

      private recoverBanner(recovery: BannerRecovery) {
        const current = () => this.bannerRecovery === recovery && this.broadcastSet.count > 0
        recovery.waiting = true
        this.runningState = FrameProducer.STATE_STOPPING
        return this._stop(true).then(async() => {
          if (!current()) {
            return
          }
          await display.refresh()
          if (!current()) {
            return
          }

          const delay = foldBannerRetryDelays[recovery.retries]
          if (!delay) {
            this.emit('captureUnavailable')
            return
          }

          recovery.retries += 1
          recovery.timer = setTimeout(() => {
            delete recovery.timer
            recovery.waiting = false
            this.start()
          }, delay)
        })
      }

      restart() {
        if (this.postureHeld || this.awaitingProjection) {
          this.restartPending = true
          return
        }
        this.restartPending = false
        switch (this.runningState) {
        case FrameProducer.STATE_STOPPED:
        case FrameProducer.STATE_STOPPING:
          if (trackPosture && this.broadcastSet.count) {
            this.start()
          }
          break
        case FrameProducer.STATE_STARTED:
        case FrameProducer.STATE_STARTING:
          this.desiredState.push(FrameProducer.STATE_STOPPED)
          this.desiredState.push(FrameProducer.STATE_STARTED)
          this._ensureState()
          break
        }
      }

      updateDisplay(target: AndroidDisplayTarget) {
        const changed = this.frameConfig.realWidth !== target.width ||
          this.frameConfig.realHeight !== target.height ||
          this.frameConfig.rotation !== target.rotation
        this.frameConfig.realWidth = target.width
        this.frameConfig.realHeight = target.height
        this.frameConfig.rotation = target.rotation
        if (trackPosture && this.broadcastSet.count && (changed || this.awaitingProjection)) {
          this.waitForProjection(target.revision)
        }
        this._configChanged()
      }

      waitForProjection(revision: string) {
        this.clearProjectionWait()
        const timer = setTimeout(() => this.finishProjectionWait(revision), foldProjectionWaitMs)
        this.awaitingProjection = {revision, timer}
      }

      private clearProjectionWait() {
        if (this.awaitingProjection) {
          clearTimeout(this.awaitingProjection.timer)
          this.awaitingProjection = null
        }
      }

      private finishProjectionWait(revision: string) {
        if (this.awaitingProjection?.revision === revision) {
          this.clearProjectionWait()
          this.resume()
        }
      }

      beginPostureTransition() {
        if (this.postureHeld || this.awaitingProjection) {
          throw new Error('The Foldable display is already preparing')
        }
        this.postureHeld = true
      }

      endPostureTransition() {
        this.postureHeld = false
        this.resume()
        if (this.displaysCurrentFrame()) {
          // A viewer that joined while frames were held has not received a banner yet.
          this.emit('start')
        }
      }

      private resume() {
        if (this.postureHeld || this.awaitingProjection) {
          return
        }
        if (this.restartPending) {
          this.restart()
        }
        this._ensureState()
      }

      displayState() {
        if (!trackPosture) {
          return null
        }
        const posture = foldablePosture.mode
        return {
          selected: display.target
        , singleTouch: requiresDisplayInput(display.target, initialPrimary)
        , projection: true as const
        , ...(posture ? {posture} : {})
        }
      }

      displaysCurrentFrame() {
        return !trackPosture || (!this.postureHeld && !this.awaitingProjection &&
          this.runningState === FrameProducer.STATE_STARTED &&
          this.banner?.display?.revision === display.target.revision)
      }

      updateProjection(width: number, height: number, revision?: string) {
        if (!Number.isSafeInteger(width) || width <= 0 ||
          !Number.isSafeInteger(height) || height <= 0 ||
          (revision && (!trackPosture || revision !== display.target.revision))) {
          return
        }
        if (this.frameConfig.virtualWidth !== width ||
            this.frameConfig.virtualHeight !== height) {
          log.info('Setting frame producer projection to %dx%d', width, height)
          this.frameConfig.virtualWidth = width
          this.frameConfig.virtualHeight = height
          this._configChanged()
        }
        if (revision) {
          this.finishProjectionWait(revision)
        }
      }

      nextFrame() {
        var frame = null
        var chunk

        if (this.parser) {
          while ((frame = this.parser.nextFrame()) === null) {
            chunk = this.socket!.stream.read()
            if (chunk) {
              this.parser.push(chunk)
            }
            else {
              this.readable = false
              break
            }
          }
        }

        return frame
      }

      needFrame() {
        this.needsReadable = true
        this._maybeEmitReadable()
      }

      _configChanged() {
        this.resetBannerRecovery()
        this.restart()
      }

      _socketEnded() {
        if (trackPosture && this.runningState === FrameProducer.STATE_STOPPING) {
          return
        }
        log.warn('Connection to minicap ended unexpectedly')
        if (!this.postureHeld && !this.awaitingProjection) {
          this.failCounter.inc()
        }
        this.restart()
      }

      _outputEnded() {
        if (trackPosture && this.runningState === FrameProducer.STATE_STOPPING) {
          return
        }
        log.warn('Shell keeping minicap running ended unexpectedly')
        if (!this.postureHeld && !this.awaitingProjection) {
          this.failCounter.inc()
        }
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
        this.runningDisplay = display.target
        const frameRate = options.screenFrameRate > 0 ? ` -r ${options.screenFrameRate}` : ''
        log.info('Launching screen service %s', this.grabber)
        return minicap.run(this.grabber,
          `-S${frameRate} -Q ${options.screenJpegQuality} -P ${this.frameConfig}`)
          .timeout(10000)
      }

      _readOutput(out: Duplex) {
        out.pipe(split()).on('data', function(this: FrameProducer, line: string) {
          var trimmed = line.toString().trim()

          if (trimmed === '') {
            return
          }

          if (/ERROR/.test(line)) {
            if ((trackPosture && this.runningState === FrameProducer.STATE_STOPPING) ||
                this.postureHeld || this.awaitingProjection) {
              log.warn('Minicap error during capture teardown or display preparation: "%s"', line)
              return
            }
            log.fatal('minicap error: "%s"', line)
            lifecycle.fatal()
            return
          }

          var match = /^PID: (\d+)$/.exec(line)
          if (match) {
            this.pid = Number(match[1])
            this.emit('pid', this.pid)
          }

          log.info('minicap says: "%s"', line)
        }.bind(this))
      }

      _waitForPid() {
        if (this.pid > 0) {
          return Promise.resolve(this.pid)
        }

        var pidListener: (pid: number) => void
        return new Promise<number>(function(this: FrameProducer, resolve: (pid: number) => void) {
            this.on('pid', pidListener = resolve)
          }.bind(this)).bind(this)
          .timeout(5000)
          .finally(function(this: FrameProducer) {
            this.removeListener('pid', pidListener)
          })
      }

      _connectService() {
        function tryConnect(times: number, delay: number): Promise<Duplex> {
          return adb.openLocal(options.serial, 'localabstract:minicap')
            .timeout(10000)
            .then(function(out) {
              return out
            })
            .catch(function(err) {
              if (/closed/.test(err.message) && times > 1) {
                return Promise.delay(delay)
                  .then(function() {
                    return tryConnect(times - 1, delay * 2)
                  })
              }
              return Promise.reject(err)
            })
        }
        log.info('Connecting to minicap service')
        return tryConnect(5, 100)
      }

      _stop(recoverable = false) {
        return this._disconnectService(this.socket).bind(this)
          .timeout(2000)
          .then(function(this: FrameProducer) {
            return this._stopService(this.output).timeout(10000)
          })
          .catch(function(this: FrameProducer, err) {
            if (recoverable) {
              log.warn('Failed to stop previous Foldable capture: %s', err.message)
            }
            else {
              this.emit('error', err)
            }
          })
          .finally(function(this: FrameProducer) {
            this.output = null
            this.socket = null
            this.pid = -1
            this.banner = null
            this.parser = null
            this.runningState = FrameProducer.STATE_STOPPED
            this.emit('stop')
          })
      }

      _disconnectService(socket: RiskyStream | null) {
        log.info('Disconnecting from minicap service')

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
        log.info('Stopping minicap service')

        if (!output || output.ended) {
          return Promise.resolve(true)
        }

        var pid = this.pid

        function kill(signal: 'SIGTERM' | 'SIGKILL') {
          if (pid <= 0) {
            return Promise.reject(new Error('Minicap service pid is unknown'))
          }

          var signum = {
            SIGTERM: -15
          , SIGKILL: -9
          }[signal]

          log.info('Sending %s to minicap', signal)
          return Promise.all([
              output!.waitForEnd()
            , adb.shell(options.serial, ['kill', signum, pid])
                .then(adb.util.readAll)
                .return(true)
            ])
            .timeout(2000)
        }

        function kindKill() {
          return kill('SIGTERM')
        }

        function forceKill() {
          return kill('SIGKILL')
        }

        function forceEnd() {
          log.info('Ending minicap I/O as a last resort')
          output!.end()
          return Promise.resolve(true)
        }

        return kindKill()
          .catch(Promise.TimeoutError, forceKill)
          .catch(forceEnd)
      }

      _readBanner(socket: Duplex) {
        log.info('Reading minicap banner')
        return bannerutil.read(socket).timeout(2000)
      }

      _readFrames(socket: Duplex) {
        this.needsReadable = true
        socket.on('readable', this.readableListener)

        // We may already have data pending. Let the user know they should
        // at least attempt to read frames now.
        this.readableListener()
      }

      _maybeEmitReadable() {
        if (this.readable && this.needsReadable) {
          this.needsReadable = false
          this.emit('readable')
        }
      }

      _readableListener() {
        this.readable = true
        this._maybeEmitReadable()
      }
    }

    function createServer() {
      log.info('Starting WebSocket server on port %d', screenOptions.publicPort)

      var wss = new WebSocketServer({
        port: screenOptions.publicPort
      , perMessageDeflate: false
      , maxPayload: 1024
      })

      var listeningListener: () => void, errorListener: (err: Error) => void
      return new Promise<typeof wss>(function(resolve, reject) {
          listeningListener = function() {
            return resolve(wss)
          }

          errorListener = function(err: Error) {
            return reject(err)
          }

          wss.on('listening', listeningListener)
          wss.on('error', errorListener)
        })
        .finally(function() {
          wss.removeListener('listening', listeningListener)
          wss.removeListener('error', errorListener)
        })
    }

    return createServer()
      .then(function(wss) {
        log.info('creating FrameProducer: %s', minicap.grabber)
        var frameProducer = new FrameProducer(
          new FrameConfig(display.target, display.target))
        var broadcastSet = frameProducer.broadcastSet = new BroadcastSet()
        let displayPoll: ReturnType<typeof setInterval> | undefined
        const apiUrl = options.screenVideoApiUrl
        const publicOrigin = options.screenVideoOrigin
        const video = !trackPosture && apiUrl && publicOrigin ? new AndroidVideoStream({
          delivery: options.screenVideoDelivery ?? 'realtime'
        , display: () => display.target
        , capture: (target, signal) => captureVideo(options, target, signal)
        , onError: error => log.warn('Android video capture failed: %s', error)
        }) : null
        if (video) {
          group.on('join', () => video.revoke())
          group.on('leave', () => video.revoke())
        }

        broadcastSet.on('nonempty', function() {
          if (trackPosture) {
            frameProducer.waitForProjection(display.target.revision)
            display.refresh()
            displayPoll = setInterval(() => display.refresh(), 2000)
          }
          frameProducer.start()
        })

        broadcastSet.on('empty', function() {
          clearInterval(displayPoll)
          frameProducer.stop()
        })

        broadcastSet.on('insert', function(id) {
          const client = broadcastSet.get(id)!
          client.onDisplays?.()
          // If two clients join a session in the middle, one of them
          // may not release the initial size because the projection
          // doesn't necessarily change, and the producer doesn't Getting
          // restarted. Therefore we have to call onStart() manually
          // if the producer is already up and running.
          switch (frameProducer.runningState) {
          case FrameProducer.STATE_STARTED:
            if (frameProducer.displaysCurrentFrame()) {
              client.onStart(frameProducer)
              if (!client.isSendingFrame?.()) {
                frameProducer.needFrame()
              }
            }
            break
          }
        })

        function notifyDisplays() {
          broadcastSet.values().forEach(client => client?.onDisplays?.())
        }
        display.on('change', target => {
          video?.restart()
          frameProducer.updateDisplay(target)
          notifyDisplays()
        })
        foldablePosture.on('change', notifyDisplays)

        frameProducer.on('start', function() {
          if (frameProducer.displaysCurrentFrame()) {
            broadcastSet.values().forEach(client => client?.onStart(frameProducer))
          }
        })

        frameProducer.on('readable', function() {
          let latestFrame: Buffer | null = null
          // Keep draining capture even when a viewer has a write pending.
          let frame = frameProducer.nextFrame()
          while (frame !== null) {
            latestFrame = frame
            frame = frameProducer.nextFrame()
          }
          if (latestFrame !== null && frameProducer.displaysCurrentFrame()) {
            const currentFrame = latestFrame
            broadcastSet.values().forEach(client => {
              client?.onFrame(currentFrame).catch(() => {})
            })
          }
          // Let minicap skip frames at the source while every viewer has a write pending.
          if (broadcastSet.count === 0 ||
              broadcastSet.values().some(client => !client?.isSendingFrame?.())) {
            frameProducer.needFrame()
          }
        })

        frameProducer.on('captureUnavailable', function() {
          broadcastSet.values().forEach(client => client?.onCaptureUnavailable?.())
        })

        frameProducer.on('error', function(err) {
          log.fatal('Frame producer had an error', err.stack)
          lifecycle.fatal()
        })

        wss.on('connection', function(ws, request) {
          handleScreenConnection(ws, broadcastSet, frameProducer, options.screenPingInterval,
            video && apiUrl && publicOrigin ? {
              stream: video
            , authorize: async signal => {
                if (request.headers.origin !== publicOrigin || !request.headers.cookie) {
                  return null
                }
                const owner = await group.get().catch(() => null)
                if (signal.aborted || !owner?.reservationId) {
                  return null
                }
                const {email, reservationId} = owner
                const authorized = () => group.isManualOwner(email, reservationId)
                return authorized() && await authorizeScreen(apiUrl, publicOrigin, options.serial,
                  owner, request.headers, 'control', signal) && authorized() ? authorized : null
              }
            } : undefined)
        })

        wss.on('error', function(err) {
          log.error('Screen WebSocket server error: %s', err.message)
        })

        const invalidatePostureRevision = () => {
          if (trackPosture) {
            display.invalidate()
          }
        }
        group.on('join', invalidatePostureRevision)
        group.on('leave', invalidatePostureRevision)

        async function prepareDisplay<T>(prepare: () => PromiseLike<T>) {
          if (display.isTransitioning) {
            throw new Error('A foldable display change is already in progress')
          }
          frameProducer.beginPostureTransition()
          display.beginTransition()
          try {
            return await prepare()
          }
          catch (error) {
            display.invalidate()
            throw error
          }
          finally {
            display.endTransition()
            frameProducer.endPostureTransition()
          }
        }

        if (trackPosture) {
          service.setRotationHandler((rotation, requester, reservationId) => {
            if (!requester || !reservationId || !group.isManualOwner(requester, reservationId) ||
              ![0, 90, 180, 270].includes(rotation)) {
              return
            }
            prepareDisplay(async() => {
              await foldablePosture.rotate(rotation, requester, reservationId)
              await display.refreshAfterTransition(geometry => geometry.rotation === rotation)
            }).catch(error => log.warn('Foldable rotation failed: %s', error))
          })
        }

        router.on(wire.FoldablePostureMessage, (channel, message) => {
          const reply = wireutil.reply(options.serial)
          const {mode, revision, requester} = message
          group.get().then(async({reservationId}) => {
            if (!trackPosture || !reservationId ||
              !group.isManualOwner(requester, reservationId) ||
              revision !== display.target.revision || !isFoldablePostureMode(mode)) {
              throw new Error('Foldable posture request no longer belongs to this session')
            }
            const id: string = reservationId
            const requestedMode: FoldablePostureMode = mode
            function refreshPanel({previous, committed}: PostureTransition, allowDoze: boolean) {
              return display.refreshAfterPosture(committed, allowDoze, previous !== committed)
            }
            async function applyPosture() {
              const transition = await foldablePosture.set(requestedMode, requester, id)
              try {
                return await refreshPanel(transition, requestedMode === 'sensor')
              }
              catch (error) {
                if (requestedMode !== 'sensor' && group.isManualOwner(requester, id)) {
                  try {
                    const restored = await foldablePosture.set('sensor', requester, id)
                    // The failed refresh kept the geometry from before the request.
                    await refreshPanel({...restored, previous: transition.previous}, true)
                  }
                  catch (restoreError) {
                    log.warn('Hinge restore after display timeout failed: %s', restoreError)
                  }
                }
                throw error
              }
            }
            const ready = await prepareDisplay(applyPosture)
            if (!group.isManualOwner(requester, reservationId)) {
              throw new Error('Foldable posture request no longer belongs to this session')
            }
            push.send([channel, reply.okay('success', {mode, revision: ready.revision})])
          }).catch(err => {
            push.send([channel, reply.fail(err.message)])
          })
        })

        lifecycle.observe(function() {
          clearInterval(displayPoll)
          video?.close()
          for (var client of wss.clients) {
            client.terminate()
          }
          wss.close()
        })

        lifecycle.observe(function() {
          frameProducer.stop()
        })

        return frameProducer
      })
  })
