import type http from 'node:http'
import WebSocket, {type WebSocketServer} from 'ws'
import {authorizeScreen, type ScreenOwner} from '../../../../util/screen-access.js'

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
  log?: {info(format: string, ...args: unknown[]): void}
}

const DEFAULT_TIMEOUT = 6000
// a viewer that ignores the close handshake still stops receiving after this
const CLOSE_GRACE = 1000

function sameOwner(a: ScreenOwner | null, b: ScreenOwner | null) {
  return !!a && !!b && a.email === b.email && a.reservationId === b.reservationId
}

// Upgrades a screen socket only for a viewer the STF API lets see the device under its current
// owner, and closes the socket once that owner releases the device or another one takes it.
export function gateScreenSockets(
  server: http.Server
, wss: WebSocketServer
, options: ScreenAccessOptions
) {
  const granted = new Map<WebSocket, ScreenOwner>()

  server.on('upgrade', (req, socket, head) => {
    const owner = options.owner()
    const deadline = setTimeout(() => socket.destroy(), options.timeout ?? DEFAULT_TIMEOUT)
    socket.on('error', () => socket.destroy())
    authorizeScreen(options.apiUrl, options.origin, options.serial, owner, req.headers, 'view')
      .then(allowed => {
        clearTimeout(deadline)
        if (socket.destroyed) {
          return
        }
        if (!allowed || !sameOwner(owner, options.owner())) {
          options.log?.info('Refused a screen viewer from "%s"', req.headers.origin ?? 'no origin')
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
          return
        }
        wss.handleUpgrade(req, socket, head, ws => {
          granted.set(ws, owner!)
          ws.on('close', () => granted.delete(ws))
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
          ws.close(1008, 'Device access ended')
          setTimeout(() => {
            if (ws.readyState !== WebSocket.CLOSED) {
              ws.terminate()
            }
          }, CLOSE_GRACE).unref()
        }
      }
    }
  }
}
