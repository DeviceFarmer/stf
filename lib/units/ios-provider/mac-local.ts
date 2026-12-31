import {execFile, spawn, type ChildProcess} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {iosDeviceId} from '../../util/ios-config.js'
import {reserveIosPorts} from './local.js'

interface MacDevice {
  udid: string
  name: string
  kind: 'simulator' | 'real'
}

interface MacLocalOptions {
  publicOrigin: string
  provider?: string | false | undefined
  apiPort: number
  storagePort: number
  push: string
  sub: string
  excludedPorts: number[]
}

function execute(binary: string, args: string[], timeout = 20000) {
  return new Promise<string>((resolve, reject) => {
    execFile(binary, args, {timeout}, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message).trim()))
      }
      else {
        resolve(String(stdout))
      }
    })
  })
}

export async function macProviderName(
  {provider}: Pick<MacLocalOptions, 'provider'>, run = execute
) {
  if (typeof provider === 'string' && provider.trim()) {
    return provider
  }
  const name = await run('/usr/sbin/scutil', ['--get', 'ComputerName'], 1500).catch(() => '')
  return name.trim() || os.hostname()
}

interface DeviceConnection {state?: string, tunnelState?: string, transportType?: string}

// A phone on USB is "disconnected" while no program uses it, and connects when one does. An
// unplugged one is "unavailable". Xcode 26 reports no state, only that of the tunnel, and also lists
// paired phones that are only on the network.
export function isReachable({state, tunnelState, transportType}: DeviceConnection) {
  if (!state) {
    return tunnelState !== 'unavailable' && (!transportType || transportType === 'wired')
  }
  return state === 'connected' || (state === 'disconnected' && transportType === 'wired')
}

async function discover(): Promise<MacDevice[]> {
  const devices: MacDevice[] = []
  const booted = await execute('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'])
  const json = JSON.parse(booted) as {
    devices: Record<string, Array<{udid: string, name: string, state: string}>>
  }
  // Paired watches and other platforms' simulators boot too; only iOS ones can be served.
  const lists = Object.entries(json.devices || {})
    .filter(([runtime]) => /\.SimRuntime\.iOS-/.test(runtime))
  for (const [, list] of lists) {
    for (const device of list) {
      if (device.state === 'Booted') {
        devices.push({udid: device.udid, name: device.name, kind: 'simulator'})
      }
    }
  }
  try {
    const file = path.join(os.tmpdir(), 'stf-mac-devicectl-devices.json')
    const list = ['devicectl', 'list', 'devices', '--json-output', file]
    // Xcode 26 does not know this option.
    await execute('xcrun', [...list, '--omit-deprecated-fields-in-json'])
      .catch(() => execute('xcrun', list))
    const json = JSON.parse(await fs.readFile(file, 'utf8')) as {
      result?: {devices?: Array<{
        identifier?: string
        hardwareProperties?: {udid?: string, reality?: string, fidelity?: string, platform?: string
          , osPlatform?: string, marketingName?: string}
        connectionProperties?: DeviceConnection
        deviceProperties?: {name?: string, bootState?: string}
        properties?: {
          hardware?: {udid?: string, reality?: string, fidelity?: string, platform?: string
            , osPlatform?: string, marketingName?: string, deviceType?: string}
          connection?: DeviceConnection
          state?: {name?: string, bootState?: string}
        }
      }>}
    }
    const seen = new Set(devices.map(device => device.udid))
    for (const device of json.result?.devices || []) {
      const hardware = device.properties?.hardware || device.hardwareProperties || {}
      const connection = device.properties?.connection || device.connectionProperties || {}
      const state = device.properties?.state || device.deviceProperties || {}
      const reality = ('reality' in hardware ? hardware.reality : undefined) ||
        ('fidelity' in hardware ? hardware.fidelity : undefined) ||
        device.hardwareProperties?.reality || device.hardwareProperties?.fidelity
      const platform = ('platform' in hardware ? hardware.platform : undefined) ||
        ('osPlatform' in hardware ? hardware.osPlatform : undefined) ||
        device.hardwareProperties?.platform || device.hardwareProperties?.osPlatform
      const udid = hardware.udid || device.hardwareProperties?.udid || device.identifier
      if (!udid || seen.has(udid) || reality === 'simulated' || platform !== 'iOS') {
        continue
      }
      if (!isReachable(connection)) {
        continue
      }
      if (state.bootState && state.bootState !== 'booted') {
        continue
      }
      seen.add(udid)
      devices.push({
        udid
      , name: state.name || hardware.marketingName ||
          device.hardwareProperties?.marketingName || udid
      , kind: 'real'
      })
    }
  }
  catch {
    // Real-device discovery is optional when CoreDevice is unavailable.
  }
  return devices
}

export function macProviderArgs(
  device: MacDevice
, options: Omit<MacLocalOptions, 'provider' | 'excludedPorts'> & {
    providerName: string
    tokenFile: string
    api: number
    screen: number
  }
) {
  const origin = options.publicOrigin.replace(/\/$/, '')
  const id = iosDeviceId(device.udid)
  return ['ios-provider', '--serial', device.udid, '--token-file', options.tokenFile
    , '--prototype-url', 'http://127.0.0.1:' + options.api
    , '--screen-port', String(options.screen)
    , '--api-url=http://127.0.0.1:' + options.apiPort
    , '--public-origin=' + origin
    , '--storage-url=http://127.0.0.1:' + options.storagePort + '/'
    , '--screen-url=' + origin.replace('http:', 'ws:') + '/ios/' + id + '/screen'
    , '--connect-push=' + options.push, '--connect-sub=' + options.sub
    // yargs strips one pair of quotes from --key=value. Keep literal quotes in both names.
    , '--name="' + options.providerName + '"', '--market-name="' + device.name + '"']
}

export async function prepareMacIos(options: MacLocalOptions) {
  if (process.platform !== 'darwin') {
    throw new Error('Mac iOS discovery requires macOS')
  }
  let devices: MacDevice[] = []
  try {
    devices = await discover()
  }
  catch (error) {
    process.stderr.write('Unable to discover iOS devices: ' + String(error) + '\n')
  }
  const reservation = await reserveIosPorts(devices.length * 2, options.excludedPorts)
  const root = path.resolve(import.meta.dirname, '../../..')
  const directory = path.join(os.homedir(), '.stf-ios-mac')
  await fs.mkdir(directory, {recursive: true, mode: 0o700})
  const routes: Record<string, string> = {}
  const commands: Array<{name: string, args: string[]}> = []
  const providerName = devices.length ? await macProviderName(options) : ''

  for (const [index, device] of devices.entries()) {
    const id = iosDeviceId(device.udid)
    const deviceDirectory = path.join(directory, id)
    await fs.mkdir(deviceDirectory, {recursive: true, mode: 0o700})
    const tokenFile = path.join(deviceDirectory, 'api.token')
    await fs.writeFile(tokenFile, randomBytes(32).toString('hex') + '\n', {mode: 0o600})
    const api = reservation.ports[index * 2]!
    const screen = reservation.ports[index * 2 + 1]!
    routes['/ios/' + id + '/screen'] = 'http://127.0.0.1:' + screen + '/'
    commands.push({
      name: id + ':runtime'
    , args: [process.execPath, path.join(root, 'tools/ios-mac/main.mjs')
      , '--udid', device.udid, '--kind', device.kind, '--port', String(api)
      , '--token-file', tokenFile, '--storage-url', 'http://127.0.0.1:' + options.storagePort + '/']
    })
    commands.push({
      name: id + ':provider'
    , args: [process.execPath, path.join(root, 'lib/cli/index.js')
      , ...macProviderArgs(device, {...options, providerName, tokenFile, api, screen})]
    })
  }

  let stopping = false
  const children = new Set<ChildProcess>()
  const loops: Promise<void>[] = []
  const restart = async(command: {name: string, args: string[]}) => {
    while (!stopping) {
      const [binary, ...args] = command.args
      const child = spawn(binary!, args, {stdio: 'inherit', cwd: root})
      children.add(child)
      await new Promise<void>(resolve => {
        child.once('error', error => {
          process.stderr.write(command.name + ': ' + error.message + '\n')
        })
        child.once('close', () => resolve())
      })
      children.delete(child)
      if (!stopping) {
        process.stderr.write(command.name + ' exited; retrying in 5 seconds\n')
        await new Promise(resolve => setTimeout(resolve, 5000))
      }
    }
  }

  return {
    devices, routes
  , async start() {
      await reservation.release()
      for (const command of commands) {
        loops.push(restart(command))
      }
    }
  , async stop() {
      stopping = true
      await reservation.release()
      for (const child of children) {
        child.kill('SIGTERM')
      }
      await Promise.all(loops)
    }
  }
}
