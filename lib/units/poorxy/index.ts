/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import http from 'http'

import express from 'express'
import httpProxy from 'http-proxy'

import logger from '../../util/logger.js'
import {UPLOAD_TIMEOUT} from '../storage/form.js'

interface PoorxyOptions {
  port: number
  appUrl: string
  apiUrl: string
  authUrl: string
  storageUrl: string
  storagePluginImageUrl: string
  storagePluginApkUrl: string
  websocketUrl: string
  iosScreenRoutes?: Record<string, string>
  adbGatewayUrl?: string
}

// How long to go on reading an upload after its answer
const DISCARD_TIMEOUT = 30000

export default function(options: PoorxyOptions) {
  var log = logger.createLogger('poorxy')
  var app = express()
  var server = http.createServer(app)
  server.requestTimeout = UPLOAD_TIMEOUT
  var proxy = httpProxy.createProxyServer()
  const routes = options.iosScreenRoutes || {}
  const adbGatewayUrl = options.adbGatewayUrl
  for (const [route, target] of Object.entries(routes)) {
    const url = new URL(target)
    if (!/^\/ios\/ios-[a-f0-9]{12}\/screen$/.test(route) ||
        url.protocol !== 'http:' || url.hostname !== '127.0.0.1' ||
        url.pathname !== '/' || url.search || url.username || url.password) {
      throw new Error('iOS screen routes must point to a loopback HTTP listener')
    }
  }

  proxy.on('error', function(err, _req, response) {
    log.error('Proxy had an error', err.stack)
    if (response && 'writeHead' in response) {
      if (response.headersSent) {
        // Ending it would make a partial response look complete
        if (!response.writableEnded) {
          response.destroy()
        }
        return
      }
      response.writeHead(502)
      response.end()
    }
    else {
      response?.destroy()
    }
  })

  // http-proxy leaves the client waiting when the service cuts its response midway without an
  // error. Cut the client's response too.
  proxy.on('proxyRes', function(proxyRes, _req, res) {
    proxyRes.once('close', function() {
      if (!proxyRes.complete) {
        res.destroy()
      }
    })
  })

  // A service may refuse an upload early. Closing the client's connection then, as the service asks
  // for its own one, resets it, and a browser that is still sending loses the answer. So keep it,
  // and read and drop the rest of the upload for a while. A client that asked to close it may wait
  // for that.
  proxy.on('proxyRes', function(proxyRes, req) {
    if (req.complete || /\bclose\b/i.test(req.headers.connection || '')) {
      return
    }
    proxyRes.headers.connection = 'keep-alive'
    proxyRes.once('end', function() {
      if (req.complete || req.destroyed) {
        return
      }
      req.unpipe()
      req.resume()
      const timer = setTimeout(() => req.destroy(), DISCARD_TIMEOUT)
      req.once('close', () => clearTimeout(timer))
    })
  })

  // http-proxy only notices a client that leaves while it still sends its request. Tell the
  // service later too, so that it can stop working on an answer nobody gets. The ADB gateway
  // gives a device it has just reserved back then.
  proxy.on('proxyReq', function(proxyReq, _req, res) {
    res.once('close', function() {
      if (!res.writableFinished) {
        proxyReq.destroy()
      }
    })
  })

  server.on('upgrade', function(req, socket, head) {
    // Until the service accepts the upgrade nothing else listens for errors, and the ADB
    // gateway takes a while. A client that resets its connection then must not stop the proxy.
    socket.on('error', function(err) {
      log.warn('Client connection failed: %s', err.message)
      socket.destroy()
    })

    const target = routes[req.url || '']
    if (target) {
      req.url = '/'
      proxy.ws(req, socket, head, {target})
    }
    else if (req.url?.startsWith('/socket.io/')) {
      proxy.ws(req, socket, head, {target: options.websocketUrl})
    }
    else if (adbGatewayUrl && req.url?.startsWith('/adb-tunnel/')) {
      proxy.ws(req, socket, head, {target: adbGatewayUrl})
    }
    else {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
    }
  })

  proxy.on('proxyReqWs', function(proxyReq, _req, socket) {
    socket.once('error', function() {
      proxyReq.destroy()
    })
  })

  app.set('strict routing', true)
  app.set('case sensitive routing', true)
  app.set('trust proxy', true)

  app.disable('x-powered-by')

  app.use('/socket.io', function(req, res) {
    // Keep the original path for Engine.IO HTTP polling as well as upgrades.
    req.url = req.originalUrl
    proxy.web(req, res, {target: options.websocketUrl})
  })

  ;['/static/auth/{*path}', '/auth/{*path}'].forEach(function(route) {
    app.all(route, function(req, res) {
      proxy.web(req, res, {
        target: options.authUrl
      })
    })
  })

  ;['/s/image/{*path}'].forEach(function(route) {
    app.all(route, function(req, res) {
      proxy.web(req, res, {
        target: options.storagePluginImageUrl
      })
    })
  })

  ;['/s/apk/{*path}'].forEach(function(route) {
    app.all(route, function(req, res) {
      proxy.web(req, res, {
        target: options.storagePluginApkUrl
      })
    })
  })

  ;['/s/{*path}'].forEach(function(route) {
    app.all(route, function(req, res) {
      proxy.web(req, res, {
        target: options.storageUrl
      })
    })
  })

  ;['/api/{*path}'].forEach(function(route) {
    app.all(route, function(req, res) {
      proxy.web(req, res, {
        target: options.apiUrl
      })
    })
  })

  if (adbGatewayUrl) {
    app.all('/adb-tunnel/{*path}', function(req, res) {
      proxy.web(req, res, {
        target: adbGatewayUrl
      })
    })
  }

  app.use(function(req, res) {
    proxy.web(req, res, {
      target: options.appUrl
    })
  })

  server.listen(options.port)
  log.info('Listening on port %d', options.port)
  return server
}
