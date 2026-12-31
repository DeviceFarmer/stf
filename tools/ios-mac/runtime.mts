import {execFile, spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {AppiumSource} from './appium.mts'
import {hid} from './hid.mts'
import {ensurePython, realHid} from './real-hid.mts'

export interface MacDeviceInfo {
  ProductType: string
  ProductVersion: string
  DeviceName: string
}

export interface MacLogEntry {
  date: number
  pid: number
  tid: number
  priority: number
  tag: string
  message: string
}

const syslogScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'coredevice_syslog.py')

// Android logcat priorities, which the STF log pane understands.
const simulatorPriorities: Record<string, number> = {
  Debug: 3, Info: 4, Default: 4, Error: 6, Fault: 7
}

function simulatorLogEntry(line: string): MacLogEntry | null {
  let event: Record<string, unknown>
  try {
    event = JSON.parse(line) as Record<string, unknown>
  }
  catch {
    return null
  }
  if (event.eventType !== 'logEvent') {
    return null
  }
  const date = Date.parse(String(event.timestamp).replace(' ', 'T')
    .replace(/(\.\d{3})\d*/, '$1').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  return {
    date: Number.isNaN(date) ? Date.now() / 1000 : date / 1000
  , pid: Number(event.processID) || 0
  , tid: Number(event.threadID) || 0
  , priority: simulatorPriorities[String(event.messageType)] ?? 4
  , tag: path.basename(String(event.processImagePath || ''))
  , message: String(event.eventMessage ?? '')
  }
}

function run(command: string, args: string[], timeout = 20000, signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    signal?.throwIfAborted()
    execFile(command, args, {timeout, signal, maxBuffer: 20 * 1024 * 1024}, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message).trim()))
        return
      }
      resolve(String(stdout))
    })
  })
}

// STF counts rotation counterclockwise, so 90 is the device's landscape-left.
const orientations: Record<number, string> = {
  0: 'portrait', 90: 'landscape-left', 180: 'pud', 270: 'landscape-right'
}
const rotationSettleMs = 700

// The longest side of a streamed picture of a real device. A full-size one is slow to send.
const maxStreamSide = 1600

// sips would also enlarge a smaller picture
export function shrinkOptions(size: {width: number, height: number} | null) {
  return size && Math.max(size.width, size.height) > maxStreamSide ? ['-Z', String(maxStreamSide)] : []
}

// How simctl names what the screen shows. An app or a phone may not follow a requested orientation.
const interfaceOrientations: Record<string, number> = {
  Portrait: 0, 'Landscape Right': 90, 'Portrait Upside Down': 180, 'Landscape Left': 270
}

export function interfaceRotation(screens: string): number | null {
  const name = /UI Orientation: *(.+?) *$/m.exec(screens)?.[1]
  return interfaceOrientations[name ?? ''] ?? null
}

// The first of the likely rotations that fits the shape of a picture, as the screen may have turned
// since it told its orientation.
export function pictureRotation(size: {width: number, height: number}, likely: Array<number | null>) {
  const possible = size.width > size.height ? [90, 270] : [0, 180]
  return likely.find((rotation): rotation is number => rotation !== null && possible.includes(rotation)) ?? possible[0]!
}

function imageSize(image: Buffer) {
  if (image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return {width: image.readUInt32BE(16), height: image.readUInt32BE(20)}
  }
  let offset = 2
  while (offset + 9 < image.length && image[offset] === 0xff) {
    const marker = image[offset + 1]!
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {width: image.readUInt16BE(offset + 7), height: image.readUInt16BE(offset + 5)}
    }
    offset += 2 + image.readUInt16BE(offset + 2)
  }
  return null
}

// CoreDevice reports a locked phone as one that needs its passcode.
export function isLocked(json: {result?: {passcodeRequired?: boolean}}) {
  return json.result?.passcodeRequired === true
}

// The values of lockdown's battery domain
export function batteryStatus(values: Record<string, unknown>) {
  const level = values.BatteryCurrentCapacity
  // STF refuses the whole status if the level is not a percentage
  return typeof level !== 'number' || !(level >= 0 && level <= 100) ? null : {
    level
  , charging: values.BatteryIsCharging === true
  , externalPower: values.ExternalConnected === true
  , full: values.FullyCharged === true
  }
}

const batteryIntervalMs = 60000

export class MacIosRuntime {
  readonly instance = randomUUID()
  readonly directory: string
  private readonly lifetime = new AbortController()
  readonly signal = this.lifetime.signal
  readonly udid: string
  readonly kind: 'simulator' | 'real'
  generation = 1
  state: 'preparing' | 'ready' | 'unavailable' = 'preparing'
  lastError: string | null = null
  info: MacDeviceInfo | null = null
  locked = false
  // Simulators have none
  battery: ReturnType<typeof batteryStatus> = null
  telemetryAt: string | null = null
  private batteryTimer: NodeJS.Timeout | undefined
  orientation = 0
  rotation = 0
  // Real iPhones would need a signed WebDriverAgent for a page source.
  private readonly inspector: AppiumSource | null

  constructor(udid: string, kind: 'simulator' | 'real', directory = os.tmpdir()) {
    this.udid = udid
    this.kind = kind
    this.directory = directory
    this.inspector = kind === 'simulator' ? new AppiumSource(udid) : null
  }

  async source() {
    if (!this.inspector) {
      throw new Error('IOS_SOURCE_UNSUPPORTED')
    }
    return {source: await this.inspector.source()}
  }

  close() {
    this.lifetime.abort()
    clearInterval(this.batteryTimer)
    if (this.kind === 'real') {
      realHid.stop()
    }
    this.inspector?.close()
  }

  async prepare() {
    // The helper's startup timeout ends at "ready". A stalled reply after that would
    // block the entire HID queue and keep stf local from retrying this device.
    async function waitForHid(reply: Promise<unknown>) {
      let timer: NodeJS.Timeout | undefined
      try {
        await Promise.race([reply, new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('Timed out preparing CoreDevice HID for the iPhone'))
            realHid.stop('SIGKILL')
          }, 60000)
        })])
      }
      finally {
        clearTimeout(timer)
      }
    }

    this.state = 'preparing'
    try {
      if (this.kind === 'simulator') {
        await this.bootSimulator()
      }
      this.info = await this.readInfo()
      if (this.kind === 'simulator') {
        await hid.run(['ping', this.udid])
      }
      else {
        await waitForHid(realHid.start(this.udid))
        this.locked = await this.readLockState()
        await waitForHid(this.readBattery())
      }
      await this.screenshot('png')
      if (this.kind === 'real') {
        // devicectl can capture the screen even after the input helper disconnected.
        await waitForHid(realHid.run({op: 'ping'}))
        clearInterval(this.batteryTimer)
        this.batteryTimer = setInterval(() => {
          // Not while the phone restarts, as reading would start the helper again
          if (this.state === 'ready') {
            void this.readBattery()
          }
        }, batteryIntervalMs)
      }
      this.state = 'ready'
      this.lastError = null
    }
    catch (error) {
      this.state = 'unavailable'
      this.lastError = error instanceof Error ? error.message : String(error)
      if (this.kind === 'real') {
        this.close()
      }
      throw error
    }
  }

  snapshot() {
    return {
      udid: this.udid
    , state: this.state
    , generation: this.generation
    , instance: this.instance
    , screen: 'mjpeg' as const
    , rotation: this.rotation
    , simulator: this.kind === 'simulator'
    , info: this.info || undefined
    , error: this.lastError
    , ios: {
        phase: this.state
      , reason: this.lastError || this.state
      , attempts: 1
      , lastReadyAt: this.state === 'ready' ? new Date().toISOString() : null
      , updatedAt: new Date().toISOString()
      , name: this.info?.DeviceName || null
      , locked: this.locked
      , battery: this.battery
      , storage: null
      , telemetryAt: this.telemetryAt
        , wda: {
          installed: true
        , bundleId: this.kind === 'simulator' ? 'mac.simulator' : 'coredevice'
        , version: null
        , profile: 'valid' as const
        , expiresAt: null
        , checkedAt: null
        }
      , screen: 'mjpeg' as const
      , rotatable: true
      , logs: true
      , inspectable: this.inspector !== null
      }
    }
  }

  // Captures are upright, as the screen stream promises STF. It needs their rotation to turn
  // touches back to the portrait panel: an iPhone tells it, a simulator's follows from the shape.
  async screenshot(format: 'png' | 'jpeg') {
    return (await this.capture(format)).image
  }

  // With the rotation of this very picture, as `rotation` may already belong to a later one
  async capture(format: 'png' | 'jpeg'): Promise<{image: Buffer, rotation: number}> {
    const base = path.join(this.directory, randomUUID())
    const files = [base + '.png', base + '.jpg']
    try {
      if (this.kind === 'simulator') {
        const file = format === 'png' ? files[0]! : files[1]!
        const told = async() => interfaceRotation(
          await run('xcrun', ['simctl', 'io', this.udid, 'enumerate'], 15000).catch(() => ''))
        const [before] = await Promise.all([
          told()
        , run('xcrun', [
            'simctl', 'io', this.udid, 'screenshot', ...(format === 'jpeg' ? ['--type=jpeg'] : []), file
          ], 15000, this.signal)
        ])
        const image = await fs.readFile(file)
        const size = imageSize(image)
        // Another shape than told: the screen turned in between
        const turned = size && before !== null && pictureRotation(size, [before]) !== before
        return {image, rotation: this.frameRotation(size, turned ? await told() : before)}
      }
      const captured = await this.captureActiveDisplay(files[0]!)
      if (format === 'jpeg') {
        await run('sips', [
          '-s', 'format', 'jpeg', ...shrinkOptions(imageSize(captured.image)), files[0]!, '--out', files[1]!
        ], 15000, this.signal)
        return {...captured, image: await fs.readFile(files[1]!)}
      }
      return captured
    }
    finally {
      await Promise.all(files.map(file => fs.rm(file, {force: true})))
    }
  }

  // A foldable has a display on each side, and only one of them is on.
  private async captureActiveDisplay(file: string) {
    let display = await this.activeDisplay()
    for (let attempt = 0; ; attempt++) {
      await run('xcrun', [
        'devicectl', 'device', 'capture', 'screenshot', '--device', this.udid
      , ...(display ? ['--display-unique-id', display.id] : []), '--destination', file
      ], 20000, this.signal)
      const image = await fs.readFile(file)
      const now = await this.activeDisplay()
      if (!now) {
        return {image, rotation: this.frameRotation(imageSize(image))}
      }
      // Turned or folded during the capture: the image may still be from before.
      if (now.id === display?.id && now.rotation === display.rotation || attempt === 2) {
        this.rotation = now.rotation
        return {image, rotation: now.rotation}
      }
      display = now
    }
  }

  // Null if the phone does not say it soon, so that a lost helper does not stop the picture
  private async activeDisplay() {
    const timeout = new AbortController()
    try {
      return await Promise.race([
        realHid.run({op: 'display'}).then(reply => JSON.parse(reply) as {id: string, rotation: number})
      , delay(3000, null, {signal: timeout.signal})
      ])
    }
    catch {
      return null
    }
    finally {
      timeout.abort()
    }
  }

  // A landscape frame shows the app followed the device; which way comes from the last request.
  private frameRotation(size: {width: number, height: number} | null, told: number | null = null) {
    if (size) {
      // Few devices turn upside down, so a mere request for it does not count.
      const requested = this.orientation === 180 ? 0 : this.orientation
      this.rotation = pictureRotation(size, [told, requested, this.rotation])
    }
    return this.rotation
  }

  async rotate(rotation: number) {
    const orientation = orientations[rotation]
    if (!orientation) {
      throw new Error('Expected rotation 0, 90, 180 or 270')
    }
    if (this.kind === 'simulator') {
      await hid.run(['orient', this.udid, orientation])
    }
    else {
      await realHid.run({op: 'rotate', rotation})
    }
    this.orientation = rotation
    await new Promise(resolve => setTimeout(resolve, rotationSettleMs))
    await this.screenshot('jpeg')
    return {rotation: this.rotation}
  }

  // Streams info level and above; debug output would swamp the log pane.
  async logs(signal: AbortSignal, onEntry: (entry: MacLogEntry) => void) {
    const child = this.kind === 'simulator' ?
      spawn('xcrun', [
        'simctl', 'spawn', this.udid, 'log', 'stream', '--style', 'ndjson', '--level', 'info'
      ], {stdio: ['ignore', 'pipe', 'ignore']}) :
      spawn(ensurePython(), [syslogScript, this.udid], {stdio: ['ignore', 'pipe', 'inherit']})
    const stop = () => child.kill('SIGTERM')
    signal.addEventListener('abort', stop, {once: true})
    const exited = new Promise<number | null>(resolve => {
      child.once('error', () => resolve(null))
      child.once('exit', code => resolve(code))
    })
    try {
      for await (const line of readline.createInterface({input: child.stdout})) {
        const entry = this.kind === 'simulator' ?
          simulatorLogEntry(line) : JSON.parse(line) as MacLogEntry
        if (entry) {
          onEntry(entry)
        }
      }
      const code = await exited
      if (!signal.aborted && code !== 0) {
        throw new Error('iOS log stream exited with code ' + code)
      }
    }
    finally {
      signal.removeEventListener('abort', stop)
      stop()
    }
  }

  async tap(x: number, y: number) {
    if (this.kind === 'simulator') {
      await hid.run(['tap', this.udid, String(x), String(y)])
      return
    }
    await realHid.run({op: 'tap', x, y})
  }

  async swipe(from: {x: number, y: number}, to: {x: number, y: number}, durationMs: number) {
    if (this.kind === 'simulator') {
      await hid.run([
        'swipe', this.udid, String(from.x), String(from.y), String(to.x), String(to.y), String(durationMs)
      ])
      return
    }
    await realHid.run({
      op: 'swipe', x1: from.x, y1: from.y, x2: to.x, y2: to.y, durationMs
    })
  }

  async text(value: string) {
    if (this.kind === 'simulator') {
      if (value === '\b') {
        await hid.run(['delete', this.udid])
        return
      }
      if (value === '\n') {
        await hid.run(['enter', this.udid])
        return
      }
      await hid.run(['type', this.udid, Buffer.from(value, 'utf8').toString('base64')])
      return
    }
    await realHid.run({op: 'text', value})
  }

  async home() {
    if (this.kind === 'simulator') {
      await hid.run(['home', this.udid])
      return
    }
    await realHid.run({op: 'button', name: 'home'})
  }

  async lock() {
    if (this.kind === 'simulator') {
      await hid.run(['lock', this.udid])
    }
    else {
      await realHid.run({op: 'button', name: 'lock'})
    }
    this.locked = true
    return {locked: true}
  }

  async unlock() {
    if (this.kind === 'simulator') {
      if (this.locked) {
        await hid.run(['lock', this.udid])
      }
      await hid.run(['home', this.udid])
      this.locked = false
      return {locked: false}
    }
    this.locked = await this.readLockState()
    if (this.locked) {
      throw new Error('Unlock the device by hand')
    }
    await realHid.run({op: 'button', name: 'home'})
    return {locked: false}
  }

  async shake() {
    await this.swipe({x: 0.2, y: 0.5}, {x: 0.8, y: 0.5}, 120)
  }

  async power(action: 'reboot' | 'shutdown') {
    if (this.kind === 'simulator') {
      await run('xcrun', ['simctl', 'shutdown', this.udid], 30000)
      // The helper's clients belong to the old boot, which takes input and does nothing with it.
      await hid.reset()
      this.generation += 1
      if (action === 'reboot') {
        await this.bootSimulator()
        this.state = 'ready'
      }
      else {
        this.state = 'unavailable'
      }
      return {action}
    }
    if (action === 'shutdown') {
      await realHid.run({op: 'button', name: 'lock'})
      this.locked = true
      return {action}
    }
    await run('xcrun', ['devicectl', 'device', 'reboot', '--device', this.udid], 30000)
    this.generation += 1
    this.state = 'unavailable'
    return {action}
  }

  async install(file: string) {
    let app = file
    let unpacked: string | null = null
    try {
      if (file.toLowerCase().endsWith('.ipa') || file.toLowerCase().endsWith('.zip')) {
        unpacked = await fs.mkdtemp(path.join(this.directory, 'stf-ipa-'))
        await run('unzip', ['-qo', file, '-d', unpacked], 30000, this.signal)
        const payload = path.join(unpacked, 'Payload')
        const apps = (await fs.readdir(payload)).filter(name => name.endsWith('.app'))
        if (!apps[0]) {
          throw new Error('IPA does not contain an .app bundle')
        }
        app = path.join(payload, apps[0])
      }
      if (this.kind === 'simulator') {
        await run('xcrun', ['simctl', 'install', this.udid, app], 120000, this.signal)
        return
      }
      await run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', this.udid, app], 120000, this.signal)
    }
    finally {
      if (unpacked) {
        await fs.rm(unpacked, {recursive: true, force: true})
      }
    }
  }

  private async bootSimulator() {
    const json = JSON.parse(await run('xcrun', ['simctl', 'list', 'devices', '-j'], 15000)) as {
      devices: Record<string, Array<{udid: string, state: string}>>
    }
    const match = Object.values(json.devices).flat().find(device => device.udid === this.udid)
    if (!match) {
      throw new Error('Unknown simulator ' + this.udid)
    }
    if (match.state !== 'Booted') {
      await run('xcrun', ['simctl', 'boot', this.udid], 60000).catch(error => {
        if (!/current state: Booted/i.test(String(error))) {
          throw error
        }
      })
      await run('xcrun', ['simctl', 'bootstatus', this.udid, '-b'], 120000)
    }
  }

  private async readBattery() {
    try {
      this.battery = batteryStatus(JSON.parse(await realHid.run({op: 'battery'})))
      this.telemetryAt = new Date().toISOString()
    }
    catch {
      // Unknown is better than an old value
      this.battery = null
    }
  }

  private async readLockState() {
    const file = path.join(this.directory, `stf-mac-lock-${this.udid}.json`)
    try {
      await run('xcrun', [
        'devicectl', 'device', 'info', 'lockState', '--device', this.udid
      , '--json-output', file, '--omit-deprecated-fields-in-json'
      ], 15000, this.signal)
      return isLocked(JSON.parse(await fs.readFile(file, 'utf8')))
    }
    catch {
      return false
    }
  }

  private async readInfo(): Promise<MacDeviceInfo> {
    if (this.kind === 'simulator') {
      const json = JSON.parse(await run('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], 15000)) as {
        devices: Record<string, Array<{udid: string, name: string, deviceTypeIdentifier?: string}>>
      }
      for (const [runtime, devices] of Object.entries(json.devices)) {
        const match = devices.find(device => device.udid === this.udid)
        if (match) {
          const version = /iOS[- ]([\d-]+)/i.exec(runtime)?.[1]?.replace(/-/g, '.') || 'unknown'
          const types = JSON.parse(await run('xcrun', ['simctl', 'list', 'devicetypes', '-j'], 15000).catch(() => '{}')) as {
            devicetypes?: Array<{identifier: string, name: string}>
          }
          // Its name can be anything, while the type tells an iPad from an iPhone.
          const type = types.devicetypes?.find(({identifier}) => identifier === match.deviceTypeIdentifier)
          return {ProductType: type?.name || match.name, ProductVersion: version, DeviceName: match.name}
        }
      }
      throw new Error('Simulator ' + this.udid + ' is not available')
    }
    const file = path.join(this.directory, `stf-mac-info-${this.udid}.json`)
    await run('xcrun', [
      'devicectl', 'device', 'info', 'details', '--device', this.udid
    , '--json-output', file, '--omit-deprecated-fields-in-json'
    ], 20000, this.signal)
    const json = JSON.parse(await fs.readFile(file, 'utf8')) as {
      result?: {
        properties?: {
          hardware?: {marketingName?: string, productType?: string, udid?: string}
          software?: {osVersionNumber?: {stringValue?: string}}
          state?: {name?: string}
        }
      }
    }
    const properties = json.result?.properties
    const version = properties?.software?.osVersionNumber?.stringValue || 'unknown'
    return {
      ProductType: properties?.hardware?.productType || properties?.hardware?.marketingName || 'iPhone'
    , ProductVersion: version
    , DeviceName: properties?.state?.name || properties?.hardware?.marketingName || this.udid
    }
  }
}
