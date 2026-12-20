import {execFile} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {hid} from './hid.mts'
import {realHid} from './real-hid.mts'

export interface MacDeviceInfo {
  ProductType: string
  ProductVersion: string
  DeviceName: string
}

function run(command: string, args: string[], timeout = 20000) {
  return new Promise<string>((resolve, reject) => {
    execFile(command, args, {timeout, maxBuffer: 20 * 1024 * 1024}, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message).trim()))
        return
      }
      resolve(String(stdout))
    })
  })
}

export class MacIosRuntime {
  readonly instance = randomUUID()
  readonly udid: string
  readonly kind: 'simulator' | 'real'
  generation = 1
  state: 'preparing' | 'ready' | 'unavailable' = 'preparing'
  lastError: string | null = null
  info: MacDeviceInfo | null = null
  locked = false

  constructor(udid: string, kind: 'simulator' | 'real') {
    this.udid = udid
    this.kind = kind
  }

  async prepare() {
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
        await realHid.start(this.udid)
        this.locked = await this.readLockState()
      }
      await this.screenshot('png')
      this.state = 'ready'
      this.lastError = null
    }
    catch (error) {
      this.state = 'unavailable'
      this.lastError = error instanceof Error ? error.message : String(error)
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
    , simulator: this.kind === 'simulator'
    , info: this.info || undefined
    , error: this.lastError
    , ios: {
        phase: this.state
      , reason: this.lastError || 'ready'
      , attempts: 1
      , lastReadyAt: this.state === 'ready' ? new Date().toISOString() : null
      , updatedAt: new Date().toISOString()
      , name: this.info?.DeviceName || null
      , locked: this.locked
      , battery: {level: 100, charging: true, externalPower: true, full: true}
      , storage: null
      , telemetryAt: new Date().toISOString()
        , wda: {
          installed: true
        , bundleId: this.kind === 'simulator' ? 'mac.simulator' : 'coredevice'
        , version: null
        , profile: 'valid' as const
        , expiresAt: null
        , checkedAt: null
        }
      , screen: 'mjpeg' as const
      }
    }
  }

  async screenshot(format: 'png' | 'jpeg') {
    const png = path.join(os.tmpdir(), `stf-mac-${this.udid}.png`)
    if (this.kind === 'simulator') {
      const args = ['simctl', 'io', this.udid, 'screenshot']
      if (format === 'jpeg') {
        args.push('--type=jpeg')
      }
      const file = path.join(os.tmpdir(), `stf-mac-${this.udid}.${format === 'png' ? 'png' : 'jpg'}`)
      args.push(file)
      await run('xcrun', args, 15000)
      return fs.readFile(file)
    }
    await run('xcrun', [
      'devicectl', 'device', 'capture', 'screenshot', '--device', this.udid, '--destination', png
    ], 20000)
    if (format === 'png') {
      return fs.readFile(png)
    }
    const jpeg = path.join(os.tmpdir(), `stf-mac-${this.udid}.jpg`)
    await run('sips', ['-s', 'format', 'jpeg', png, '--out', jpeg], 15000)
    return fs.readFile(jpeg)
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
      throw new Error('Unlock the iPhone on the device')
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
    if (file.toLowerCase().endsWith('.ipa') || file.toLowerCase().endsWith('.zip')) {
      const dest = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-ipa-'))
      await run('unzip', ['-qo', file, '-d', dest], 30000)
      const payload = path.join(dest, 'Payload')
      const apps = (await fs.readdir(payload)).filter(name => name.endsWith('.app'))
      if (!apps[0]) {
        throw new Error('IPA does not contain an .app bundle')
      }
      app = path.join(payload, apps[0])
    }
    if (this.kind === 'simulator') {
      await run('xcrun', ['simctl', 'install', this.udid, app], 120000)
      return
    }
    await run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', this.udid, app], 120000)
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

  private async readLockState() {
    const file = path.join(os.tmpdir(), `stf-mac-lock-${this.udid}.json`)
    try {
      await run('xcrun', [
        'devicectl', 'device', 'info', 'lockState', '--device', this.udid
      , '--json-output', file, '--omit-deprecated-fields-in-json'
      ], 15000)
      const json = JSON.parse(await fs.readFile(file, 'utf8')) as {
        result?: {locked?: boolean, lockState?: string}
      }
      if (typeof json.result?.locked === 'boolean') {
        return json.result.locked
      }
      return /lock/i.test(String(json.result?.lockState || ''))
    }
    catch {
      return false
    }
  }

  private async readInfo(): Promise<MacDeviceInfo> {
    if (this.kind === 'simulator') {
      const json = JSON.parse(await run('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], 15000)) as {
        devices: Record<string, Array<{udid: string, name: string}>>
      }
      for (const [runtime, devices] of Object.entries(json.devices)) {
        const match = devices.find(device => device.udid === this.udid)
        if (match) {
          const version = /iOS[- ]([\d-]+)/i.exec(runtime)?.[1]?.replace(/-/g, '.') || 'unknown'
          return {ProductType: match.name, ProductVersion: version, DeviceName: match.name}
        }
      }
      throw new Error('Simulator ' + this.udid + ' is not available')
    }
    const file = path.join(os.tmpdir(), `stf-mac-info-${this.udid}.json`)
    await run('xcrun', [
      'devicectl', 'device', 'info', 'details', '--device', this.udid
    , '--json-output', file, '--omit-deprecated-fields-in-json'
    ], 20000)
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
