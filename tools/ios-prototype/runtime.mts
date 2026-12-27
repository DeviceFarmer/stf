import {setTimeout as delay} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'

import {iosMajorVersion, iosUsesWdaScreen} from '../../lib/util/ios-device-status.ts'
import {ManagedProcess, runCommand, runJson} from './process.mts'
import {WdaClient, WdaError} from './wda.mts'
import {runPowerCommand} from './power.mts'
import {selectedTunnel, rsdEndpoint} from './tunnel.mts'
import {Telemetry, diagnosticReason} from './telemetry.mts'
import {AssistiveTouch} from './assistive-touch.mts'
import {CoreDeviceError, CoreDeviceSession} from './coredevice.mts'
import type {CoreDeviceScreen} from './coredevice.mts'
import type {ImageMounter} from './tunnel.mts'

export interface RuntimeOptions {
  udid: string
  bundleId: string
  xctest: string
  goIos: string
  iproxy: string
  imageMounter: ImageMounter
  pymobiledevice3: string
  apiPort?: number
  lockWaitMs?: number
  wdaPort: number
  tunnelPort: number
  mjpegPort?: number
  appiumMjpegPort?: number
  wdaMjpegPort?: number
  retryMs: number
  startupMs: number
  stateDirectory?: string
}

interface RuntimeProcess {
  failure: Error | null
  stop(): Promise<void>
}

export interface RuntimeDependencies {
  json: typeof runJson
  run: typeof runCommand
  power: typeof runPowerCommand
  start: (binary: string, args: string[]) => RuntimeProcess
  wda: WdaClient
  log: (message: string) => void
}

export class AutomationError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export class IosRuntime {
  readonly instance = randomUUID()
  readonly wda: WdaClient
  readonly options: RuntimeOptions
  state: 'waiting' | 'starting' | 'ready' | 'stopped' = 'waiting'
  lastError: string | null = null
  info: unknown = null
  generation = 0
  automationLease: string | null = null
  readonly telemetry: Telemetry
  private lastTelemetry = 0
  private abort = new AbortController()
  private running: Promise<void> | null = null
  private children: RuntimeProcess[] = []
  private queue: Promise<unknown> = Promise.resolve()
  private dependencies: RuntimeDependencies
  private assistiveTouch: AssistiveTouch
  private coreDeviceRsd: [string, string] | null = null
  private coreDeviceSession: CoreDeviceSession | null = null
  private wdaScreenController = new AbortController()
  private changingPowerState = false
  private healthProbe: AbortController | null = null
  // WDA only learns about a lock that happens while it runs. One it started behind reads as
  // unlocked until iOS confirms it once. Null until iOS answers.
  private passcodeNeeded: boolean | null = null

  constructor(options: RuntimeOptions, dependencies?: Partial<RuntimeDependencies>) {
    this.options = {...options}
    this.wda = dependencies?.wda || new WdaClient('http://127.0.0.1:' + options.wdaPort)
    this.dependencies = {
      json: runJson
    , run: runCommand
    , power: runPowerCommand
    , start: (binary, args) => new ManagedProcess(binary, args)
    , log: message => process.stderr.write(message + '\n')
    , ...dependencies
    , wda: this.wda
    }
    this.telemetry = new Telemetry(this.options, this.dependencies.json)
    this.assistiveTouch = new AssistiveTouch(options.goIos, options.udid
      , this.dependencies.json, this.dependencies.run)
  }

  private args(...args: string[]): string[] {
    return ['--udid=' + this.options.udid, '--tunnel-info-port=' + this.options.tunnelPort, ...args]
  }

  start(): void {
    if (this.running) {
      throw new Error('Runtime has already started')
    }
    this.running = this.loop()
  }

  private async sleep(ms: number): Promise<void> {
    await delay(ms, null, {signal: this.abort.signal})
  }

  private checkChildren(): void {
    if (this.abort.signal.aborted) {
      throw new Error('Runtime stopped')
    }
    for (const child of this.children) {
      if (child.failure) {
        throw child.failure
      }
    }
  }

  private async prepare(): Promise<void> {
    this.state = 'starting'
    const {json, run, start} = this.dependencies
    const o = this.options
    this.telemetry.phase('checking_usb')
    const listing = await json(o.goIos, ['list'], 15000, this.abort.signal) as {
      deviceList?: string[]
    }
    if (!listing.deviceList?.includes(o.udid)) {
      throw new Error('Selected iPhone is not connected: ' + o.udid)
    }
    this.telemetry.phase('pairing')
    this.info = await json(o.goIos, this.args('info'), 15000, this.abort.signal)
    const name = (this.info as {DeviceName?: string})?.DeviceName
    this.telemetry.status.name = typeof name === 'string' ? name.slice(0, 255) : null
    await this.telemetry.refresh(this.abort.signal, true)
    if (this.telemetry.status.wda.installed === false) {
      throw new Error('IOS_WDA_MISSING: Install the signed WDA runner on this iPhone')
    }
    this.checkChildren()
    this.telemetry.phase('tunnel')
    const tunnels = await json(o.goIos, this.args('tunnel', 'ls'), 15000, this.abort.signal)
    const tunnel = selectedTunnel(tunnels, o.udid)
    this.telemetry.phase('mounting')
    if (o.imageMounter === 'pymobiledevice3') {
      // Reuse the selected kernel tunnel; do not start a second tunnel daemon.
      await run(o.pymobiledevice3, [
        'mounter', 'auto-mount', '--udid=' + o.udid, '--rsd', ...rsdEndpoint(tunnel)
      ], 120000, this.abort.signal)
    }
    else {
      await run(o.goIos, this.args('image', 'auto'), 120000, this.abort.signal)
    }
    this.checkChildren()
    this.telemetry.phase('wda')
    const videoPort = this.wdaScreen ? this.wdaMjpegPort : (o.appiumMjpegPort ?? o.mjpegPort)
    if (videoPort && [o.apiPort, o.wdaPort, o.tunnelPort].includes(videoPort)) {
      throw new Error('The WDA MJPEG port conflicts with another runtime port')
    }
    this.children.push(start(o.iproxy, [
      '-u', o.udid, '-l', '-s', '127.0.0.1', o.wdaPort + ':8100'
    , ...(videoPort ? [videoPort + ':9100'] : [])
    ]))
    // Catch a failed bind before asking the device to start WDA.
    await this.sleep(300)
    this.checkChildren()
    this.passcodeNeeded = null
    this.children.push(start(o.goIos, this.args('runwda',
      '--bundleid=' + o.bundleId, '--testrunnerbundleid=' + o.bundleId,
      '--xctestconfig=' + o.xctest)))
    const deadline = Date.now() + o.startupMs
    while (Date.now() < deadline) {
      this.checkChildren()
      try {
        await this.wda.request('GET', '/status')
        this.checkChildren()
        if (!this.automationLease) {
          this.telemetry.phase('session')
          await this.wda.open(this.abort.signal)
          this.checkChildren()
        }
        const version = iosMajorVersion((this.info as {ProductVersion?: unknown})?.ProductVersion)
        if (version !== null && version >= 27) {
          try {
            this.coreDeviceRsd = rsdEndpoint(tunnel)
          }
          catch (error) {
            this.dependencies.log('CoreDevice screen unavailable: ' + (error as Error).message)
          }
        }
        this.state = 'ready'
        return
      }
      catch (error) {
        this.checkChildren()
        this.lastError = (error as Error).message
        await this.sleep(500)
      }
    }
    throw new Error('WDA did not start: ' + this.lastError)
  }

  private async cleanup(): Promise<void> {
    this.generation += 1
    this.coreDeviceRsd = null
    this.telemetry.status.locked = null
    this.stopWdaScreen()
    // Keep the worker's slot until it exits without making WDA recovery wait for media cleanup.
    this.coreDeviceSession?.stop()
    await this.queue.catch(() => null)
    if (this.automationLease) {
      this.wda.sessionId = null
    }
    else {
      await this.wda.close().catch(() => null)
    }
    await Promise.all(this.children.splice(0).map(child => child.stop()))
  }

  private async loop(): Promise<void> {
    await this.telemetry.load()
    this.telemetry.status.locked = null
    while (!this.abort.signal.aborted) {
      try {
        this.telemetry.status.attempts++
        await this.prepare()
        this.lastError = null
        this.telemetry.phase('ready', 'ready')
        this.telemetry.status.lastReadyAt = new Date().toISOString()
        this.dependencies.log('iPhone ' + this.options.udid + ': ready')
        while (!this.abort.signal.aborted) {
          await this.sleep(this.options.retryMs)
          if (this.state !== 'ready') {
            break
          }
          this.checkChildren()
          if (!this.automationLease) {
            const probe = new AbortController()
            this.healthProbe = probe
            try {
              const locked = await this.probeLockState(
                AbortSignal.any([this.abort.signal, probe.signal])
              )
              if (!probe.signal.aborted) {
                this.telemetry.status.locked = locked
              }
            }
            catch (error) {
              if (!probe.signal.aborted) {
                throw error
              }
            }
            finally {
              this.healthProbe = null
            }
          }
          const profile = this.telemetry.status.wda.profile
          let reason = 'wda_profile_unknown'
          if (profile === 'valid') {
            reason = 'ready'
          }
          if (profile === 'expired' || profile === 'expiring') {
            reason = 'wda_profile_' + profile
          }
          if (this.telemetry.status.locked === true) {
            this.coreDeviceSession?.stop()
            reason = 'locked'
          }
          this.telemetry.phase('ready', reason)
          if (Date.now() - this.lastTelemetry > 30000) {
            await this.telemetry.refresh(this.abort.signal)
            this.lastTelemetry = Date.now()
          }
        }
      }
      catch (error) {
        if (!this.abort.signal.aborted) {
          this.lastError = (error as Error).message
          let reason = diagnosticReason(this.telemetry.status.phase, error)
          if (reason === 'wda_unavailable' && this.telemetry.status.wda.profile === 'expired') {
            reason = 'wda_profile_expired'
          }
          this.telemetry.phase(this.telemetry.status.phase, reason)
          this.dependencies.log('iPhone: ' + this.lastError)
        }
      }
      finally {
        this.state = 'waiting'
        await this.cleanup()
      }
      if (!this.abort.signal.aborted) {
        await this.sleep(this.options.retryMs).catch(() => null)
      }
    }
    this.state = 'stopped'
    this.telemetry.phase('stopped', 'provider_unavailable')
  }

  private async probeLockState(signal: AbortSignal): Promise<boolean | null> {
    // WDA can outlive a lost XCTest session.
    const {value} = await this.wda.probeSession(signal)
    return typeof value === 'boolean' ? this.confirmLockState(value, signal) : null
  }

  private async confirmLockState(locked: boolean, signal: AbortSignal): Promise<boolean> {
    if (locked || this.passcodeNeeded === false) {
      return locked
    }
    try {
      // True while a phone with a passcode is locked
      this.passcodeNeeded = await this.dependencies.json(this.options.goIos
      , this.args('lockdown', 'get', 'PasswordProtected'), 2000, signal) === true
    }
    catch (error) {
      signal.throwIfAborted()
      // Keep the last answer
      this.dependencies.log('Unable to confirm that the iPhone is unlocked: ' +
        (error as Error).message)
    }
    return this.passcodeNeeded === true
  }

  setAppiumMode(active: boolean, lease: string, signal: AbortSignal): Promise<void> {
    const request = AbortSignal.any([this.abort.signal, signal])
    return this.enqueue(async() => {
      request.throwIfAborted()
      if (active) {
        await this.beginAutomation(lease, request)
      }
      else if (this.automationLease === lease) {
        try {
          if (this.state === 'ready') {
            await this.restoreWdaSession()
          }
        }
        catch (error) {
          this.state = 'waiting'
          this.lastError = (error as Error).message
          this.telemetry.phase('recovering', 'wda_unavailable')
          this.dependencies.log('Could not restore STF WDA session: ' + this.lastError)
        }
        finally {
          this.automationLease = null
        }
      }
    })
  }

  private async beginAutomation(lease: string, signal: AbortSignal): Promise<void> {
    if (this.state !== 'ready') {
      throw new AutomationError('IOS_AUTOMATION_NOT_READY', 503)
    }
    this.checkChildren()
    if (this.automationLease === lease) {
      return
    }
    if (this.automationLease) {
      throw new AutomationError('IOS_AUTOMATION_LEASE_CONFLICT', 409)
    }
    // Appium may use the existing session or replace it. Neither requires restarting WDA.
    this.automationLease = lease
    this.healthProbe?.abort()
    this.stopWdaScreen()
    try {
      const worker = this.coreDeviceSession
      if (worker) {
        worker.stop()
        const wait = new AbortController()
        try {
          const drained = await Promise.race([
            worker.closed.then(() => true)
          , delay(26000, false, {signal: AbortSignal.any([signal, wait.signal])})
          ])
          if (!drained) {
            throw new CoreDeviceError('IOS_COREDEVICE_SCREEN_BUSY', 409)
          }
        }
        finally {
          wait.abort()
        }
      }
      signal.throwIfAborted()
      this.checkChildren()
      if (this.state !== 'ready') {
        throw new AutomationError('IOS_AUTOMATION_NOT_READY', 503)
      }
      this.telemetry.status.locked = null
    }
    catch (error) {
      this.automationLease = null
      throw error
    }
  }

  private async restoreWdaSession(): Promise<void> {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(10000)])
    if (this.wda.sessionId) {
      try {
        this.telemetry.status.locked = await this.probeLockState(signal)
        return
      }
      catch (error) {
        if (!(error instanceof WdaError) || error.code !== 'invalid session id') {
          throw error
        }
      }
    }
    await this.wda.open(signal)
    this.telemetry.status.locked = await this.probeLockState(signal)
  }

  shake(signal: AbortSignal): Promise<void> {
    return this.execute((wda, active) => this.assistiveTouch.perform(wda, active), false,
      AbortSignal.any([signal, AbortSignal.timeout(45000)]))
  }

  get coreDevice(): boolean {
    return this.coreDeviceRsd !== null
  }

  get wdaScreen(): boolean {
    return iosUsesWdaScreen((this.info as {ProductVersion?: unknown})?.ProductVersion)
  }

  get wdaMjpegPort(): number {
    const {appiumMjpegPort, mjpegPort, wdaMjpegPort} = this.options
    return appiumMjpegPort ?? mjpegPort ?? wdaMjpegPort ?? 19100
  }

  wdaScreenSignal(signal: AbortSignal): AbortSignal {
    this.checkWdaControl()
    return AbortSignal.any([signal, this.abort.signal, this.wdaScreenController.signal])
  }

  wdaGesture(
    from: {x: number, y: number}, to: {x: number, y: number} | null
  , duration: number, signal: AbortSignal
  ): Promise<void> {
    return this.execute((wda, active) => {
      this.checkWdaControl()
      return wda.gesture(from, to, duration, active, {space: 'frame'})
    }, true, signal)
  }

  private checkWdaControl(): void {
    if (this.automationLease) {
      throw new AutomationError('IOS_AUTOMATION_LEASE_CONFLICT', 409)
    }
    if (!this.wdaScreen || this.state !== 'ready' || this.changingPowerState) {
      throw new Error('WDA manual control is unavailable')
    }
    this.checkChildren()
  }

  private stopWdaScreen(): void {
    this.wdaScreenController.abort()
    this.wdaScreenController = new AbortController()
  }

  async openCoreDevice(signal: AbortSignal): Promise<CoreDeviceScreen> {
    signal.throwIfAborted()
    const previous = this.coreDeviceSession
    if (previous?.signal.aborted && !this.changingPowerState) {
      const wait = new AbortController()
      const waiting = AbortSignal.any([signal, this.abort.signal, wait.signal])
      try {
        await Promise.race([previous.closed, delay(6000, null, {signal: waiting})])
      }
      finally {
        wait.abort()
      }
      signal.throwIfAborted()
    }
    if (!this.coreDeviceRsd) {
      throw new CoreDeviceError('IOS_COREDEVICE_UNAVAILABLE', 404)
    }
    if (this.state !== 'ready' || this.changingPowerState || this.automationLease ||
        this.telemetry.status.locked !== false) {
      throw new CoreDeviceError('IOS_COREDEVICE_NOT_READY', 503)
    }
    if (this.coreDeviceSession) {
      throw new CoreDeviceError('IOS_COREDEVICE_SCREEN_BUSY', 409)
    }
    const session = new CoreDeviceSession(this.options.pymobiledevice3, this.options.udid,
      this.coreDeviceRsd, AbortSignal.any([signal, this.abort.signal]), this.dependencies.log)
    this.coreDeviceSession = session
    session.closed.then(() => {
      if (this.coreDeviceSession === session) {
        this.coreDeviceSession = null
      }
    })
    try {
      return await session.screen()
    }
    catch (error) {
      session.stop()
      this.dependencies.log('CoreDevice screen unavailable: ' + (error as Error).message)
      throw new CoreDeviceError('IOS_COREDEVICE_SCREEN_UNAVAILABLE', 503)
    }
  }

  coreDeviceInput(sessionId: unknown): CoreDeviceSession {
    const session = this.coreDeviceSession
    if (!session || session.signal.aborted || session.id !== sessionId ||
        this.state !== 'ready' || this.telemetry.status.locked !== false) {
      throw new CoreDeviceError('IOS_COREDEVICE_SESSION_ENDED', 409)
    }
    return session
  }

  lock(signal: AbortSignal): Promise<{locked: boolean}> {
    return this.changePowerState(async(wda, active) => {
      if ((await this.lockState(active)).locked) {
        return {locked: true}
      }
      const reportedVersion = (this.info as {ProductVersion?: string})?.ProductVersion || '27'
      const version = Number.parseInt(reportedVersion, 10)
      if (version < 27) {
        await this.lockWithAssistiveTouch(wda, active)
      }
      else {
        // A 0.5-second hold can invoke Siri on iOS 27. See appium/appium-ios#91.
        await wda.call('POST', '/wda/performIoHidEvent', {
          page: 12, usage: 48, duration: 0.2
        }, active)
        if (await this.waitForLock(active)) {
          return {locked: true}
        }
        // The iPhone Duo on iOS 27.2 ignores every WDA IOHID event.
        await this.lockWithAssistiveTouch(wda, active)
      }
      if (await this.waitForLock(active)) {
        return {locked: true}
      }
      throw new Error('IOS_LOCK_FAILED')
    }, AbortSignal.any([signal, AbortSignal.timeout(45000)]))
  }

  private async lockWithAssistiveTouch(wda: WdaClient, signal: AbortSignal) {
    try {
      await this.assistiveTouch.perform(wda, signal, 'lock')
    }
    catch (error) {
      if ((error as Error).message !== 'IOS_LOCK_UNAVAILABLE') {
        throw error
      }
      // WDA's cached lock flag can be false after restarting on an asleep
      // phone. Wake its system UI before looking for AssistiveTouch.
      signal.throwIfAborted()
      await wda.request('POST', '/wda/homescreen', {}, signal)
      await this.assistiveTouch.perform(wda, signal, 'lock')
    }
  }

  private async waitForLock(signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + (this.options.lockWaitMs ?? 5000)
    while (Date.now() < deadline) {
      if ((await this.lockState(signal)).locked) {
        return true
      }
      await delay(200, undefined, {signal})
    }
    return false
  }

  private async lockState(signal: AbortSignal): Promise<{locked: boolean}> {
    const {value} = await this.wda.call('GET', '/wda/locked', undefined, signal)
    if (typeof value !== 'boolean') {
      throw new Error('IOS_LOCK_STATE_UNAVAILABLE')
    }
    const locked = await this.confirmLockState(value, signal)
    this.telemetry.status.locked = locked
    this.telemetry.phase('ready', locked ? 'locked' : 'ready')
    return {locked}
  }

  power(action: 'reboot' | 'shutdown', signal?: AbortSignal): Promise<{accepted: boolean}> {
    return this.changePowerState(async(_wda, active) => {
      this.stopWdaScreen()
      await this.dependencies.power(this.options.goIos, this.args(action), active)
      this.state = 'waiting'
      this.generation++
      this.telemetry.phase('recovering', 'recovering')
      return {accepted: true}
    }, signal)
  }

  private changePowerState<T>(
    action: (wda: WdaClient, signal: AbortSignal) => Promise<T>, signal?: AbortSignal
  ): Promise<T> {
    return this.execute(async(wda, active) => {
      if (this.automationLease) {
        throw new AutomationError('IOS_AUTOMATION_LEASE_CONFLICT', 409)
      }
      this.changingPowerState = true
      try {
        this.coreDeviceSession?.stop()
        active.throwIfAborted()
        return await action(wda, active)
      }
      finally {
        this.changingPowerState = false
      }
    }, true, signal)
  }

  unlock(signal?: AbortSignal): Promise<{locked: boolean}> {
    return this.execute(async(wda, active) => {
      // Activating the system home screen wakes the real iOS 26 display;
      // pressButton(Home) alone may leave it asleep despite a false lock flag.
      for (const path of ['/wda/homescreen', '/wda/unlock']) {
        try {
          await wda.request('POST', path, {}, active)
        }
        catch (error) {
          // Protected locks may reject app activation or automatic dismissal.
          // Report the resulting lock state; transport errors still fail.
          if (!(error instanceof WdaError) || error.code !== 'unknown error') {
            throw error
          }
        }
      }
      return this.lockState(active)
    }, true, signal)
  }

  execute<T>(
    action: (wda: WdaClient, signal: AbortSignal) => Promise<T>
  , allowLocked = false, signal?: AbortSignal
  ): Promise<T> {
    const generation = this.generation
    const active = AbortSignal.any([this.abort.signal, ...(signal ? [signal] : [])])
    return this.enqueue(async() => {
      active.throwIfAborted()
      if (this.automationLease) {
        throw new AutomationError('IOS_AUTOMATION_ACTIVE', 409)
      }
      if (this.state !== 'ready' || (!allowLocked && this.telemetry.status.locked) ||
          generation !== this.generation) {
        throw new Error('iPhone is not ready')
      }
      this.checkChildren()
      return action(this.wda, active)
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const work = this.queue.then(operation)
    this.queue = work.catch(() => null)
    return work
  }

  async stop(): Promise<void> {
    this.abort.abort()
    await Promise.all([this.running, this.coreDeviceSession?.closed])
  }
}
