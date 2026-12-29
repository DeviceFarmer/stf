import http, {type IncomingMessage, type ServerResponse} from 'node:http'
import net, {type Socket} from 'node:net'
import {randomBytes, timingSafeEqual} from 'node:crypto'
import type {Duplex, Transform} from 'node:stream'
import {WebSocket, WebSocketServer, createWebSocketStream} from 'ws'
import logger from '../../util/logger.js'
import {AdbServiceError, createAdbGuard} from './adb-guard.js'
import {HttpError, originUrl, type Access, type PreparedOpen, type Target} from './types.js'

const log = logger.createLogger('adb-gateway')

interface GatewayOptions {
  access: Access
  publicUrl: string
  internalToken?: string
  prefix?: string
  pollMs?: number
  reservationTimeoutMs?: number
  ticketTtlMs?: number
  startupTtlMs?: number
  sessionTtlMs?: number
  maxSessions?: number
}

interface Session {
  id: string
  token: string
  target: Target
  ticket: string
  controlToken: string
  state: 'pending' | 'claimed' | 'active' | 'closed'
  starting: boolean
  startupConfirmation: boolean
  releaseReservation?: () => Promise<void>
  expiresAt: number
  deadline: number
  timers: ReturnType<typeof setTimeout>[]
  tcp?: Socket
  ws?: WebSocket
  stream?: Duplex
  guard?: Transform
  handshake?: Duplex
}

const ACCESS_TIMEOUT_MS = 5000
const RESERVATION_TIMEOUT_MS = 12000
// Node fires a timer with a longer delay after 1 ms.
export const MAX_DELAY_MS = 2147483647
// The poll ends a tunnel once its token, reservation or device is gone, so it stays frequent.
export const MAX_POLL_MS = 60000
const CONNECT_TIMEOUT_MS = 5000
const AUTHORIZATION_HEADER_LIMIT = 4096
const BEARER_PREFIX = 'Bearer '
const PRE_AUTH_REQUEST_LIMIT = 32
const REQUEST_BODY_TIMEOUT_MS = 5000
const MAX_BODY_BYTES = 8192
const MAX_WS_PAYLOAD = 1024 * 1024
// A refused client can connect again at once, so the limit is for the whole gateway.
const REFUSAL_LOG_LIMIT = 10
const REFUSAL_LOG_WINDOW_MS = 60000

function secret() {
  return randomBytes(32).toString('base64url')
}

function equalSecret(actual: string, expected: string) {
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function bearer(req: IncomingMessage) {
  const header = req.headers.authorization
  if (!header || header.length > AUTHORIZATION_HEADER_LIMIT || !/^Bearer [^\s]+$/.test(header)) {
    throw new HttpError(401, 'A Bearer credential is required')
  }
  return header.slice(BEARER_PREFIX.length)
}

function bounded<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    promise
    , new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new HttpError(504, 'Authorization timed out')), milliseconds)
      timer.unref()
    })
  ]).finally(() => clearTimeout(timer))
}

async function authorize<T>(
  operation: (signal: AbortSignal) => Promise<T>, timeout = ACCESS_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController()
  try {
    return await bounded(operation(controller.signal), timeout)
  }
  finally {
    controller.abort()
  }
}

function respond(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json'
    , 'Cache-Control': 'no-store'
    , 'X-Content-Type-Options': 'nosniff'
  })
  res.end(JSON.stringify(value))
}

function errorResponse(res: ServerResponse, error: unknown) {
  res.setHeader('Connection', 'close')
  respond(res, error instanceof HttpError ? error.status : 502, {
    error: error instanceof HttpError ? error.message : 'STF authorization unavailable'
    , ...(error instanceof HttpError && error.code ? {code: error.code} : {})
  })
}

async function readBody(req: IncomingMessage, timeoutMs: number) {
  if (req.headers['content-type']?.split(';', 1)[0]?.trim() !== 'application/json') {
    throw new HttpError(415, 'Content-Type must be application/json')
  }
  const chunks: Buffer[] = []
  let size = 0
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => finish(new HttpError(408, 'Request body timed out')),
      timeoutMs)
    const finish = (error?: Error) => {
      clearTimeout(timeout)
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAbort)
      if (error) {
        req.pause()
        reject(error)
      }
      else {
        resolve()
      }
    }
    const onData = (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        finish(new HttpError(413, 'Request body is too large'))
      }
      else {
        chunks.push(Buffer.from(chunk))
      }
    }
    const onEnd = () => finish()
    const onError = () => finish(new HttpError(400, 'Invalid request body'))
    const onAbort = () => finish(new HttpError(400, 'Request was aborted'))
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onError)
    req.once('aborted', onAbort)
  })
  let details: Record<string, unknown>
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('object required')
    }
    details = body as Record<string, unknown>
  }
  catch {
    throw new HttpError(400, 'A device serial is required')
  }
  const {serial, adbKeyFingerprints, startupConfirmation} = details
  if (typeof serial !== 'string' || serial.length === 0 || serial.length > 256 ||
      // eslint-disable-next-line no-control-regex -- rejects control characters in serials
      /[\x00-\x1f]/.test(serial)) {
    throw new HttpError(400, 'A device serial is required')
  }
  if (adbKeyFingerprints !== undefined && (!Array.isArray(adbKeyFingerprints) ||
      adbKeyFingerprints.length > 16 ||
      !adbKeyFingerprints.every(value => typeof value === 'string' &&
        /^(?:[a-f0-9]{2}:){15}[a-f0-9]{2}$/i.test(value)))) {
    throw new HttpError(400, 'Invalid ADB key fingerprints')
  }
  if (startupConfirmation !== undefined && typeof startupConfirmation !== 'boolean') {
    throw new HttpError(400, 'Invalid startup confirmation option')
  }
  return {serial, adbKeyFingerprints: adbKeyFingerprints as string[] | undefined
    , startupConfirmation: startupConfirmation === true}
}

export function createGateway(options: GatewayOptions) {
  const publicUrl = originUrl(options.publicUrl, 'publicUrl')
  const internalToken = options.internalToken &&
    options.internalToken.length <= AUTHORIZATION_HEADER_LIMIT - BEARER_PREFIX.length &&
    options.internalToken.trim() === options.internalToken &&
    /^[A-Za-z0-9._~+/-]+=*$/.test(options.internalToken) ? options.internalToken : undefined
  const prefix = options.prefix ?? '/adb-tunnel'
  if (!/^\/[a-zA-Z0-9/_-]+$/.test(prefix) || prefix.endsWith('/')) {
    throw new Error('Invalid gateway path prefix')
  }
  const pollMs = options.pollMs ?? 2000
  const reservationTimeoutMs = options.reservationTimeoutMs ?? RESERVATION_TIMEOUT_MS
  const ticketTtlMs = options.ticketTtlMs ?? 30000
  const startupTtlMs = options.startupTtlMs ?? 30000
  const sessionTtlMs = options.sessionTtlMs ?? 3600000
  const maxSessions = options.maxSessions ?? 128
  if (![pollMs, reservationTimeoutMs, ticketTtlMs, startupTtlMs, sessionTtlMs, maxSessions]
    .every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Gateway limits must be positive integers')
  }
  if (![reservationTimeoutMs, ticketTtlMs, startupTtlMs, sessionTtlMs]
    .every(value => value <= MAX_DELAY_MS) || pollMs > MAX_POLL_MS) {
    throw new Error(`Gateway timers must be at most ${MAX_DELAY_MS} ms, ` +
      `and the poll interval at most ${MAX_POLL_MS} ms`)
  }
  const sessionsPath = `${prefix}/v1/sessions`
  const sessions = new Map<string, Session>()
  const starting = new Set<string>()
  const sessionRequests = new Set<Promise<void>>()
  const cleanups = new Set<Promise<void>>()
  // Per device serial: sessions still starting, open sessions per reservation, and the Remote
  // ADB this gateway turned on. Access turns Remote ADB off only while the device is still under
  // the reservation it was turned on for. A token outlives its session only while the turn-off
  // waits for a starting session, which takes it over or fails within the startup timeout.
  const uses = new Map<string, {
    opening: number, holders: Map<string, number>, started?: Target, waitingToken?: string
  }>()
  const stopping = new Set<string>()
  const sockets = new Set<Socket>()
  const wss = new WebSocketServer({noServer: true, maxPayload: MAX_WS_PAYLOAD
    , perMessageDeflate: false})
  let closing = false
  let preAuthRequests = 0
  let openingSessions = 0
  let refusalWindowStart = -Infinity
  let refusals = 0

  function logRefusal(serial: string, error: Error) {
    const now = performance.now()
    if (now - refusalWindowStart >= REFUSAL_LOG_WINDOW_MS) {
      if (refusals > REFUSAL_LOG_LIMIT) {
        log.warn('Did not log %d more refusals', refusals - REFUSAL_LOG_LIMIT)
      }
      refusalWindowStart = now
      refusals = 0
    }
    if (++refusals <= REFUSAL_LOG_LIMIT) {
      if (error instanceof AdbServiceError) {
        log.warn('%s to "%s", refused service "%s": %s'
        , error.streamOnly ? 'Closing a stream of the ADB tunnel' : 'Closing the ADB tunnel'
        , serial, error.service, error.message)
      }
      else {
        log.warn('Closing the ADB tunnel to "%s": %s', serial, error.message)
      }
    }
  }

  function finishStartup(session: Session) {
    if (!session.starting) {
      return
    }
    session.starting = false
    delete session.releaseReservation
    starting.delete(session.target.serial)
  }

  function acquire(serial: string) {
    const use = uses.get(serial) ?? {opening: 0, holders: new Map<string, number>()}
    use.opening++
    uses.set(serial, use)
  }

  function adopt(target: Target) {
    const use = uses.get(target.serial)
    if (!use) {
      return
    }
    use.opening--
    use.holders.set(target.reservationId, (use.holders.get(target.reservationId) ?? 0) + 1)
    // This session now holds the reservation, or the waiting turn-off belongs to an ended one.
    delete use.waitingToken
    if (target.remoteStartedHere) {
      use.started = target
    }
    // Remote ADB that is already on under a newer reservation belongs to its owner, even while a
    // tunnel of the previous reservation has not noticed the release yet.
    else if (use.started && use.started.reservationId !== target.reservationId) {
      delete use.started
    }
  }

  // Ends a session's use of its device: `target` is the one it adopted, if it got that far.
  // Remote ADB goes off once no session of the reservation it was turned on for is open or
  // starting, with the token of the session that ended last; tunnels of an older reservation
  // that have not noticed its release yet do not keep it on. The serial stays busy until STF
  // answers, so a new tunnel cannot start Remote ADB only to lose it to this call.
  function release(serial: string, token: string, target?: Target): Promise<void> | undefined {
    const use = uses.get(serial)
    if (!use) {
      return undefined
    }
    if (target) {
      const left = (use.holders.get(target.reservationId) ?? 1) - 1
      if (left > 0) {
        use.holders.set(target.reservationId, left)
      }
      else {
        use.holders.delete(target.reservationId)
      }
    }
    else {
      use.opening--
    }
    const {started, waitingToken} = use
    const owned = started && target?.reservationId === started.reservationId
    const idle = use.opening === 0 && (!started || !use.holders.has(started.reservationId))
    if (idle) {
      delete use.started
      delete use.waitingToken
    }
    // A starting session may still adopt this Remote ADB, or fail with a token that cannot stop it.
    else if (owned && !use.holders.has(started.reservationId)) {
      use.waitingToken = token
    }
    if (use.opening === 0 && use.holders.size === 0) {
      uses.delete(serial)
    }
    if (!idle || !started || !options.access.stopRemote) {
      return undefined
    }
    stopping.add(serial)
    const cleanup = options.access.stopRemote(owned ? token : waitingToken ?? token, started)
      .catch(() => log.warn('STF did not confirm that Remote ADB was turned off'))
      .finally(() => {
        stopping.delete(serial)
        cleanups.delete(cleanup)
      })
    cleanups.add(cleanup)
    return cleanup
  }

  function closeSession(session: Session, destroyHandshake = true) {
    if (session.state === 'closed') {
      return
    }
    session.state = 'closed'
    sessions.delete(session.id)
    const {token} = session
    session.token = ''
    session.ticket = ''
    session.controlToken = ''
    session.timers.forEach(timer => clearTimeout(timer))
    session.guard?.destroy()
    session.stream?.destroy()
    session.ws?.terminate()
    session.tcp?.destroy()
    if (destroyHandshake) {
      session.handshake?.destroy()
    }
    if (!session.releaseReservation) {
      finishStartup(session)
      return release(session.target.serial, token, session.target)
    }
    const cleanup = session.releaseReservation()
      .catch(() => log.warn('STF did not confirm release of an unconfirmed ADB reservation'))
      .then(() => {
        finishStartup(session)
        return release(session.target.serial, token, session.target)
      })
      .finally(() => {
        cleanups.delete(cleanup)
      })
    cleanups.add(cleanup)
    return cleanup
  }

  function validateOrigin(req: IncomingMessage) {
    if (req.headers.origin !== undefined && req.headers.origin !== publicUrl.origin) {
      throw new HttpError(403, 'Origin is not allowed')
    }
  }

  async function openSession(req: IncomingMessage, res: ServerResponse) {
    const token = bearer(req)
    const deadline = performance.now() + reservationTimeoutMs
    const remaining = () => {
      const time = Math.floor(deadline - performance.now())
      if (time < 1) {
        throw new HttpError(504, 'Authorization timed out')
      }
      return time
    }

    // Bound body reads and access checks separately from the authorized session
    // capacity. The whole opening still shares one deadline.
    if (preAuthRequests >= PRE_AUTH_REQUEST_LIMIT) {
      throw new HttpError(503, 'Too many requests awaiting authorization')
    }
    preAuthRequests++
    let details: Awaited<ReturnType<typeof readBody>>
     , open: PreparedOpen
     , session: Session | undefined
     , reservation: Promise<Target> | undefined
     , adopted: Target | undefined
    try {
      details = await readBody(req, Math.min(REQUEST_BODY_TIMEOUT_MS, remaining()))
      if (closing || req.aborted || res.destroyed) {
        throw new HttpError(503, 'Request is no longer available')
      }
      const {serial, adbKeyFingerprints} = details
      open = await authorize(
        signal => options.access.prepare(token, serial, signal, adbKeyFingerprints), remaining())
    }
    finally {
      preAuthRequests--
    }
    const {serial, startupConfirmation} = details
    if (closing || req.aborted || res.destroyed) {
      throw new HttpError(503, 'Request is no longer available')
    }
    if (sessions.size + openingSessions >= maxSessions) {
      throw new HttpError(503, 'Session limit reached')
    }
    if (starting.has(serial)) {
      throw new HttpError(409, 'An ADB connection is already starting for this device',
        'device_busy')
    }
    if (stopping.has(serial)) {
      throw new HttpError(409, 'The last ADB connection to this device is still closing',
        'device_busy')
    }
    const openTimeout = remaining()
    openingSessions++
    starting.add(serial)
    acquire(serial)
    let cleanupPending = false
    try {
      // Keep the reservation request alive if the CLI has disconnected. The
      // exact reservation must be known before it can be rolled back.
      const {releaseReservation, ...target} = await authorize(signal => {
        reservation = open(signal).then(async acquired => {
          adopted = acquired
          adopt(acquired)
          if (signal.aborted) {
            await acquired.releaseReservation?.()
            signal.throwIfAborted()
          }
          return acquired
        })
        return reservation
      }, openTimeout)
      if (closing || req.aborted || res.destroyed) {
        await releaseReservation?.()
        throw new HttpError(503, 'Request is no longer available')
      }
      const now = Date.now()
      session = {
        id: secret(), token, target, ticket: secret(), controlToken: secret(), state: 'pending'
        , starting: true, startupConfirmation, ...(releaseReservation ? {releaseReservation} : {})
        , expiresAt: now + Math.min(ticketTtlMs, sessionTtlMs), deadline: now + sessionTtlMs
        , timers: []
      }
      const current = session
      sessions.set(current.id, current)
      res.once('close', () => {
        if (!res.writableFinished) {
          closeSession(current)
        }
      })
      current.timers.push(setTimeout(() => {
        if (current.state === 'pending' || current.state === 'claimed') {
          closeSession(current)
        }
      }, current.expiresAt - now))
      current.timers.push(setTimeout(() => closeSession(current), sessionTtlMs))
      const websocketUrl = new URL(`${sessionsPath}/${current.id}/stream`, publicUrl)
      websocketUrl.protocol = publicUrl.protocol === 'https:' ? 'wss:' : 'ws:'
      respond(res, 201, {
        id: current.id, serial, websocketUrl: websocketUrl.href
        , ticket: current.ticket, controlToken: current.controlToken
        , expiresAt: new Date(current.expiresAt).toISOString()
        , sessionExpiresAt: new Date(current.deadline).toISOString()
        , ...(startupConfirmation ? {startupConfirmation} : {})
      })
    }
    catch (error) {
      if (session) {
        await closeSession(session)
      }
      else if (reservation) {
        // The authorization timer may respond before the underlying STF
        // operation has cancelled its reservation.
        cleanupPending = true
        const cleanup = reservation.catch(() => {}).then(() => {
          starting.delete(serial)
          openingSessions--
          return release(serial, token, adopted)
        })
          .finally(() => {
            cleanups.delete(cleanup)
          })
        cleanups.add(cleanup)
      }
      else {
        starting.delete(serial)
        release(serial, token, adopted)
      }
      throw error
    }
    finally {
      if (!cleanupPending) {
        openingSessions--
      }
    }
  }

  const server = http.createServer(async(req, res) => {
    try {
      if (closing) {
        throw new HttpError(503, 'Gateway is shutting down')
      }
      validateOrigin(req)
      const url = new URL(req.url ?? '/', 'http://gateway.invalid')
      if (url.search) {
        throw new HttpError(400, 'Query parameters are not accepted')
      }
      // The STF app uses a separate service token for this snapshot.
      if (req.method === 'GET' && req.url === '/internal/v1/active') {
        if (!internalToken) {
          throw new HttpError(404, 'Route not found')
        }
        if (!equalSecret(bearer(req), internalToken)) {
          throw new HttpError(401, 'Invalid gateway status credential')
        }
        const devices = []
        for (const session of sessions.values()) {
          if (session.state === 'active' && !session.starting) {
            const {target} = session
            const {serial, email, reservationId} = target
            devices.push({serial, ownerEmail: email, reservationId})
          }
        }
        respond(res, 200, {devices})
        return
      }
      if (req.method === 'GET' && url.pathname === '/healthz') {
        respond(res, 200, {status: 'ok'})
        return
      }
      if (req.method === 'GET' && url.pathname === `${prefix}/v1/devices`) {
        const token = bearer(req)
        const devices = await authorize(signal => options.access.list(token, signal))
        if (!res.destroyed) {
          respond(res, 200, {devices})
        }
        return
      }
      if (req.method === 'POST' && url.pathname === sessionsPath) {
        const opening = openSession(req, res)
        sessionRequests.add(opening)
        try {
          await opening
        }
        finally {
          sessionRequests.delete(opening)
        }
        return
      }
      if (req.method === 'DELETE' && url.pathname.startsWith(`${sessionsPath}/`)) {
        const id = url.pathname.slice(sessionsPath.length + 1)
        const session = sessions.get(id)
        if (!session || !equalSecret(bearer(req), session.controlToken)) {
          throw new HttpError(404, 'Session not found')
        }
        await closeSession(session)
        respond(res, 200, {closed: true})
        return
      }
      if (req.method === 'POST' && url.pathname.startsWith(`${sessionsPath}/`) &&
          url.pathname.endsWith('/ready')) {
        const id = url.pathname.slice(sessionsPath.length + 1, -'/ready'.length)
        const session = sessions.get(id)
        if (!session || !session.startupConfirmation ||
            !equalSecret(bearer(req), session.controlToken)) {
          throw new HttpError(404, 'Session not found')
        }
        if (session.state !== 'active' || session.ws?.readyState !== WebSocket.OPEN) {
          throw new HttpError(409, 'ADB stream is not connected')
        }
        finishStartup(session)
        respond(res, 200, {ready: true})
        return
      }
      throw new HttpError(404, 'Route not found')
    }
    catch (error) {
      if (!res.destroyed && !res.headersSent) {
        errorResponse(res, error)
      }
    }
  })

  server.headersTimeout = 5000
  server.requestTimeout = 10000
  server.keepAliveTimeout = 5000
  server.maxConnections = maxSessions * 4 + 32
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('clientError', (_error, socket) => socket.destroy())

  function rejectUpgrade(socket: Duplex, error: unknown) {
    if (socket.destroyed) {
      return
    }
    const status = error instanceof HttpError ? error.status : 502
    const description = http.STATUS_CODES[status] ?? 'Error'
    socket.end(`HTTP/1.1 ${status} ${description}\r\n` +
      'Connection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n')
  }

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    let session: Session | undefined
    let claimed = false
    try {
      validateOrigin(req)
      const url = new URL(req.url ?? '/', 'http://gateway.invalid')
      const pathStart = `${sessionsPath}/`
      if (closing || req.method !== 'GET' || url.search || !url.pathname.startsWith(pathStart) ||
          !url.pathname.endsWith('/stream')) {
        throw new HttpError(404, 'Stream not found')
      }
      if (req.headers.upgrade?.toLowerCase() !== 'websocket' ||
          req.headers['sec-websocket-version'] !== '13' ||
          !/^[+/0-9A-Za-z]{22}==$/.test(String(req.headers['sec-websocket-key'] ?? ''))) {
        throw new HttpError(400, 'A valid WebSocket upgrade is required')
      }
      const id = url.pathname.slice(pathStart.length, -'/stream'.length)
      session = sessions.get(id)
      if (!session || session.state !== 'pending' || Date.now() >= session.expiresAt ||
          !equalSecret(bearer(req), session.ticket)) {
        throw new HttpError(401, 'Ticket is invalid or has already been used')
      }
      // Consume before the first await: two upgrades can never share one ticket.
      session.state = 'claimed'
      session.ticket = ''
      session.handshake = socket
      claimed = true
      const current = session
      socket.once('close', () => closeSession(current))
      const checked = session
      await authorize(signal => options.access.check(checked.token, checked.target, signal))
      if (!sessions.has(session.id) || socket.destroyed) {
        throw new HttpError(410, 'Session has ended')
      }
      const tcp = net.createConnection({host: session.target.host, port: session.target.port})
      session.tcp = tcp
      tcp.on('error', () => closeSession(current))
      tcp.once('close', () => closeSession(current))
      await bounded(new Promise<void>((resolve, reject) => {
        tcp.once('connect', resolve)
        tcp.once('error', reject)
      }), CONNECT_TIMEOUT_MS)
      if (!sessions.has(session.id) || socket.destroyed) {
        throw new HttpError(410, 'Session has ended')
      }
      tcp.setNoDelay(true)
      wss.handleUpgrade(req, socket, head, ws => {
        if (current.state === 'closed') {
          ws.terminate()
          return
        }
        current.state = 'active'
        delete current.handshake
        current.ws = ws
        if (current.startupConfirmation) {
          current.timers.push(setTimeout(() => {
            if (current.starting) {
              closeSession(current)
            }
          }, startupTtlMs))
        }
        else {
          finishStartup(current)
        }
        let alive = true
        let checking = false
        ws.on('pong', () => {
          alive = true
        })
        ws.on('error', () => closeSession(current))
        ws.once('close', () => closeSession(current))
        ws.on('message', (_data, binary) => {
          if (!binary) {
            closeSession(current)
          }
        })
        const stream = createWebSocketStream(ws, {highWaterMark: 64 * 1024})
        const guard = createAdbGuard()
        current.stream = stream
        current.guard = guard
        stream.on('error', () => closeSession(current))
        guard.on('refused', error => logRefusal(current.target.serial, error))
        guard.on('error', error => {
          logRefusal(current.target.serial, error)
          closeSession(current)
        })
        stream.pipe(guard).pipe(tcp)
        tcp.pipe(stream)
        current.timers.push(setInterval(() => {
          if (!alive) {
            closeSession(current)
            return
          }
          alive = false
          ws.ping()
        }, 10000))
        current.timers.push(setInterval(() => {
          if (checking || current.state !== 'active') {
            return
          }
          checking = true
          authorize(signal => options.access.check(current.token, current.target, signal))
            .catch(() => closeSession(current))
            .finally(() => {
              checking = false
            })
        }, pollMs))
      })
    }
    catch (error) {
      // A failed competing upgrade must not revoke the legitimate connection.
      rejectUpgrade(socket, error)
      if (claimed && session) {
        closeSession(session, false)
      }
    }
  }
  server.on('upgrade', (req, socket, head) => {
    // eslint-disable-next-line no-void -- fire and forget: upgrade() catches its own errors
    void upgrade(req, socket, head)
  })

  return {
    server
    , async close() {
      closing = true
      for (const session of sessions.values()) {
        closeSession(session)
      }
      for (const socket of sockets) {
        socket.destroy()
      }
      await Promise.allSettled(sessionRequests)
      await Promise.allSettled(cleanups)
      await new Promise<void>(resolve => {
        wss.close(() => resolve())
      })
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve())
        })
      }
    }
  }
}
