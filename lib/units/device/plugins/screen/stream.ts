/**
* Copyright © 2022-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import http from 'http'
import util from 'util'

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
import {TimeoutError, delay, openWithTimeout, withTimeout} from '../../../../util/timeout.js'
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
import scrcpySyrup from '../../resources/scrcpy.js'
import sdkSyrup from '../../support/sdk.js'
import {H264Producer} from './h264/producer.js'
import {createH264Session, type H264Session} from './h264/session.js'
import {createH264Viewer} from './h264/viewer.js'
import {gateScreenSockets} from './access.js'
import {createDeviceAudio, type AudioCodec, type DeviceAudio} from './audio.js'

type SyrupValue<S> = S extends syrup.Syrup<infer T> ? T : never
type Adb = ReturnType<typeof import('../../../../util/adbutil.js').default>
type ScreenOptions = SyrupValue<typeof import('./options.js').default>

interface ScreenStreamOptions {
  serial: string
  screenGrabber: string
  screenFrameRate: number
  screenJpegQuality: number
  screenPingInterval: number
  screenCodec: string
  screenH264BitRate: number
  screenH264MaxFps: number
  screenH264KeyframeInterval: number
  deviceAudio?: boolean
  screenAccessApiUrl?: string | undefined
  screenAccessOrigin?: string | undefined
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
const maxFailedRecoveries = 3

// Kills captures (-S), but no screenshots (-s), and tells when none is left. Not pkill -9: on
// Android 12 it ignores the pattern and kills its own shell too. pgrep is missing from the
// SDK 21-22 toolbox (exit 127): scan /proc there. The bracket keeps the pattern from matching
// this script's own command line.
const killCaptures = "p=$(pgrep -f '[m]inicap.* -S'); if [ $? = 127 ]; then p=; " +
  'for d in /proc/[0-9]*; do case "$(cat $d/cmdline 2>/dev/null)" in ' +
  '*[m]inicap*-S*) p="$p ${d#/proc/}";; esac; done; fi; ' +
  'if [ "$p" ]; then kill -9 $p; else echo gone; fi'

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

export function handleScreenConnection(
  ws: WebSocket
, broadcastSet: BroadcastSet<ScreenClient>
, frameProducer: ScreenFrameProducer
, pingInterval: number
, h264?: H264Session
, audio?: DeviceAudio
) {
  var id = uuid.v4()
  var pingTimer: NodeJS.Timeout
  let pendingFrame: {data: Buffer; banner: unknown} | null = null
  let sendingFrame = false
  // set by `h264`, cleared by `jpeg` or when H.264 becomes unavailable
  let wantsH264 = false
  // the projection last asked for, replayed when switching streams
  let lastSize: {width: number; height: number; revision: string | undefined} | null = null
  // lastSize went to H.264 only: minicap still needs it when this client joins JPEG
  let jpegSizePending = false

  function cleanup() {
    pendingFrame = null
    clearInterval(pingTimer)
    broadcastSet.remove(id)
    h264?.set.remove(id)
    audio?.leave(id)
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

  function sendText(message: string) {
    send(message).catch(function(err) {
      log.warn('Failed to send "%s" to client "%s": %s', message.split(' ')[0], id, err.message)
    })
  }

  function joinJpeg() {
    broadcastSet.insert(id, {
      onStart: wsStartNotifier
    , onFrame: wsFrameNotifier
    , isSendingFrame: () => sendingFrame
    , onDisplays: wsDisplaysNotifier
    , onCaptureUnavailable: wsCaptureUnavailableNotifier
    })
    if (jpegSizePending && lastSize) {
      // Sizes sent while on H.264 never reached the JPEG projection.
      jpegSizePending = false
      frameProducer.updateProjection(lastSize.width, lastSize.height, lastSize.revision)
    }
  }

  function joinH264(session: H264Session) {
    if (session.set.get(id) || broadcastSet.get(id)) {
      return
    }
    if (!session.available()) {
      // became unavailable after `h264`: answer now rather than after a start attempt
      wantsH264 = false
      sendText('h264 unavailable')
      joinJpeg()
      return
    }
    const viewer = createH264Viewer({
      send: data => typeof data === 'string' ? send(data) : send(data, {binary: true})
    , bufferedAmount: () => ws.bufferedAmount ?? 0
    , requestKeyframe: () => session.requestKeyframe()
    })
    session.set.insert(id, {
      start: banner => sendText('start ' + banner)
    , header: json => viewer.header(json)
    , frame: (kind, data) => viewer.frame(kind, data)
    , unavailable: () => {
        // the session already dropped this viewer: move it to minicap here,
        // the browser only answers with `jpeg`
        wantsH264 = false
        sendText('h264 unavailable')
        joinJpeg()
      }
    , displays: wsDisplaysNotifier
    })
    // every way out (off, jpeg, close, unavailable) removes the viewer from the set
    const onRemove = (removed: string) => {
      if (removed === id) {
        session.set.off('remove', onRemove)
        viewer.dispose()
      }
    }
    session.set.on('remove', onRemove)
    if (lastSize && session.set.get(id)) {
      session.updateSize(lastSize.width, lastSize.height)
    }
  }

  function joinAudio(codec: AudioCodec) {
    audio?.join(id, {
      codec
    , start: started => sendText('audio ' + started)
    , packet: data => {
        send(data, {binary: true}).catch(() => {})
      }
    , unavailable: () => sendText('audio unavailable')
    })
  }

  if (audio?.available()) {
    sendText('audio available')
  }

  // Sending a ping message every now and then makes sure that
  // reverse proxies like nginx don't time out the connection [1].
  //
  // [1] http://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_read_timeout
  pingTimer = setInterval(wsPingNotifier, pingInterval)

  ws.on('message', function(data) {
    if (ws.readyState !== WebSocket.OPEN) {
      return
    }
    const text = String(data)
    switch (text) {
    case 'h264':
      // a preference given before `on`: ignored while on JPEG
      if (broadcastSet.get(id)) {
        return
      }
      if (h264?.available()) {
        wantsH264 = true
      }
      else {
        sendText('h264 unavailable')
      }
      return
    case 'h264 keyframe':
      if (h264?.set.get(id)) {
        h264.requestKeyframe()
      }
      return
    case 'jpeg':
      wantsH264 = false
      h264?.set.remove(id)
      return
    // The browser listens on a socket of its own, so that sound and screen do not delay each other
    case 'audio opus':
    case 'audio raw':
      joinAudio(text === 'audio raw' ? 'raw' : 'opus')
      return
    case 'audio ack':
      audio?.confirm(id)
      return
    }
    const match = /^(on|off|(size) (?:([a-z0-9-]{1,64}) )?(\d+)x(\d+))$/.exec(text)
    if (match) {
      switch (match[2] || match[1]) {
      case 'on':
        if (wantsH264 && h264) {
          joinH264(h264)
        }
        else {
          joinJpeg()
        }
        break
      case 'off':
        pendingFrame = null
        broadcastSet.remove(id)
        h264?.set.remove(id)
        // Keep pinging even when the screen is off.
        break
      case 'size': {
        const width = Number(match[4])
        const height = Number(match[5])
        lastSize = {width, height, revision: match[3]}
        if (h264?.set.get(id)) {
          jpegSizePending = true
          h264.updateSize(width, height)
        }
        else if (wantsH264 && h264 && !broadcastSet.get(id)) {
          // not joined yet: `on` passes it to H.264, or to minicap if that is refused
          jpegSizePending = true
        }
        else if (!match[3] || broadcastSet.get(id)) {
          jpegSizePending = false
          frameProducer.updateProjection(width, height, match[3])
        }
        break
      }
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
}

// Polls the display while either stream has viewers, so fold and rotation
// changes are seen whichever codec is in use.
export function watchDisplayWhileViewed(
  sets: Array<BroadcastSet<unknown>>, refresh: () => unknown
) {
  let poll: ReturnType<typeof setInterval> | null = null
  function viewersChanged() {
    const viewed = sets.some(set => set.count > 0)
    if (viewed && !poll) {
      refresh()
      poll = setInterval(refresh, 2000)
    }
    else if (!viewed && poll) {
      clearInterval(poll)
      poll = null
    }
  }
  for (const set of sets) {
    set.on('nonempty', viewersChanged)
    set.on('empty', viewersChanged)
  }
  viewersChanged()
  return function stop() {
    if (poll) {
      clearInterval(poll)
      poll = null
    }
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
  .dependency(scrcpySyrup)
  .dependency(sdkSyrup)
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
  , scrcpy: SyrupValue<typeof scrcpySyrup>
  , sdk: SyrupValue<typeof sdkSyrup>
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
      // Failed starts since a connection was reset, null when there is nothing to recover from
      private failedRecoveries: number | null = null
      private hasStarted = false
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
            let connectionLost = false
            let abandon: (err: Error) => void
            const lost = new Promise<never>((_resolve, reject) => {
              abandon = err => {
                connectionLost = true
                this.failedRecoveries ??= 0
                reject(err)
              }
            })
            lost.catch(() => {})
            this._startService()
              .then(out => {
                const output = new RiskyStream(out)
                  .on('unexpectedEnd', this._outputEnded.bind(this))
                out.on('error', err => {
                  log.warn('Shell keeping minicap running failed: %s', err.message)
                  // minicap itself may still be alive, so this does not count as ended
                  if (!output.expectingEnd && !output.ended) {
                    abandon(err)
                    output.emit('unexpectedEnd')
                  }
                })
                this.output = output
                return this._readOutput(output.stream)
              })
              .then(() => {
                return Promise.race([this._waitForPid(), lost])
              })
              .then(() => {
                return this._connectService()
              })
              .then(socket => {
                this.parser = new FrameParser()
                const connection = this.socket = new RiskyStream(socket)
                  .on('unexpectedEnd', this._socketEnded.bind(this))
                socket.on('error', err => {
                  log.warn('Connection to minicap failed: %s', err.message)
                  // A connection that was reset gets no 'end'
                  if (!connection.ended) {
                    if (!connection.expectingEnd) {
                      abandon(err)
                    }
                    connection.endListener()
                  }
                })
                return Promise.race([this._readBanner(socket), lost])
              })
              .then(banner => {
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
                this.failedRecoveries = null
                this.hasStarted = true
                this.emit('start')
                return this._readFrames(this.socket!.stream)
              })
              .catch(err => {
                if (!connectionLost && err.code === 'ECONNRESET') {
                  // Reset before the ADB server answered
                  connectionLost = true
                  this.failedRecoveries ??= 0
                  this._connectionLost('Connection to the ADB server was reset')
                }
                if (trackPosture && recovery !== this.bannerRecovery) {
                  this.runningState = FrameProducer.STATE_STOPPING
                  return this._stop(true)
                }
                const counted = connectionLost
                return this._stop().finally(() => {
                  if (!counted) {
                    this.failCounter.inc()
                    // Only auto may switch grabbers; an explicit choice is kept. One that worked
                    // before the connection was reset is not to blame.
                    if (options.screenGrabber === 'auto' && this.grabber === 'minicap-bin' &&
                        (this.failedRecoveries === null || !this.hasStarted)) {
                      log.warn('minicap-bin failed to start, falling back to minicap-apk')
                      this.grabber = 'minicap-apk'
                    }
                  }
                  if (!this.broadcastSet.count) {
                    this.failedRecoveries = null
                  }
                  if (this.failedRecoveries === null || this.failed) {
                    return
                  }
                  // The fail counter alone misses failures that take long
                  if (++this.failedRecoveries > maxFailedRecoveries) {
                    this._failLimitExceeded(maxFailedRecoveries, this.failCounter.time)
                  }
                  else if (!counted) {
                    this.start()
                  }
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
        case FrameProducer.STATE_STARTED:
          if (this.desiredState.next() === FrameProducer.STATE_STOPPED) {
            this.runningState = FrameProducer.STATE_STOPPING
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
        this._connectionLost('Connection to minicap ended unexpectedly')
      }

      _outputEnded() {
        this._connectionLost('Shell keeping minicap running ended unexpectedly')
      }

      _connectionLost(message: string) {
        if (trackPosture && this.runningState === FrameProducer.STATE_STOPPING) {
          return
        }
        log.warn(message)
        if (!this.postureHeld && !this.awaitingProjection) {
          this.failCounter.inc()
        }
        if (this.broadcastSet.count) {
          this.restart()
        }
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
        return openWithTimeout(minicap.run(this.grabber,
          `-S${frameRate} -Q ${options.screenJpegQuality} -P ${this.frameConfig}`), 10000)
          .catch(async err => {
            if (err instanceof adb.Parser.PrematureEOFError) {
              // Closed without an answer: lost, like after a reset
              Object.assign(err, {code: 'ECONNRESET'})
            }
            if (err.code === 'ECONNRESET' || err instanceof TimeoutError) {
              // The command can have arrived
              await this._killCaptures()
            }
            throw err
          })
      }

      // For a minicap that lost its shell and can not be stopped by its pid
      async _killCaptures() {
        log.info('Killing minicap by its name')
        const end = Date.now() + 5000
        for (let left; (left = end - Date.now()) > 0; await delay(100)) {
          const opening = adb.shell(options.serial, killCaptures)
          try {
            const out = await withTimeout(opening.then(adb.util.readAll), Math.min(left, 3000))
            if (out.toString().includes('gone')) {
              return
            }
          }
          catch (err) {
            log.warn('Unable to kill minicap: %s', (err as Error).message)
            // A late attempt must not hit the next minicap
            opening.then(late => late.destroy(), () => {})
          }
        }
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
          if (match && this.output?.stream === out) {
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
        return withTimeout(new Promise<number>(resolve => {
            this.on('pid', pidListener = resolve)
          }), 5000)
          .finally(() => {
            this.removeListener('pid', pidListener)
          })
      }

      _connectService() {
        function tryConnect(times: number, wait: number): Promise<Duplex> {
          return openWithTimeout(
            adb.openLocal(options.serial, 'localabstract:minicap'), 10000)
            .catch(function(err) {
              if (/closed/.test(err.message) && times > 1) {
                return delay(wait)
                  .then(function() {
                    return tryConnect(times - 1, wait * 2)
                  })
              }
              return Promise.reject(err)
            })
        }
        log.info('Connecting to minicap service')
        return tryConnect(5, 100)
      }

      _stop(recoverable = false) {
        return withTimeout(this._disconnectService(this.socket), 2000)
          .then(() => withTimeout(this._stopService(this.output), 10000))
          .catch(err => {
            if (recoverable) {
              log.warn('Failed to stop previous Foldable capture: %s', err.message)
            }
            else {
              this.emit('error', err)
            }
          })
          .finally(() => {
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

        if (!output) {
          return Promise.resolve()
        }

        var pid = this.pid

        // The end of the shell does not prove that minicap is gone: the ADB server may have closed
        // the connection, and Node 22 can report a reset as a normal end.
        if (output.ended || pid <= 0 && output.stream.destroyed) {
          return this._killCaptures()
        }

        // minicap may go on without its shell. The next one can not listen before this one is gone.
        async function waitForExit(signal: AbortSignal) {
          while (!signal.aborted) {
            const out = await adb.shell(options.serial, `[ -e /proc/${pid} ] || echo gone`)
              .then(adb.util.readAll)
            if (out.toString().includes('gone')) {
              return
            }
            await delay(100)
          }
        }

        function kill(signal: 'SIGTERM' | 'SIGKILL') {
          if (pid <= 0) {
            return Promise.reject(new Error('Minicap service pid is unknown'))
          }

          var signum = {
            SIGTERM: -15
          , SIGKILL: -9
          }[signal]

          log.info('Sending %s to minicap', signal)
          const givenUp = new AbortController()
          const killed = adb.shell(options.serial, ['kill', signum, pid])
            .then(adb.util.readAll)
          const reset = output!.stream.destroyed ||
            new Promise(resolve => output!.stream.once('error', resolve))
          // A shell connection that was reset gets no 'end'
          return withTimeout(Promise.all([Promise.race([output!.waitForEnd(), reset]), killed])
            .then(() => waitForExit(givenUp.signal)), 2000)
            .finally(() => givenUp.abort())
        }

        function kindKill() {
          return kill('SIGTERM')
        }

        function forceKill() {
          return kill('SIGKILL')
        }

        const forceEnd = () => {
          if (!output.stream.destroyed) {
            log.info('Ending minicap I/O as a last resort')
            output.end()
          }
          // The next minicap can not listen while this one does
          return this._killCaptures()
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
        log.info('Reading minicap banner')
        return bannerutil.read(socket)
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

      const server = http.createServer((_req, res) => {
        res.writeHead(426).end()
      })
      const wss = new WebSocketServer({noServer: true, perMessageDeflate: false})
      const {screenAccessApiUrl: apiUrl, screenAccessOrigin: origin} = options
      if (apiUrl && origin) {
        log.info('Screen viewers are authorized by %s for %s', apiUrl, origin)
        let owner: {email: string, reservationId?: string | null} | null = null
        const gate = gateScreenSockets(server, wss, {
          apiUrl, origin, serial: options.serial, owner: () => owner, log
        })
        group.on('join', joined => {
          owner = joined
          gate.revoke()
        })
        group.on('leave', () => {
          owner = null
          gate.revoke()
        })
      }
      else {
        server.on('upgrade', (req, socket, head) => {
          wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req))
        })
      }

      var listeningListener: () => void, errorListener: (err: Error) => void
      return new Promise<typeof wss>(function(resolve, reject) {
          listeningListener = function() {
            server.on('error', err => wss.emit('error', err))
            return resolve(wss)
          }

          errorListener = function(err: Error) {
            return reject(err)
          }

          server.on('listening', listeningListener)
          server.on('error', errorListener)
          server.listen(screenOptions.publicPort)
        })
        .finally(function() {
          server.removeListener('listening', listeningListener)
          server.removeListener('error', errorListener)
        })
        .then(() => Object.assign(wss, {httpServer: server}))
    }

    return createServer()
      .then(function(wss) {
        log.info('creating FrameProducer: %s', minicap.grabber)
        var frameProducer = new FrameProducer(
          new FrameConfig(display.target, display.target))
        var broadcastSet = frameProducer.broadcastSet = new BroadcastSet()
        const h264Producer = new H264Producer({
          adb
        , serial: options.serial
        , jar: scrcpy
        , sdk: sdk.level
        , bitRate: options.screenH264BitRate
        , maxFps: options.screenH264MaxFps
        , keyframeInterval: options.screenH264KeyframeInterval
        , log: logger.createLogger('device:plugins:screen:h264')
        })
        const h264 = createH264Session({
          producer: h264Producer
        , display
        , enabled: options.screenCodec !== 'jpeg'
        , log
        })

        const audio = createDeviceAudio({
          adb
        , serial: options.serial
        , jar: scrcpy
        , sdk: sdk.level
        , enabled: options.deviceAudio === true
        , log: logger.createLogger('device:plugins:screen:audio')
        })

        // Registered first: the projection wait must gate minicap's start.
        broadcastSet.on('nonempty', function() {
          if (trackPosture) {
            frameProducer.waitForProjection(display.target.revision)
          }
        })
        const stopDisplayPoll = trackPosture ?
          watchDisplayWhileViewed([broadcastSet, h264.set], () => display.refresh()) :
          () => {}

        broadcastSet.on('nonempty', function() {
          frameProducer.start()
        })

        broadcastSet.on('empty', function() {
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
          h264.set.values().forEach(client => client?.displays?.())
        }
        display.on('change', target => {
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
          // Viewers keep a frame that comes during a posture change: a still screen sends no other.
          if (latestFrame !== null) {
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

        wss.on('connection', function(ws) {
          handleScreenConnection(
            ws, broadcastSet, frameProducer, options.screenPingInterval, h264, audio)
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
          stopDisplayPoll()
          for (var client of wss.clients) {
            client.terminate()
          }
          wss.close()
          wss.httpServer.close()
        })

        lifecycle.observe(function() {
          frameProducer.stop()
          // returned so the shutdown waits for scrcpy-server to be killed
          return h264.stop().catch(err => log.warn('Unable to stop H.264 screen: %s', err))
        })

        lifecycle.observe(() => audio.stop())

        return Object.assign(frameProducer, {h264})
      })
  })
