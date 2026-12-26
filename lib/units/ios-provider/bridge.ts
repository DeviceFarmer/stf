import wire from '../../wire/index.js'
import wireutil from '../../wire/util.js'
import wirerouter from '../../wire/router.js'
import grouputil from '../../util/grouputil.js'
import {
  AutomationLease, iosAutomationCaptureTimeoutMs, iosScreenLifecycleCaptureTimeoutMs
, isAutomationLeaseTimeout
} from '../../util/automation-lease.js'
import {randomInt, randomUUID} from 'node:crypto'
import {TouchGesture} from '../../wire/touch-gesture.js'
import {OrderedReceiver} from '../../wire/ordered.js'
import type {IosDeviceState, PrototypeClient} from './client.js'
import type {IosOwner} from './access.js'
import {findCatalogDevice} from '../../util/device-catalog.js'
import {iosMajorVersion} from '../../util/ios-device-status.js'
import {CoreDeviceInput} from './coredevice-input.js'
import type {LogcatFilter} from '../../types/wire.js'

export interface BridgeOptions {
  serial: string
  name: string
  marketName: string
  screenUrl: string
  storageUrl: string
  groupTimeout: number
  autoScreenSleep?: boolean
}

interface Point {x: number, y: number}

interface LogStream {stop: AbortController, filters: LogcatFilter[]}

function isRotation(value: unknown): value is number {
  return value === 0 || value === 90 || value === 180 || value === 270
}

function uint(value: unknown) {
  return Math.min(0xffffffff, Math.max(0, Math.trunc(Number(value) || 0)))
}

const touchSequenceSize = 100
const iosSourceTimeoutMs = 400000
const longPressMs = 300
const screenSleepDelayMs = 30000
const screenLockRetryDelayMs = 60000
const screenLockMaxAttempts = 3
const screenLockRequestTimeoutMs = 50000

class ScreenWakeError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), {cause})
  }
}

export class IosBridge {
  readonly channel: string
  readonly solo = wireutil.makePrivateChannel()
  owner: IosOwner | null = null
  private automated = false
  // Random, like in the logcat plugin of Android devices
  private logSeq = randomInt(2 ** 31)
  private state: IosDeviceState | null = null
  private identity: InstanceType<typeof wire.DeviceIdentityMessage> | null = null
  private registered = false
  private rotation = 0
  private logs: LogStream | null = null
  private epoch = 0
  private activity = 0
  private timeout: number
  private readonly automationLease = new AutomationLease(() => {
    this.leave('automatic_timeout').catch(this.report)
  })
  private automationLeaseId: string | null = null
  private appiumHandoff: string | null = null
  private reservationQueue = Promise.resolve()
  private sleepOnRelease = false
  private sleepAt: number | null = null
  private lockAttempts = 0
  private idleLockAbort: AbortController | null = null
  private wakeRequired = true
  private queue = Promise.resolve()
  private touch: {sessionId: string, position: Point, pendingSeq: number | null} | null = null
  private wdaTouch: {from: Point, to: Point, started: number} | null = null
  private touchRejected = false
  private readonly gestures: TouchGesture
  private readonly nativeInput: CoreDeviceInput
  private lease = randomUUID()
  private installId: string | null = null
  private lastObservation: IosDeviceState | null = null
  private lastHealth = ''
  private ownerAbort = new AbortController()
  private readonly route: ReturnType<ReturnType<typeof wirerouter>['handler']>
  private readonly receiver: OrderedReceiver

  constructor(
    readonly options: BridgeOptions
  , readonly client: PrototypeClient
  , private readonly send: (channel: string, data: Buffer) => void
  , private readonly disconnect: () => void
  , private readonly report: (error: unknown) => void
  ) {
    this.nativeInput = new CoreDeviceInput(client)
    this.gestures = new TouchGesture(() => this.resetTouch(), {
      report: error => this.report(error), onFinish: () => this.resetTouch()
    })
    this.gestures.setOwner(null)
    this.channel = 'ios:' + options.serial
    this.timeout = options.groupTimeout
    const router = wirerouter()
      .on(wire.DeviceRegisteredMessage, (_channel, message) => {
        if (message.serial === options.serial && this.identity && !this.registered) {
          this.registered = true
          if (options.autoScreenSleep && !this.owner && this.sleepAt === null) {
            this.scheduleIdleLock()
          }
          this.broadcast(new wire.DeviceReadyMessage(options.serial, this.channel))
        }
      })
      .on(wire.ProbeMessage, () => {
        if (this.identity && this.registered) {
          this.broadcast(this.identity)
        }
      })
      .on(wire.GroupMessage, (channel, message) => {
        const managed = message.usage === 'automation' && Boolean(message.leaseId) &&
          channel !== this.channel
        const captureTimeout = message.screenLifecycle ? iosScreenLifecycleCaptureTimeoutMs :
          iosAutomationCaptureTimeoutMs
        // Count time spent behind an idle lock against the caller's capture deadline. API
        // reservations arrive as plain envelopes on the device channel, including manual ones,
        // and their caller gives up after the capture timeout.
        const deadline = options.autoScreenSleep &&
          (message.usage === 'automation' || String(channel) === this.channel) ?
          AbortSignal.timeout(captureTimeout - 2000) : undefined
        this.transaction(String(channel), async() => {
          await grouputil.match({serial: options.serial}, message.requirements)
          this.idleLockAbort?.abort()
          return this.changeReservation(async() => {
            await this.join(message.owner, message.timeout, message.usage, message.leaseId,
              message.screenLifecycle, deadline)
            return {owner: this.owner}
          })
        }, managed)
      })
      .on(wire.AutomationLeaseMessage, (channel, message) => {
        this.transaction(String(channel), async() => {
          if (message.serial !== options.serial || this.owner?.email !== message.owner.email ||
              !this.registered || this.automationLeaseId !== message.leaseId) {
            throw new Error('Stale automation lease')
          }
          if (message.action === 'renew') {
            return {expiresAt: this.automationLease.renew(
              message.owner.email, message.leaseId, message.timeout || 0
            )}
          }
          if (message.action === 'release') {
            await this.leave('automation_release')
            return null
          }
          throw new Error('Invalid automation lease action')
        })
      })
      .on(wire.AutoGroupMessage, (_channel, message) => {
        if (this.registered && !this.owner) {
          this.idleLockAbort?.abort()
          this.changeReservation(() => this.join(
            message.owner, message.timeout, message.usage
          )).catch(this.report)
        }
      })
      .on(wire.UngroupMessage, (channel, message) => {
        this.transaction(String(channel), async() => {
          await grouputil.match({serial: options.serial}, message.requirements)
          if (this.automationLeaseId) {
            throw new Error('Device has a coordinator lease')
          }
          if (message.reservationId && message.reservationId !== this.owner?.reservationId) {
            throw new Error('Device session changed')
          }
          await this.leave('ungroup_request')
        })
      })
      .on(wire.TouchDownMessage, (_channel, message) => {
        const sessionId = message.screenSessionId
        if (!this.isActiveScreen(sessionId)) {
          return
        }
        const arrived = performance.now()
        this.gestures.push(message.seq, () => {
          if (!this.isActiveScreen(sessionId)) {
            return
          }
          if (message.contact !== 0 || this.touch || this.wdaTouch) {
            this.rejectTouch()
          }
          else if (!this.touchRejected && this.point(message)) {
            if (sessionId === null) {
              const point = {x: message.x, y: message.y}
              this.wdaTouch = {from: point, to: point, started: arrived}
            }
            else {
              // A batch may include a second contact before its first Commit.
              this.touch = {sessionId, position: message
                , pendingSeq: (message.seq + 1) % touchSequenceSize}
            }
          }
        }, message.gestureId, message.reservationId, {type: 'down', contact: message.contact})
      })
      .on(wire.TouchMoveMessage, (_channel, message) => {
        const sessionId = message.screenSessionId
        if (!this.isActiveScreen(sessionId)) {
          return
        }
        this.gestures.push(message.seq, () => {
          if (sessionId === null) {
            if (this.wdaTouch && message.contact === 0 && this.point(message)) {
              this.wdaTouch.to = {x: message.x, y: message.y}
            }
            return
          }
          const touch = this.touch
          if (touch?.sessionId === sessionId &&
              message.contact === 0 && this.point(message)) {
            if (touch.pendingSeq === null) {
              touch.position = message
              this.nativeInput.send(sessionId, 'move', message)
            }
            else if (touch.pendingSeq === message.seq) {
              touch.position = message
              touch.pendingSeq = (message.seq + 1) % touchSequenceSize
            }
            else {
              this.rejectTouch()
            }
          }
        }, message.gestureId, message.reservationId, {type: 'move', contact: message.contact})
      })
      .on(wire.TouchUpMessage, (_channel, message) => {
        const sessionId = message.screenSessionId
        if (!this.isActiveScreen(sessionId)) {
          return
        }
        const arrived = performance.now()
        this.gestures.push(message.seq, () => {
          if (sessionId === null && message.contact === 0) {
            this.finishWdaTouch(arrived)
          }
          else if (this.touch?.sessionId === sessionId && message.contact === 0) {
            this.resetTouch()
          }
        }, message.gestureId, message.reservationId, {type: 'up', contact: message.contact})
      })
      .on(wire.GestureStartMessage, (_channel, message) => {
        if (this.isActiveScreen(message.screenSessionId)) {
          this.gestures.start(message.seq, message.gestureId, message.reservationId)
        }
      })
      .on(wire.TouchResetMessage, (_channel, message) => {
        if (!this.isActiveScreen(message.screenSessionId)) {
          return
        }
        if (message.gestureId && message.cancel !== false) {
          this.gestures.clear(message.gestureId, message.reservationId,
            message.cancelThrough === true)
        }
        else {
          this.gestures.push(message.seq, () => this.resetTouch(),
            message.gestureId, message.reservationId, {type: 'reset'})
        }
      })
      .on(wire.TouchCommitMessage, (_channel, message) => {
        const sessionId = message.screenSessionId
        if (!this.isActiveScreen(sessionId)) {
          return
        }
        this.gestures.push(message.seq, () => {
          const touch = this.touch
          if (touch?.sessionId === sessionId && touch.pendingSeq !== null) {
            if (touch.pendingSeq === message.seq) {
              touch.pendingSeq = null
              this.nativeInput.send(sessionId, 'down', touch.position)
            }
            else {
              // A recovered gap in the first batch may have hidden another contact.
              this.rejectTouch()
            }
          }
        }, message.gestureId, message.reservationId, {type: 'commit'})
      })
      .on(wire.GestureStopMessage, (_channel, message) => {
        if (this.isActiveScreen(message.screenSessionId)) {
          this.gestures.stop(message.seq, message.gestureId, message.reservationId)
        }
      })
      .on(wire.TypeMessage, (_channel, message) => {
        if (this.acceptsInput(message.reservationId)) {
          this.command('/text', {text: message.text})
        }
      })
      .on(wire.PasteMessage, (channel, message) => {
        this.command('/text', {text: message.text}, String(channel))
      })
      .on(wire.KeyDownMessage, () => null)
      .on(wire.KeyUpMessage, (_channel, message) => this.key(message.key))
      .on(wire.KeyPressMessage, (_channel, message) => {
        if (this.acceptsInput(message.reservationId)) {
          this.key(message.key)
        }
      })
      .on(wire.InstallMessage, (channel, message) => {
        const epoch = this.epoch
        const lease = this.lease
        this.transaction(String(channel), () => this.enqueue(epoch, async() => {
          const artifact = /^\/s\/blob\/([a-f0-9-]{36})\/([a-f0-9]{32})$/i.exec(message.href)
          if (!artifact || !message.requestId || !this.state?.instance) {
            throw new Error('IOS_INSTALL_INVALID_REQUEST')
          }
          // Keep the acknowledgement alive so a job accepted during release can
          // still be cancelled by its ID below.
          const job = await (await this.client.request('/installations/start', {
            id: message.requestId, lease, artifact: {id: artifact[1], name: artifact[2]}
          , launch: message.launch, instance: this.state.instance, generation: this.state.generation
          })).json() as {id: string, settled: boolean}
          if (epoch !== this.epoch || lease !== this.lease || !this.owner) {
            await this.client.request('/installations/cancel', {id: job.id, lease})
            throw new Error('IOS_INSTALL_INTERRUPTED')
          }
          this.installId = job.settled ? null : job.id
          return job
        }))
      })
      .on(wire.RotateMessage, (_channel, message) => {
        if (![0, 90, 180, 270].includes(message.rotation)) {
          return
        }
        this.enqueue(this.epoch, async signal => {
          const result = await (await this.ownedRequest('/rotate', {rotation: message.rotation}
            , signal, 30000)).json() as {rotation?: unknown}
          this.publishRotation(result.rotation)
        }).catch(this.report)
      })
      .on(wire.IosShakeMessage, channel => {
        const epoch = this.epoch
        this.transaction(String(channel), () => this.enqueue(epoch, async signal => {
          await this.ownedRequest('/shake', {}, signal, 60000)
        }))
      })
      .on(wire.IosUnlockMessage, channel => {
        this.transaction(String(channel), () => this.enqueue(this.epoch, async signal => {
          const result = await (await this.ownedRequest('/unlock', {}, signal)).json() as {
            locked: boolean
          }
          signal.throwIfAborted()
          this.wakeRequired = result.locked !== false
          return result
        }, true))
      })
      .on(wire.IosLockMessage, channel => {
        this.transaction(String(channel), () => this.enqueue(this.epoch, async signal => {
          this.wakeRequired = true
          return (await this.ownedRequest('/lock', {}, signal, 60000)).json()
        }, true))
      })
      .on(wire.IosPowerMessage, (channel, message) => {
        this.transaction(String(channel), () => this.enqueue(this.epoch, async signal => {
          if (!['reboot', 'shutdown'].includes(message.action)) {
            throw new Error('IOS_POWER_INVALID_ACTION')
          }
          return (await this.ownedRequest('/power', {action: message.action}, signal, 20000)).json()
        }, true))
      })
      .on(wire.IosSourceMessage, channel => {
        const epoch = this.epoch
        const signal = this.ownerAbort.signal
        // Kept off the command queue: the first source can wait minutes for WebDriverAgent.
        this.transaction(String(channel), async() => {
          const response = await this.ownedRequest('/source', {}, signal, iosSourceTimeoutMs)
          const body = await response.json() as {source?: unknown}
          if (epoch !== this.epoch) {
            throw new Error('Device session changed')
          }
          if (typeof body.source !== 'string') {
            throw new Error('IOS_SOURCE_UNAVAILABLE')
          }
          return {source: body.source}
        })
      })
      .on(wire.IosInstallStatusMessage, (channel, message) => {
        this.installationCommand(String(channel), '/installations/status', message.id || undefined)
      })
      .on(wire.IosInstallCancelMessage, (channel, message) => {
        this.installationCommand(String(channel), '/installations/cancel', message.id)
      })
      .on(wire.ScreenCaptureMessage, channel => {
        const epoch = this.epoch
        this.transaction(String(channel), () => this.enqueue(epoch, async signal => {
          const image = await this.ownedRequest('/screenshot', undefined, signal)
          const bytes = await image.arrayBuffer()
          const form = new FormData()
          form.append('file', new Blob([bytes], {
            type: image.headers.get('content-type') || 'image/png'
          }), 'ios-screenshot.png')
          const response = await fetch(new URL('/s/upload/image', options.storageUrl), {
            method: 'POST', body: form
          , signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error'
          })
          if (response.status !== 201) {
            await response.body?.cancel()
            throw new Error('Screenshot storage unavailable')
          }
          const body = await response.json() as {resources: {file: unknown}}
          return body.resources.file
        }, true))
      })
      .on(wire.LogcatStartMessage, (channel, message) => {
        const epoch = this.epoch
        this.transaction(String(channel), () => this.enqueue(epoch, async signal => {
          this.stopLogs()
          const logs: LogStream = {stop: new AbortController(), filters: message.filters || []}
          this.logs = logs
          const connecting = setTimeout(() => logs.stop.abort(), 15000)
          try {
            const response = await this.client.request('/logs', undefined
            , AbortSignal.any([signal, logs.stop.signal]))
            this.pumpLogs(response, logs, this.owner!.group).catch(this.report)
          }
          catch (error) {
            if (this.logs === logs) {
              this.logs = null
            }
            throw error
          }
          finally {
            clearTimeout(connecting)
          }
        }, true))
      })
      .on(wire.LogcatApplyFiltersMessage, (channel, message) => {
        this.transaction(String(channel), async() => {
          if (!this.logs) {
            throw new Error('Logcat is not running')
          }
          this.logs.filters = message.filters || []
        })
      })
      .on(wire.LogcatStopMessage, channel => {
        this.transaction(String(channel), async() => this.stopLogs())
      })
    this.route = router.handler()
    this.receiver = new OrderedReceiver((channel, data) => {
      try {
        this.run(String(channel), data)
      }
      catch (error) {
        this.report(error)
      }
    }, {
      refuse: replyChannel => this.send(replyChannel,
        wireutil.reply(options.serial).fail('Device session changed'))
    })
  }

  private stopLogs() {
    this.logs?.stop.abort()
    this.logs = null
  }

  private async pumpLogs(response: Response, logs: LogStream, group: string) {
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for await (const chunk of response.body!) {
        buffer += decoder.decode(chunk, {stream: true})
        const lines = buffer.split('\n')
        buffer = lines.pop()!
        for (const line of lines) {
          this.publishLog(line, logs, group)
        }
      }
    }
    catch (error) {
      if (!logs.stop.signal.aborted) {
        throw error
      }
    }
    finally {
      if (this.logs === logs) {
        this.logs = null
      }
    }
  }

  private publishLog(line: string, logs: LogStream, group: string) {
    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(line) as Record<string, unknown>
    }
    catch {
      return
    }
    const priority = uint(entry.priority)
    const tag = String(entry.tag ?? '')
    if (logs.filters.length && !logs.filters.some(filter =>
      (filter.tag === '*' || filter.tag === tag) && priority >= filter.priority)) {
      return
    }
    this.send(group, wireutil.envelope(new wire.DeviceLogcatEntryMessage(
      this.options.serial, Number(entry.date) || Date.now() / 1000, uint(entry.pid), uint(entry.tid)
    , priority, tag, String(entry.message ?? ''), this.logSeq++
    )))
  }

  private point(point: Point) {
    return [point.x, point.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)
  }

  private isActiveScreen(sessionId: string | null) {
    return sessionId === null ? this.screenMode() === 'wda' : sessionId === this.nativeInput.active
  }

  private installationCommand(channel: string, path: string, id?: string) {
    const epoch = this.epoch
    const lease = this.lease
    this.transaction(channel, () => this.enqueue(epoch, async signal => {
      const response = await this.ownedRequest(path, {lease, ...(id ? {id} : {})}, signal)
      const job = await response.json() as {id: string, settled: boolean} | null
      if (epoch !== this.epoch || lease !== this.lease) {
        throw new Error('IOS_INSTALL_INTERRUPTED')
      }
      this.installId = job && !job.settled ? job.id : null
      return job
    }, true))
  }

  private resetTouch() {
    const touch = this.touch
    this.touch = null
    this.wdaTouch = null
    this.touchRejected = false
    if (touch && touch.pendingSeq === null) {
      this.nativeInput.send(touch.sessionId, 'up', touch.position)
    }
  }

  private rejectTouch() {
    this.resetTouch()
    this.touchRejected = true
  }

  private finishWdaTouch(arrived: number) {
    const touch = this.wdaTouch
    this.wdaTouch = null
    if (!touch || this.touchRejected || this.screenMode() !== 'wda') {
      return
    }
    const {from, to, started} = touch
    const held = arrived - started
    const still = Math.hypot(to.x - from.x, to.y - from.y) < 0.005
    if (!still && arrived < started) {
      // Reordering cannot recover a hold time when Up arrived before Down.
      this.report(new Error('Touch swipe duration is unknown; retry the gesture'))
      return
    }
    // A still press held past the threshold is a long press: a swipe that ends where it starts.
    const tap = still && held < longPressMs
    this.enqueue(this.epoch, async signal => {
      if (this.screenMode() === 'wda') {
        const body = tap ? to : {from, to: still ? from : to
          , durationMs: Math.max(50, Math.min(5000, Math.round(held)))}
        await this.ownedRequest(tap ? '/tap' : '/swipe', body, signal)
      }
    }, true).catch(this.report)
  }

  screenMode(): 'control' | 'wda' | 'automation' | 'unsupported' | 'unavailable' {
    if (this.automated) {
      return 'automation'
    }
    const device = this.lastObservation
    const major = iosMajorVersion(device?.info?.ProductVersion)
    const mjpeg = device?.screen === 'mjpeg' || major !== null && major < 27
    if (!device || major === null ||
        (major >= 27 && !device.coreDevice && device.screen !== 'mjpeg')) {
      return 'unsupported'
    }
    if (!this.owner || !this.registered || device.state !== 'ready' ||
        (!mjpeg && device.ios?.locked !== false)) {
      return 'unavailable'
    }
    return mjpeg ? 'wda' : 'control'
  }

  connectCoreDeviceInput(
    sessionId: string, signal: AbortSignal, fail: (error: unknown) => void
  ) {
    if (this.screenMode() !== 'control' || signal.aborted || this.nativeInput.active) {
      return undefined
    }
    const active = AbortSignal.any([signal, this.ownerAbort.signal])
    this.gestures.clear()
    const disconnect = this.nativeInput.connect(sessionId, active, fail)
    return () => {
      const current = this.nativeInput.active
      disconnect()
      if (current === null || current === sessionId) {
        this.gestures.clear()
      }
    }
  }

  // Input that names its reservation is only for that one
  private acceptsInput(reservationId?: string | null) {
    return !reservationId || reservationId === this.owner?.reservationId
  }

  private key(key: string) {
    if (key === 'home') {
      this.command('/home', {})
    }
    else if (key === 'del' || key === 'enter') {
      this.command('/text', {text: key === 'del' ? '\b' : '\n'})
    }
  }

  private command(path: string, body: unknown, replyChannel?: string) {
    const operation = () => this.enqueue(this.epoch, async signal => {
      await this.ownedRequest(path, body, signal)
    }, path === '/home' || path === '/text')
    if (replyChannel) {
      this.transaction(replyChannel, operation)
    }
    else {
      operation().catch(this.report)
    }
  }

  private ownedRequest(path: string, body: unknown, signal: AbortSignal, timeout = 15000) {
    return this.client.request(path, body, AbortSignal.any([signal, AbortSignal.timeout(timeout)]))
  }

  private enqueue<T>(
    epoch: number, operation: (signal: AbortSignal) => Promise<T>, allowLocked = false
  ): Promise<T> {
    const signal = this.ownerAbort.signal
    const result = this.queue.then(async() => {
      signal.throwIfAborted()
      if (!this.owner || epoch !== this.epoch) {
        throw new Error('Device session ended')
      }
      const current = await this.client.device()
      if (current.udid !== this.options.serial || current.state !== 'ready' ||
          (!allowLocked && current.ios?.locked) ||
          current.generation !== this.state?.generation || epoch !== this.epoch || !this.owner) {
        throw new Error('Device session changed')
      }
      if (current.instance !== this.state?.instance) {
        throw new Error('Device session changed')
      }
      signal.throwIfAborted()
      const value = await operation(signal)
      signal.throwIfAborted()
      return value
    })
    this.queue = result.then(() => {}, () => {})
    return result
  }

  private transaction(channel: string, operation: () => Promise<unknown>, managedCapture = false) {
    const reply = wireutil.reply(this.options.serial)
    operation().then(
      body => this.send(channel, reply.okay('success', body))
    , error => this.send(channel, reply.fail(managedCapture && error instanceof ScreenWakeError ?
      'ios_screen_wake_failed' : (error as Error).message))
    )
  }

  private changeReservation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.reservationQueue.then(operation)
    this.reservationQueue = result.then(() => {}, () => {})
    return result
  }

  private assertReadyForReservation(epoch: number, current: IosDeviceState) {
    if (!this.registered || epoch !== this.epoch || this.owner ||
        current.udid !== this.options.serial || current.state !== 'ready' ||
        current.generation !== this.state?.generation ||
        current.instance !== this.state?.instance) {
      throw new Error('Device session changed')
    }
  }

  private async wakeScreen(epoch: number, deadline?: AbortSignal) {
    // Let aborted commands from the previous owner settle before checking the screen.
    await this.queue
    const timeout = AbortSignal.timeout(15000)
    const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout
    const current = await this.client.device(signal)
    this.assertReadyForReservation(epoch, current)
    if (this.wakeRequired || current.ios?.locked !== false) {
      const response = await this.client.request('/unlock', {}, signal)
      const result = await response.json() as {locked?: boolean}
      if (result.locked !== false) {
        throw new Error('iPhone requires a physical unlock')
      }
      this.assertReadyForReservation(epoch, await this.client.device(signal))
      this.wakeRequired = false
    }
  }

  private scheduleIdleLock() {
    this.lockAttempts = 0
    this.sleepAt = Date.now() + screenSleepDelayMs
  }

  private sleepIfIdle() {
    if (this.sleepAt === null || Date.now() < this.sleepAt || this.idleLockAbort) {
      return
    }
    const epoch = this.epoch
    const controller = new AbortController()
    this.idleLockAbort = controller
    // Keep polling and sending heartbeats while the lock operation holds the reservation queue.
    this.changeReservation(async() => {
      let locked = false
      try {
        if (controller.signal.aborted || !this.registered || this.owner || this.appiumHandoff ||
            epoch !== this.epoch) {
          return
        }
        const checkSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
        this.assertReadyForReservation(epoch, await this.client.device(checkSignal))
        // The phone may have locked even if the response is lost.
        this.wakeRequired = true
        const lockSignal = AbortSignal.any([controller.signal,
          AbortSignal.timeout(screenLockRequestTimeoutMs)])
        const response = await this.client.request('/lock', {}, lockSignal)
        const result = await response.json() as {locked?: boolean}
        if (result.locked !== true) {
          throw new Error('iPhone screen did not lock')
        }
        locked = true
      }
      finally {
        if (!controller.signal.aborted && epoch === this.epoch && !this.appiumHandoff) {
          this.lockAttempts = locked ? 0 : this.lockAttempts + 1
          this.sleepAt = locked || this.lockAttempts >= screenLockMaxAttempts ? null :
            Date.now() + screenLockRetryDelayMs
        }
        this.idleLockAbort = null
      }
    }).catch(error => {
      if (!controller.signal.aborted) {
        this.report(error)
      }
    })
  }

  private async setAppiumMode(active: boolean, lease: string, deadline?: AbortSignal) {
    const timeout = AbortSignal.timeout(35000)
    const signal = deadline ? AbortSignal.any([timeout, deadline]) : timeout
    const response = await this.client.request('/automation', {active, lease}, signal)
    await response.body?.cancel()
    if (!active && this.appiumHandoff === lease) {
      this.appiumHandoff = null
    }
  }

  private async join(
    owner: IosOwner, timeout?: number | null, usage?: string | null, leaseId?: string | null,
    screenLifecycle?: boolean | null, deadline?: AbortSignal
  ) {
    deadline?.throwIfAborted()
    if (!this.registered) {
      throw new Error('Device not ready')
    }
    if (this.owner && (this.owner.email !== owner.email || leaseId)) {
      throw new Error('Device already owned')
    }
    if (!this.owner) {
      const epoch = this.epoch
      const automated = usage === 'automation'
      const automationLeaseId = automated ? leaseId || null : null
      const leaseTimeout = timeout ?? this.options.groupTimeout * 1000
      if (automationLeaseId && !isAutomationLeaseTimeout(leaseTimeout)) {
        throw new Error('Invalid automation lease timeout')
      }
      if (this.appiumHandoff) {
        await this.setAppiumMode(false, this.appiumHandoff, deadline)
      }
      if (this.options.autoScreenSleep) {
        try {
          await this.wakeScreen(epoch, deadline)
        }
        catch (error) {
          throw new ScreenWakeError(error)
        }
      }
      const reservationId = randomUUID()
      if (automated) {
        this.appiumHandoff = reservationId
        await this.setAppiumMode(true, reservationId, deadline)
      }
      deadline?.throwIfAborted()
      if (!this.registered || this.epoch !== epoch) {
        if (automated) {
          await this.setAppiumMode(false, reservationId)
        }
        throw new Error('Device session changed')
      }
      if (automationLeaseId) {
        this.automationLease.start(owner.email, automationLeaseId, leaseTimeout)
      }
      this.automationLeaseId = automationLeaseId
      this.ownerAbort = new AbortController()
      this.owner = {...owner, reservationId}
      this.sleepAt = null
      this.lockAttempts = 0
      this.automated = automated
      // An unmarked automation capture may be holding the device for WDA maintenance.
      this.sleepOnRelease = Boolean(this.options.autoScreenSleep && (!automated || screenLifecycle))
      this.gestures.setOwner(this.owner.reservationId!)
      this.lease = randomUUID()
      this.epoch++
      this.receiver.endSession()
      // GroupMessage/API timeouts are milliseconds; the CLI fallback is seconds.
      this.timeout = Math.min(3600, Math.max(10,
        timeout ? timeout / 1000 : this.options.groupTimeout))
      this.broadcast(new wire.JoinGroupMessage(
        this.options.serial, this.owner, usage, leaseId, timeout || null
      ))
    }
    this.keepalive()
  }

  async leave(reason: string): Promise<void> {
    const owner = this.owner
    if (reason !== 'device_absent' && owner?.reservationId && this.automationLeaseId) {
      await this.changeReservation(async() => {
        if (this.owner === owner) {
          // Keep the reservation fenced until the runtime hands WDA back.
          await this.setAppiumMode(false, owner.reservationId!)
          if (this.owner === owner) {
            this.leaveNow(reason)
          }
        }
      })
      return
    }
    await this.leaveNow(reason)
  }

  private leaveNow(reason: string) {
    this.ownerAbort.abort()
    this.stopLogs()
    const owner = this.owner
    const automationLeaseId = reason === 'device_absent' ? null : this.automationLeaseId
    const id = this.installId
    const lease = this.lease
    this.installId = null
    if (id) {
      this.client.request('/installations/cancel', {id, lease}).catch(this.report)
    }
    this.automationLease.clear()
    this.automationLeaseId = null
    this.owner = null
    this.automated = false
    if (owner && this.sleepOnRelease && reason !== 'device_absent') {
      this.scheduleIdleLock()
    }
    this.sleepOnRelease = false
    this.epoch++
    this.receiver.endSession()
    this.gestures.setOwner(null)
    this.disconnect()
    if (owner?.reservationId && this.appiumHandoff === owner.reservationId &&
        reason !== 'device_absent') {
      return this.changeReservation(async() => {
        await this.setAppiumMode(false, owner.reservationId!).catch(this.report)
        this.broadcast(new wire.LeaveGroupMessage(
          this.options.serial, owner, reason, automationLeaseId
        ))
      })
    }
    if (owner) {
      this.broadcast(new wire.LeaveGroupMessage(
        this.options.serial, owner, reason, automationLeaseId
      ))
    }
  }

  keepalive() {
    this.activity = Date.now()
  }

  private broadcast(message: wireutil.Message) {
    this.send(wireutil.global, wireutil.envelope(message))
  }

  handle(channel: string, data: Buffer) {
    // ZeroMQ subscriptions are prefixes. Never accept an extended or user-group topic.
    if (channel === this.channel || channel === this.solo) {
      this.receiver.receive(channel, data)
    }
  }

  private run(channel: string, data: Buffer) {
    const envelope = wire.Envelope.decode(data)
    // The provider channel is public metadata; it only accepts registration acknowledgements.
    if (channel === this.solo && envelope.type !== wire.DeviceRegisteredMessage.$code) {
      return
    }
    const setup = [wire.ProbeMessage.$code, wire.DeviceRegisteredMessage.$code
      , wire.GroupMessage.$code, wire.AutoGroupMessage.$code, wire.AutomationLeaseMessage.$code]
    if (!setup.includes(envelope.type) && (!this.owner || !this.registered)) {
      return
    }
    const supported = [
      ...setup, wire.UngroupMessage.$code, wire.TouchDownMessage.$code, wire.TouchMoveMessage.$code
    , wire.TouchUpMessage.$code, wire.TouchCommitMessage.$code, wire.TouchResetMessage.$code
    , wire.GestureStartMessage.$code, wire.GestureStopMessage.$code, wire.KeyDownMessage.$code
    , wire.KeyUpMessage.$code, wire.KeyPressMessage.$code, wire.TypeMessage.$code
    , wire.PasteMessage.$code, wire.ScreenCaptureMessage.$code
    , wire.InstallMessage.$code, wire.IosInstallStatusMessage.$code
    , wire.IosInstallCancelMessage.$code
    , wire.IosShakeMessage.$code, wire.RotateMessage.$code
    , wire.IosUnlockMessage.$code, wire.IosLockMessage.$code, wire.IosPowerMessage.$code
    , wire.LogcatStartMessage.$code, wire.LogcatApplyFiltersMessage.$code
    , wire.LogcatStopMessage.$code, wire.IosSourceMessage.$code
    ]
    if (!supported.includes(envelope.type)) {
      if (envelope.channel) {
        this.send(envelope.channel, wireutil.reply(this.options.serial).fail('Unsupported on iOS'))
      }
      return
    }
    this.keepalive()
    this.route(channel, data)
  }

  async poll() {
    try {
      const state = await this.client.device()
      if (state.udid !== this.options.serial) {
        throw new Error('iOS backend selected a different phone')
      }
      this.lastObservation = state
      if (state.state !== 'ready') {
        this.absent()
        this.publishHealth(state)
        return
      }
      if (this.state?.generation !== state.generation || this.state?.instance !== state.instance) {
        this.absent()
      }
      const orphanedHandoff = state.automationLease || this.appiumHandoff
      if (orphanedHandoff && !this.owner) {
        await this.changeReservation(async() => {
          if (!this.owner) {
            await this.setAppiumMode(false, orphanedHandoff)
          }
        })
        return
      }
      if (!this.identity) {
        const image = Buffer.from(await (await this.client.request('/screenshot')).arrayBuffer())
        if (image.length < 24 || image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
          throw new Error('Configure PNG screenshots in WDA to identify the display')
        }
        const info = state.info || {}
        const model = info.ProductType || 'iPhone'
        const catalog = findCatalogDevice({platform: 'ios', manufacturer: 'Apple', model})
        // The screenshot is upright, while the display record keeps the portrait panel size.
        const [width, height] = [image.readUInt32BE(16), image.readUInt32BE(20)]
        this.rotation = isRotation(state.rotation) ? state.rotation : 0
        this.identity = new wire.DeviceIdentityMessage({
          serial: this.options.serial, platform: 'iOS', manufacturer: 'Apple'
        , model, version: info.ProductVersion || 'unknown'
        , abi: 'arm64', sdk: info.ProductVersion || 'unknown'
        , marketName: this.options.marketName || catalog?.name || model
        , display: new wire.DeviceDisplayMessage({
            id: 0, width: Math.min(width, height), height: Math.max(width, height)
          , rotation: this.rotation
          , xdpi: 0, ydpi: 0, fps: 0, density: 1, secure: true, url: this.options.screenUrl
          })
        , phone: new wire.DevicePhoneMessage({})
        })
        this.state = state
      }
      if (!this.registered) {
        this.broadcast(new wire.DeviceIntroductionMessage(
          this.options.serial, wire.DeviceStatus.ONLINE
        , new wire.ProviderMessage(this.solo, this.options.name), Date.now()
        ))
      }
      else {
        this.broadcast(new wire.DeviceHeartbeatMessage(this.options.serial))
        this.publishRotation(state.rotation)
      }
      this.publishHealth(state)
      this.sleepIfIdle()
      if (this.owner && !this.automationLeaseId &&
          Date.now() - this.activity > this.timeout * 1000) {
        await this.leave('automatic_timeout')
      }
      if (this.owner && this.installId) {
        const epoch = this.epoch
        try {
          const job = await (await this.client.request('/installations/keepalive', {
            lease: this.lease, id: this.installId
          })).json() as {settled: boolean}
          if (epoch === this.epoch && job.settled) {
            this.installId = null
          }
        }
        catch (error) {
          this.report(error)
        }
      }
    }
    catch (error) {
      this.absent()
      if (this.lastObservation?.ios) {
        this.publishHealth({...this.lastObservation, ios: {...this.lastObservation.ios
          , reason: 'provider_unavailable', updatedAt: new Date().toISOString()}})
      }
      this.report(error)
    }
  }

  private publishRotation(rotation: unknown) {
    if (!this.registered || !isRotation(rotation) || rotation === this.rotation) {
      return
    }
    this.rotation = rotation
    // A probe rebroadcasts the identity, so it has to carry the current rotation too.
    if (this.identity?.display) {
      this.identity.display.rotation = rotation
    }
    this.broadcast(new wire.RotationEvent(this.options.serial, rotation))
  }

  private publishHealth(state: IosDeviceState) {
    if (!state.ios) {
      return
    }
    const screenLockFailed = state.state === 'ready' && state.ios.locked !== true &&
      this.lockAttempts >= screenLockMaxAttempts
    const status = screenLockFailed ? {...state.ios, reason: 'screen_lock_failed'} : state.ios
    const {updatedAt: _updatedAt, ...health} = status
    const comparable = JSON.stringify(health)
    if (comparable !== this.lastHealth) {
      this.broadcast(new wire.DevicePropertiesMessage(this.options.serial, [
        new wire.DeviceProperty('stf.ios.status', JSON.stringify(status))
      ]))
      this.lastHealth = comparable
    }
  }

  absent() {
    this.sleepAt = null
    this.lockAttempts = 0
    this.idleLockAbort?.abort()
    // WDA can report an unlocked cached state after restarting on an asleep iPhone.
    this.wakeRequired = true
    this.leaveNow('device_absent')
    if (this.identity) {
      this.broadcast(new wire.DeviceAbsentMessage(this.options.serial))
    }
    this.registered = false
    this.identity = null
    this.state = null
  }
}
