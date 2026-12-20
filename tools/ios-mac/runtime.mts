import {execFile} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {hid} from './hid.mts'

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
        , bundleId: this.kind === 'simulator' ? 'mac.simulator' : 'mac.wda'
        , version: null
        , profile: 'unknown' as const
        , expiresAt: null
        , checkedAt: null
        }
      , screen: 'mjpeg' as const
      }
    }
  }

  async screenshot(format: 'png' | 'jpeg') {
    const file = path.join(os.tmpdir(), `stf-mac-${this.udid}.${format === 'png' ? 'png' : 'jpg'}`)
    if (this.kind === 'simulator') {
      const args = ['simctl', 'io', this.udid, 'screenshot']
      if (format === 'jpeg') {
        args.push('--type=jpeg')
      }
      args.push(file)
      await run('xcrun', args, 15000)
      return fs.readFile(file)
    }
    throw new Error('Real iOS screenshots on macOS need a running WebDriverAgent session')
  }

  async tap(x: number, y: number) {
    this.assertSimulator()
    await hid.run(['tap', this.udid, String(x), String(y)])
  }

  async swipe(from: {x: number, y: number}, to: {x: number, y: number}, durationMs: number) {
    this.assertSimulator()
    await hid.run([
      'swipe', this.udid, String(from.x), String(from.y), String(to.x), String(to.y), String(durationMs)
    ])
  }

  async text(value: string) {
    this.assertSimulator()
    if (value === '\b') {
      await hid.run(['delete', this.udid])
      return
    }
    if (value === '\n') {
      await hid.run(['enter', this.udid])
      return
    }
    await hid.run(['type', this.udid, Buffer.from(value, 'utf8').toString('base64')])
  }

  async home() {
    this.assertSimulator()
    await hid.run(['home', this.udid])
  }

  async lock() {
    this.assertSimulator()
    await hid.run(['lock', this.udid])
    this.locked = true
    return {locked: true}
  }

  async unlock() {
    this.assertSimulator()
    if (this.locked) {
      await hid.run(['lock', this.udid])
    }
    await hid.run(['home', this.udid])
    this.locked = false
    return {locked: false}
  }

  async shake() {
    await this.swipe({x: 0.2, y: 0.5}, {x: 0.8, y: 0.5}, 120)
  }

  async power(action: 'reboot' | 'shutdown') {
    this.assertSimulator()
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

  async install(file: string) {
    this.assertSimulator()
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
    await run('xcrun', ['simctl', 'install', this.udid, app], 120000)
  }

  private assertSimulator() {
    if (this.kind !== 'simulator') {
      throw new Error('This control path currently supports iOS simulators on macOS')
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
    return {ProductType: 'iPhone', ProductVersion: 'unknown', DeviceName: this.udid}
  }
}
