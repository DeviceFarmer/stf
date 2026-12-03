export interface Target {
  serial: string
  email: string
  reservationId: string
  host: string
  port: number
  provider: string
  binding: string
  releaseReservation?: () => Promise<void>
}

export interface Access {
  authenticate(token: string, signal?: AbortSignal): Promise<AuthenticatedUser>
  list(token: string, signal?: AbortSignal): Promise<AdbDevice[]>
  open(token: string, serial: string, signal?: AbortSignal, adbKeyFingerprints?: string[],
    user?: AuthenticatedUser): Promise<Target>
  check(token: string, target: Target, signal?: AbortSignal): Promise<void>
}

export interface AuthenticatedUser {
  email: string
  adbKeys?: unknown
}

export interface AdbDevice {
  serial: string
  name: string
  state?: 'available' | 'reserved'
}

type GatewayErrorCode = 'adb_key_missing' | 'adb_key_unregistered' | 'device_busy' |
  'device_unavailable' | 'adb_reservation_required' | 'adb_reservation_unsupported'

export class HttpError extends Error {
  status: number
  code?: GatewayErrorCode

  constructor(status: number, message: string, code?: GatewayErrorCode) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    if (code) this.code = code
  }
}

export function originUrl(value: string, label: string): URL {
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    throw new Error(`${label} must be an absolute HTTPS origin`)
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error(`${label} must be an HTTPS origin (HTTP is allowed only on loopback)`)
  }
  return url
}
