import cookieSession from 'cookie-session'
import type express from 'express'
import type {
  WebsocketMiddlewareNext
, WebsocketMiddlewareSocket
} from '../../../types/units-websocket.js'

export default function(options: CookieSessionInterfaces.CookieSessionOptions) {
  var session = cookieSession(options)
  return function(socket: WebsocketMiddlewareSocket, next: WebsocketMiddlewareNext) {
    var req = socket.request
    // There is no response to a websocket, but an invalid cookie makes the session clear it
    var res = Object.assign(Object.create(null), {getHeader() {}, setHeader() {}})
    session(req as express.Request, res, next as express.NextFunction)
  }
}
