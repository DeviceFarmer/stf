import {CoordinatorError, endpoint} from './config.js'
import {
  automationReleaseTimeoutMs, iosAutomationCaptureTimeoutMs, iosScreenLifecycleCaptureTimeoutMs
, iosScreenWakeFailed
} from '../../util/automation-lease.js'
import {readWdaProfile} from './wda-profile.js'
import type {FarmBackend, FarmDevice, GridStatus, Platform, UpstreamResponse} from './types.js'

type StfDevice = Omit<FarmDevice, 'provider' | 'maintenance'> & {
  provider: string | {name: string}
  maintenance?: object | null
}

export class BackendError extends Error {
  constructor(readonly status: number, readonly operation: string) {
    super(`${operation} returned HTTP ${status}`)
  }
}

export class IosScreenWakeError extends BackendError {
  constructor(operation: string) {
    super(409, operation)
  }
}

export class HttpFarmBackend implements FarmBackend {
  private readonly stfUrl: string
  private readonly gridUrl: string

  constructor(stfUrl: string, gridUrl: string, private readonly token: string,
    private readonly timeoutMs: number) {
    this.stfUrl = endpoint(stfUrl).replace(/(?:\/api\/v1)?$/, '/api/v1')
    this.gridUrl = endpoint(gridUrl)
  }

  private async stf(
    method: string, route: string, body?: unknown, minimumTimeoutMs = 0
  ): Promise<any> {
    const response = await fetch(this.stfUrl + route, {
      method, redirect: 'error'
    , signal: AbortSignal.timeout(Math.max(this.timeoutMs, minimumTimeoutMs))
    , headers: {Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json'}
    , ...(body === undefined ? {} : {body: JSON.stringify(body)})
    })
    if (!response.ok) {
      const operation = 'STF ' + method + ' ' + route.split('/')[1]
      if (response.status === 409 && method === 'POST' && route === '/user/devices') {
        const failure = await response.json().catch(() => null) as {
          success?: unknown, code?: unknown
        } | null
        if (failure?.success === false && failure.code === iosScreenWakeFailed) {
          throw new IosScreenWakeError(operation)
        }
      }
      throw new BackendError(response.status, operation)
    }
    const value = await response.json() as any
    if (value.success === false) {
      throw new BackendError(502, 'STF operation')
    }
    return value
  }

  async identity(): Promise<{email: string}> {
    const result = await this.stf('GET', '/user')
    if (typeof result.user?.email !== 'string') {
      throw new CoordinatorError(503, 'stf_identity', 'STF service account is unavailable')
    }
    return {email: result.user.email}
  }

  async devices(): Promise<FarmDevice[]> {
    const result = await this.stf('GET', '/devices')
    return result.devices.map((device: StfDevice) => {
      const wda = device.platform === 'iOS' ? readWdaProfile(device.ios?.wda) : null
      return {
        serial: device.serial, model: device.model || '', version: device.version || ''
      , platform: device.platform, provider: typeof device.provider === 'string' ?
          device.provider : device.provider?.name || ''
      , present: device.present, ready: device.ready, status: device.status
      , using: device.using, claimed: device.claimed
      , owner: device.owner || null, usage: device.usage || null
      , automationLeaseId: device.automationLeaseId || null
      , maintenance: Boolean(device.maintenance)
      , ...(wda ? {ios: {wda}} : {})
      }
    })
  }

  async grid({allowBusy = false}: {allowBusy?: boolean} = {}): Promise<GridStatus> {
    const response = await fetch(this.gridUrl + '/status', {
      redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs)
    })
    if (!response.ok) {
      throw new BackendError(response.status, 'Grid status')
    }
    const {value: grid} = await response.json() as {value: GridStatus}
    if (!Array.isArray(grid?.nodes) ||
        !grid.ready && !(allowBusy && grid.nodes.some(node => node.availability === 'UP'))) {
      throw new BackendError(503, 'Grid readiness')
    }
    return grid
  }

  async capture(serial: string, leaseId: string, timeout: number, platform: Platform) {
    const screenLifecycle = platform === 'iOS'
    const captureTimeout = screenLifecycle ? iosScreenLifecycleCaptureTimeoutMs :
      iosAutomationCaptureTimeoutMs
    await this.stf('POST', '/user/devices', {
      serial, leaseId, timeout, ...(screenLifecycle ? {screenLifecycle} : {})
    }, captureTimeout + 5000)
  }

  async renew(serial: string, leaseId: string, timeout: number) {
    await this.stf('POST', `/user/devices/${encodeURIComponent(serial)}/automation/renew`, {
      leaseId, timeout
    })
  }

  async release(serial: string, leaseId: string) {
    await this.stf('POST', `/user/devices/${encodeURIComponent(serial)}/automation/release`,
      {leaseId}, automationReleaseTimeoutMs + 5000)
  }

  async webdriver(method: string, route: string, body?: unknown): Promise<UpstreamResponse> {
    // A body parser may supply {} for a bodyless command; fetch rejects GET/HEAD payloads.
    const hasBody = body !== undefined && !['GET', 'HEAD'].includes(method.toUpperCase())
    // Selenium Grid answers 500 to any command whose Content-Type is not exactly
    // JSON with a UTF-8 charset, a bodyless one included.
    const response = await fetch(this.gridUrl + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs)
    , headers: {'Content-Type': 'application/json; charset=utf-8'}
    , ...(hasBody ? {body: JSON.stringify(body)} : {})
    })
    const maxBytes = 32 * 1024 * 1024
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw new BackendError(502, 'Oversized WebDriver response')
    }
    const chunks: Buffer[] = []
    let size = 0
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.byteLength
        if (size > maxBytes) {
          throw new BackendError(502, 'Oversized WebDriver response')
        }
        chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
      }
    }
    return {status: response.status, contentType: response.headers.get('content-type') ||
      'application/json', body: Buffer.concat(chunks, size)}
  }
}
