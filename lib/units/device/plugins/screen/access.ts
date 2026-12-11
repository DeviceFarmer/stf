import type http from 'node:http'
import WebSocket, {type WebSocketServer} from 'ws'
import {authorizeScreen, normalizeOrigin, type ScreenOwner} from '../../../../util/screen-access.js'

export interface ScreenAccessOptions {
  // trusted STF API that tells who the browser's session or token belongs to
  apiUrl: string
  // the STF web origin the browser must open the socket from
  origin: string
  serial: string
  // the device's current owner, kept by the group plugin's join and leave events
  owner: () => ScreenOwner | null
  // the most a viewer may wait for authorization before its socket is dropped
  timeout?: number
  // how often an open screen is authorized again
  recheckInterval?: number
  log?: {
    info(format: string, ...args: unknown[]): void
    warn(format: string, ...args: unknown[]): void
  }
}

const DEFAULT_TIMEOUT = 6000
const DEFAULT_RECHECK_INTERVAL = 30000
// API checks one device worker runs at a time; more upgrade requests are answered 503
const MAX_PENDING = 8
// a viewer that ignores the close handshake still stops receiving after this
const CLOSE_GRACE = 1000

function sameOwner(a: ScreenOwner | null, b: ScreenOwner | null) {
  return !!a && !!b && a.email === b.email && a.reservationId === b.reservationId
}

function close(ws: WebSocket) {
  ws.close(1008, 'Device access ended')
  setTimeout(() => {
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate()
    }
  }, CLOSE_GRACE).unref()
}

// Upgrades a screen socket only for a viewer the STF API lets see the device under its current
// owner. The socket closes once that owner releases the device or another one takes it, and once
// the viewer fails two checks in a row, such as after losing its session or its rights.
export function gateScreenSockets(
  server: http.Server
, wss: WebSocketServer
, options: ScreenAccessOptions
) {
  const granted = new Map<WebSocket, ScreenOwner>()
  const origin = normalizeOrigin(options.origin) ?? options.origin
  const reportedOrigins = new Set<string>()
  let pending = 0

  function authorize(
    owner: ScreenOwner | null, headers: http.IncomingHttpHeaders, signal: AbortSignal
  ) {
    return authorizeScreen(options.apiUrl, origin, options.serial, owner, headers, 'view', signal)
  }

  function recheck(ws: WebSocket, owner: ScreenOwner, headers: http.IncomingHttpHeaders) {
    const controller = new AbortController()
    let failures = 0
    let checking = false
    const timer = setInterval(() => {
      if (checking) {
        return
      }
      checking = true
      authorize(owner, headers, controller.signal).then(allowed => {
        checking = false
        failures = allowed ? 0 : failures + 1
        // One failure may be the API restarting.
        if (failures >= 2 && granted.delete(ws)) {
          options.log?.info('Closed a screen viewer that may no longer see the device')
          close(ws)
        }
      })
    }, options.recheckInterval ?? DEFAULT_RECHECK_INTERVAL)
    ws.on('close', () => {
      clearInterval(timer)
      controller.abort()
    })
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    if (pending >= MAX_PENDING) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      return
    }
    const requestOrigin = req.headers.origin
    if (requestOrigin !== undefined && requestOrigin !== origin &&
        !reportedOrigins.has(requestOrigin) && reportedOrigins.size < 16) {
      reportedOrigins.add(requestOrigin)
      options.log?.warn('Refusing screen viewers from "%s": only "%s" may open the screen'
      , requestOrigin, origin)
    }
    pending++
    const owner = options.owner()
    const controller = new AbortController()
    const deadline = setTimeout(() => {
      controller.abort()
      socket.destroy()
    }, options.timeout ?? DEFAULT_TIMEOUT)
    authorize(owner, req.headers, controller.signal)
      .then(allowed => {
        pending--
        clearTimeout(deadline)
        if (socket.destroyed) {
          return
        }
        if (!allowed || !sameOwner(owner, options.owner())) {
          options.log?.info('Refused a screen viewer from "%s"', requestOrigin ?? 'no origin')
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
          return
        }
        wss.handleUpgrade(req, socket, head, ws => {
          granted.set(ws, owner!)
          ws.on('close', () => granted.delete(ws))
          recheck(ws, owner!, req.headers)
          wss.emit('connection', ws, req)
        })
      })
  })

  return {
    // Call after every owner change: on join, on leave.
    revoke() {
      const current = options.owner()
      for (const [ws, owner] of granted) {
        if (!sameOwner(owner, current)) {
          granted.delete(ws)
          close(ws)
        }
      }
    }
  }
}
