import {readFile} from 'node:fs/promises'

import lifecycle from '../../util/lifecycle.js'
import logger from '../../util/logger.js'
import {StfAccess, type ProviderRoute} from './access.js'
import {createGateway, MAX_DELAY_MS, MAX_POLL_MS} from './gateway.js'

export interface GatewaySettings {
  stfUrl: string
  publicUrl: string
  providers: Record<string, ProviderRoute>
  allowHttpStfUrl: boolean
  sessionTtlMs?: number
  maxSessions?: number
  pollMs?: number
}

export interface GatewayUnitOptions {
  config?: string
  listen: string
  stfUrl?: string
  publicUrl?: string
  providers?: string[]
  allowHttpStfUrl?: boolean
  sessionTtlMs?: number
  maxSessions?: number
  pollMs?: number
  internalToken?: string
}

type ObjectValue = Record<string, unknown>
type Limits = Pick<GatewaySettings, 'sessionTtlMs' | 'maxSessions' | 'pollMs'>

function object(value: unknown, label: string): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as ObjectValue
}

function port(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > 65535) {
    throw new Error(`${label} must be a TCP port`)
  }
  return value as number
}

function limit(
  value: unknown, label: string, max = Number.MAX_SAFE_INTEGER
): number | undefined {
  if (typeof value === 'undefined') {
    return undefined
  }
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max) {
    throw new Error(`${label} must be a positive integer up to ${max}`)
  }
  return value as number
}

// Drops unset limits, so that the gateway's own defaults apply to them.
function limits(values: {[K in keyof Limits]?: number | undefined}): Limits {
  const result: Limits = {}
  for (const key of ['sessionTtlMs', 'maxSessions', 'pollMs'] as const) {
    const value = values[key]
    if (typeof value === 'number') {
      result[key] = value
    }
  }
  return result
}

// The provider hands each device a group of four ports from its range and uses the second one
// for Remote ADB (see lib/cli/provider), so a range maps onto every port a device can get.
export function adbPorts(minPort: number, maxPort: number): number[] {
  if (maxPort < minPort) {
    throw new Error('The provider port range ends before it starts')
  }
  const ports: number[] = []
  for (let first = minPort; first + 3 <= maxPort; first += 4) {
    ports.push(first + 1)
  }
  if (ports.length === 0) {
    throw new Error('The provider port range must hold at least one device (4 ports)')
  }
  return ports
}

function providerName(name: string) {
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(name)) {
    throw new Error(`Invalid provider name "${name}"`)
  }
  return name
}

function providerRoute(value: unknown, name: string): ProviderRoute {
  const route = object(value, `Provider ${name}`)
  if (typeof route.host !== 'string' || !route.host) {
    throw new Error(`Provider ${name} requires a host`)
  }
  const hasRange = typeof route.minPort !== 'undefined' || typeof route.maxPort !== 'undefined'
  if (hasRange === (typeof route.adbPorts !== 'undefined')) {
    throw new Error(`Provider ${name} requires either minPort and maxPort or adbPorts`)
  }
  if (hasRange) {
    return {
      host: route.host
    , adbPorts: adbPorts(port(route.minPort, `${name} minPort`),
        port(route.maxPort, `${name} maxPort`))
    }
  }
  if (!Array.isArray(route.adbPorts) || route.adbPorts.length === 0) {
    throw new Error(`Provider ${name} adbPorts must list at least one port`)
  }
  return {host: route.host, adbPorts: route.adbPorts.map(value => port(value, `${name} adbPorts`))}
}

// NAME=HOST:MIN_PORT-MAX_PORT: the provider's --name, a host that the gateway can reach and the
// provider's --min-port and --max-port.
export function parseProvider(spec: string): [string, ProviderRoute] {
  const match = /^([^=]+)=(\[[^\]]+\]|[^:[\]]+):(\d+)-(\d+)$/.exec(spec)
  if (!match) {
    throw new Error(`Provider "${spec}" must look like NAME=HOST:MIN_PORT-MAX_PORT`)
  }
  const [, name = '', host = '', minPort, maxPort] = match
  return [providerName(name), providerRoute({
    host: host.replace(/^\[|\]$/g, ''), minPort: Number(minPort), maxPort: Number(maxPort)
  }, name)]
}

export function parseConfig(value: unknown): Partial<GatewaySettings> {
  const data = object(value, 'Gateway config')
  const settings: Partial<GatewaySettings> = {}
  for (const key of ['stfUrl', 'publicUrl'] as const) {
    if (typeof data[key] !== 'undefined') {
      if (typeof data[key] !== 'string') {
        throw new Error(`${key} must be a string`)
      }
      settings[key] = data[key]
    }
  }
  if (typeof data.allowHttpStfUrl !== 'undefined') {
    if (typeof data.allowHttpStfUrl !== 'boolean') {
      throw new Error('allowHttpStfUrl must be true or false')
    }
    settings.allowHttpStfUrl = data.allowHttpStfUrl
  }
  if (typeof data.providers !== 'undefined') {
    settings.providers = Object.fromEntries(Object.entries(object(data.providers, 'providers'))
      .map(([name, route]) => [providerName(name), providerRoute(route, name)]))
  }
  return Object.assign(settings, limits({
    sessionTtlMs: limit(data.sessionTtlMs, 'sessionTtlMs', MAX_DELAY_MS)
  , maxSessions: limit(data.maxSessions, 'maxSessions')
  , pollMs: limit(data.pollMs, 'pollMs', MAX_POLL_MS)
  }))
}

// Command line options override the config file; providers given on the command line replace
// the file's providers as a whole.
export async function resolveSettings(
  options: Omit<GatewayUnitOptions, 'listen'>
): Promise<GatewaySettings> {
  const file = options.config ? parseConfig(JSON.parse(await readFile(options.config, 'utf8'))) : {}
  const stfUrl = options.stfUrl ?? file.stfUrl
  const publicUrl = options.publicUrl ?? file.publicUrl
  const providers = options.providers?.length ?
    Object.fromEntries(options.providers.map(parseProvider)) :
    file.providers
  if (!stfUrl || !publicUrl) {
    throw new Error('Configure the STF URL and the public URL')
  }
  if (!providers || Object.keys(providers).length === 0) {
    throw new Error('Configure at least one provider')
  }
  return {
    stfUrl
  , publicUrl
  , providers
  , allowHttpStfUrl: options.allowHttpStfUrl ?? file.allowHttpStfUrl ?? false
  , ...limits({
      sessionTtlMs: limit(options.sessionTtlMs, 'Session lifetime', MAX_DELAY_MS) ??
        file.sessionTtlMs
    , maxSessions: limit(options.maxSessions, 'Session limit') ?? file.maxSessions
    , pollMs: limit(options.pollMs, 'Poll interval', MAX_POLL_MS) ?? file.pollMs
    })
  }
}

export function parseListen(value: string) {
  const listen = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(value)
  if (!listen) {
    throw new Error('The listen address must be HOST:PORT (use [::1]:PORT for IPv6)')
  }
  return {
    host: (listen[1] ?? '').replace(/^\[|\]$/g, '')
  , port: port(Number(listen[2]), 'The listen port')
  }
}

export default async function(options: GatewayUnitOptions) {
  const log = logger.createLogger('adb-gateway')
  const settings = await resolveSettings(options)
  const {host, port} = parseListen(options.listen)
  const access = new StfAccess({
    stfUrl: settings.stfUrl
  , providers: settings.providers
  , allowHttpStfUrl: settings.allowHttpStfUrl
  })
  const gateway = createGateway({
    access
  , publicUrl: settings.publicUrl
  , internalToken: options.internalToken ?? ''
  , ...limits(settings)
  })
  await new Promise<void>((resolve, reject) => {
    gateway.server.once('error', reject)
    gateway.server.listen(port, host, resolve)
  })
  log.info('ADB gateway listening on %s:%d for providers %s'
  , host, port, Object.keys(settings.providers).join(', '))
  lifecycle.observe(() => gateway.close())
  return gateway
}
