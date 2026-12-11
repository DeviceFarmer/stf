import type {IncomingHttpHeaders} from 'node:http'

export interface ScreenOwner {
  email: string
  reservationId?: string | null
}

// The origin as a browser sends it, or null when the value is not a bare origin: a URL with a
// path, query or credentials, or no URL at all. `HTTPS://Host:443/` becomes `https://host`.
export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value)
    if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash || /[?#]$/.test(value)) {
      return null
    }
    return url.origin
  }
  catch {
    return null
  }
}

// status: the owner, or anyone while automation holds the device
// view: as status, and administrators, who may control someone else's device
// control: only the owner of a manual reservation
export async function authorizeScreen(
  apiUrl: string
, publicOrigin: string
, serial: string
, owner: ScreenOwner | null
, headers: IncomingHttpHeaders
, mode: 'status' | 'view' | 'control' = 'status'
, signal?: AbortSignal
): Promise<boolean> {
  if (!owner || (headers.origin !== (normalizeOrigin(publicOrigin) ?? publicOrigin) &&
      !(headers.origin === undefined && headers.authorization?.startsWith('Bearer ')))) {
    return false
  }
  const credentials: Record<string, string> = {}
  if (headers.cookie) {
    credentials.Cookie = headers.cookie
  }
  if (headers.authorization) {
    credentials.Authorization = headers.authorization
  }
  if (!Object.keys(credentials).length) {
    return false
  }
  try {
    const identity = await fetch(new URL('/api/v1/user', apiUrl), {
      headers: credentials, signal: withTimeout(signal), redirect: 'error'
    })
    if (!identity.ok) {
      await identity.body?.cancel()
      return false
    }
    const viewer = await identity.json() as {
      success?: boolean, user?: {email?: string, privilege?: string}
    }
    if (viewer.success !== true || !viewer.user?.email) {
      return false
    }
    const isOwner = viewer.user.email === owner.email
    const isAdmin = mode === 'view' && viewer.user.privilege === 'admin'
    if (mode === 'control' && (!isOwner || !owner.reservationId)) {
      return false
    }
    const url = new URL((isOwner ? '/api/v1/user/devices/' : '/api/v1/devices/') +
      encodeURIComponent(serial), apiUrl)
    const deviceSignal = withTimeout(signal)
    let response: Response | null = null
    for (let attempt = 0; attempt < 4; attempt++) {
      response = await fetch(url, {headers: credentials, signal: deviceSignal, redirect: 'error'})
      if (response.ok) {
        break
      }
      await response.body?.cancel()
      if (response.status !== 403 || attempt === 3) {
        return false
      }
      // The wire join reply can arrive just before the processor persists its owner.
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    const body = await response!.json() as {
      success?: boolean
      device?: {serial?: string, owner?: {email?: string, reservationId?: string}, usage?: string}
    }
    const automated = body.device?.usage === 'automation'
    return body.success === true && body.device?.serial === serial &&
      body.device.owner?.email === owner.email &&
      (!owner.reservationId || body.device.owner.reservationId === owner.reservationId) &&
      (isOwner || automated || isAdmin) &&
      (mode !== 'control' || !automated)
  }
  catch {
    return false
  }
}

function withTimeout(signal: AbortSignal | undefined) {
  const timeout = AbortSignal.timeout(5000)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}
