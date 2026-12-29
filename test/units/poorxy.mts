import http from 'node:http'
import net, {type AddressInfo} from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'
import {once} from 'node:events'
import {WebSocket, WebSocketServer} from 'ws'

import poorxy from '../../lib/units/poorxy/index.js'
import {onLoopback} from '../helpers/on-loopback.mts'

describe('poorxy', function() {
  var target: http.Server, server: http.Server, origin: string
  let sockets: WebSocketServer, partialHeaders: http.OutgoingHttpHeaders

  before(function(done) {
    target = http.createServer(function(req, res) {
      if (/\/(cut|reset)$/.test(req.url || '')) {
        res.writeHead(200, partialHeaders)
        // Leave the proxy time to pass the first part on, a reset can overtake it
        res.write('partial', () => setTimeout(() => req.url?.endsWith('/reset') ?
          req.socket.resetAndDestroy() : res.destroy(), 50))
        return
      }
      res.end(req.url)
    })
    sockets = new WebSocketServer({server: target})
    sockets.on('connection', (socket, req) => {
      socket.send(JSON.stringify({url: req.url, headers: req.headers}))
      socket.close()
    })
    target.listen(0, '127.0.0.1', function() {
      var targetUrl = 'http://127.0.0.1:' + (target.address() as AddressInfo).port
      var createServer = http.createServer
      var stub = sinon.stub(http, 'createServer').callsFake(function(app) {
        server = onLoopback(createServer.call(http, app))
        return server
      })

      try {
        poorxy({
          port: 0
        , authUrl: targetUrl + '/auth-target'
        , storagePluginImageUrl: targetUrl + '/image-target'
        , storagePluginApkUrl: targetUrl + '/apk-target'
        , storageUrl: targetUrl + '/storage-target'
        , apiUrl: targetUrl + '/api-target'
        , appUrl: targetUrl + '/app-target'
        , websocketUrl: targetUrl
        , iosScreenRoutes: {'/ios/ios-0123456789ab/screen': targetUrl + '/'}
        , adbGatewayUrl: targetUrl + '/gateway-target'
        })
      }
      finally {
        stub.restore()
      }

      server.once('listening', function() {
        origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
        done()
      })
    })
  })

  after(function(done) {
    sockets.close()
    server.close(function() {
      target.close(done)
    })
  })

  it('should give a big upload hours to arrive', function() {
    expect(server.requestTimeout).to.be.at.least(12 * 60 * 60 * 1000)
  })

  ;[
    ['a declared length', {'Content-Length': 100}]
  , ['chunks', {}]
  ].forEach(([name, headers]) => {
    ['cut', 'reset'].forEach(way => {
      it(`fails a response with ${name} when the service connection is ${way}`, async function() {
        partialHeaders = headers as http.OutgoingHttpHeaders
        // Not fetch(): on Node.js 22 it takes a cut response with chunks for a complete one
        const [response] = await once(http.get(origin + '/s/blob/id/' + way), 'response')
        expect(response.statusCode).to.equal(200)
        response.on('error', () => {})
        response.resume()
        await new Promise(resolve => response.once('close', resolve))
        expect(response.complete).to.equal(false)
      })
    })
  })

  ;[
    ['/auth/', '/auth-target']
  , ['/auth/mock/?next=devices', '/auth-target']
  , ['/static/auth/mock/style.css', '/auth-target']
  , ['/s/image/id/image.png', '/image-target']
  , ['/s/apk/id/app.apk/manifest', '/apk-target']
  , ['/s/upload/apk', '/storage-target']
  , ['/api/v1/devices', '/api-target']
  , ['/adb-tunnel/v1/devices', '/gateway-target']
  , ['/adb-tunnels', '/app-target']
  , ['/socket.io/?EIO=4&transport=polling', '']
  , ['/', '/app-target']
  ].forEach(function(route) {
    it('should proxy ' + route[0] + ' to ' + route[1], async function() {
      var response = await fetch(origin + route[0], {method: 'POST'})
      expect(response.status).to.equal(200)
      expect(await response.text()).to.equal(route[1]! + route[0]!)
    })
  })

  ;[
    ['/ios/ios-0123456789ab/screen', '/']
  , ['/socket.io/?EIO=4&transport=websocket', '/socket.io/?EIO=4&transport=websocket']
  , ['/adb-tunnel/v1/sessions/id/stream', '/gateway-target/adb-tunnel/v1/sessions/id/stream']
  ].forEach(([route, expected]) => {
    it('forwards the authenticated WebSocket at ' + route, async() => {
      const ws = new WebSocket(origin.replace('http:', 'ws:') + route, {
        headers: {Origin: origin, Cookie: 'session=test-session', Authorization: 'Bearer test'}
      })
      const message = once(ws, 'message')
      const closed = once(ws, 'close')
      const [data] = await message
      const forwarded = JSON.parse(data.toString())
      expect(forwarded.url).to.equal(expected)
      expect(forwarded.headers.origin).to.equal(origin)
      expect(forwarded.headers.cookie).to.equal('session=test-session')
      expect(forwarded.headers.authorization).to.equal('Bearer test')
      await closed
    })
  })

  it('rejects unknown iOS screen routes instead of opening another backend', async() => {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ios/ios-ffffffffffff/screen')
    const [error] = await once(ws, 'error')
    expect(error.message).to.contain('404')
  })
})

describe('poorxy ADB gateway route', function() {
  const servers: http.Server[] = []

  async function start(handler: http.RequestListener, gateway: boolean) {
    const target = http.createServer(handler)
    target.listen(0, '127.0.0.1')
    await once(target, 'listening')
    const url = 'http://127.0.0.1:' + (target.address() as AddressInfo).port
    const server = poorxy({
      port: 0, authUrl: url, storagePluginImageUrl: url, storagePluginApkUrl: url
    , storageUrl: url, apiUrl: url, appUrl: url + '/app-target', websocketUrl: url
    , ...gateway ? {adbGatewayUrl: url} : {}
    })
    await once(server, 'listening')
    servers.push(server, target)
    return (server.address() as AddressInfo).port
  }

  afterEach(function() {
    for (const server of servers.splice(0)) {
      server.close()
      server.closeAllConnections()
    }
  })

  it('is absent without a gateway', async function() {
    const port = await start((req, res) => {
      res.setHeader('Content-Type', 'text/plain')
      res.end(req.url)
    }, false)
    const response = await fetch('http://127.0.0.1:' + port + '/adb-tunnel/v1/devices')
    expect(await response.text()).to.equal('/app-target/adb-tunnel/v1/devices')
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/adb-tunnel/v1/sessions/id/stream')
    const [error] = await once(ws, 'error')
    expect(error.message).to.contain('404')
  })

  it('ends the upgrade when the client resets its connection', async function() {
    const port = await start((req, res) => res.end('alive'), true)
    const upgraded = once(servers[1]!, 'upgrade')
    const client = net.connect(port, '127.0.0.1')
    client.write('GET /adb-tunnel/v1/sessions/id/stream HTTP/1.1\r\nHost: localhost\r\n' +
      'Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    const [, upstream] = await upgraded
    const ended = once(upstream.resume(), 'end')
    client.resetAndDestroy()
    await ended
    const response = await fetch('http://127.0.0.1:' + port + '/adb-tunnel/v1/devices')
    expect(await response.text()).to.equal('alive')
  })

  ;[
    ['/adb-tunnel/v1/sessions', 'before the answer']
  , ['/api/v1/user/devices', 'before the answer']
  , ['/', 'before the answer']
  , ['/s/blob/id/app.apk', 'midway']
  ].forEach(([path, moment]) => {
    it(`tells the service behind ${path} when the client leaves ${moment}`, async function() {
      let received: (res: http.ServerResponse) => void
      const request = new Promise<http.ServerResponse>(resolve => {
        received = resolve
      })
      const port = await start((req, res) => {
        req.resume()
        req.once('end', () => received(res))
      }, path === '/adb-tunnel/v1/sessions')
      const client = http.request({port, method: 'POST', path})
      client.on('error', () => {})
      client.end('{}')
      const res = await request
      const closed = once(res, 'close', {signal: AbortSignal.timeout(1500)})
      if (moment === 'midway') {
        const answer = once(client, 'response')
        res.write('partial')
        await answer
      }
      client.destroy()
      await closed
      expect(res.writableFinished).to.equal(false)
    })
  })
})

describe('poorxy early answers', function() {
  const servers: http.Server[] = []

  async function start(handler: http.RequestListener) {
    const target = http.createServer(handler)
    target.listen(0, '127.0.0.1')
    await once(target, 'listening')
    const url = 'http://127.0.0.1:' + (target.address() as AddressInfo).port
    const server = poorxy({
      port: 0, authUrl: url, storagePluginImageUrl: url, storagePluginApkUrl: url
    , storageUrl: url, apiUrl: url, appUrl: url, websocketUrl: url
    })
    await once(server, 'listening')
    servers.push(server, target)
    const client = net.connect((server.address() as AddressInfo).port, '127.0.0.1')
    const result = {answer: '', failed: false}
    client.on('data', data => {
      result.answer += data
    })
    client.on('error', () => {
      result.failed = true
    })
    const closed = new Promise(resolve => client.once('close', resolve))
    const answered = async(text: string) => {
      while (!result.answer.includes(text) && !client.destroyed) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect(result.answer).to.include(text)
    }
    return {client, result, closed, answered}
  }

  // Not all at once, so that the proxy sees the rest arrive after the answer
  async function write(client: net.Socket, size: number) {
    for (let left = size; left > 0; left -= 65536) {
      client.write(Buffer.alloc(Math.min(left, 65536)))
      await new Promise(resolve => setTimeout(resolve, 1))
    }
  }

  const upload = (size: number) =>
    `POST /s/upload/blob HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${size}\r\n\r\n`

  afterEach(function() {
    for (const server of servers.splice(0)) {
      server.close()
      server.closeAllConnections()
    }
  })

  const answers: [string, (res: http.ServerResponse) => void][] = [
    // As the storage units do it
    ['goes on reading', (res: http.ServerResponse) => {
      res.setHeader('Content-Length', 7)
      res.write('refused')
    }]
  , ['closes its connection', (res: http.ServerResponse) => res.end('refused')]
  , ['answers in chunks', (res: http.ServerResponse) => {
      res.write('ref')
      setTimeout(() => res.end('used'), 20)
    }]
  ]
  answers.forEach(([name, answer]) => {
    it(`keeps the client's connection when the service ${name}`, async function() {
      const size = 4e6
      const {client, result, answered} = await start((req, res) => {
        if (req.method === 'GET') {
          res.end('next')
          return
        }
        req.once('data', () => {
          req.resume()
          res.statusCode = 413
          res.setHeader('Connection', 'close')
          answer(res)
        })
      })
      client.write(upload(size))
      await write(client, 1000)
      await answered('used')
      expect(result.answer).to.match(/^HTTP\/1\.1 413 /)
      await write(client, size - 1000)
      client.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n')
      await answered('next')
      expect(result.failed).to.equal(false)
    })
  })

  it('passes on the whole request to a service that answers while it reads', async function() {
    let received = 0
    const {client, answered} = await start((req, res) => {
      res.write('started')
      req.on('data', data => {
        received += data.length
      })
      req.once('end', () => res.end('finished'))
    })
    client.write(upload(1e6))
    await write(client, 1000)
    await answered('started')
    await write(client, 1e6 - 1000)
    await answered('finished')
    expect(received).to.equal(1e6)
  })

  it('closes the connection after the answer when the client asks for it', async function() {
    const {client, closed, answered} = await start((req, res) => {
      res.write('started')
      req.resume().once('end', () => res.end('finished'))
    })
    client.write(upload(2000).replace('\r\n\r\n', '\r\nConnection: close\r\n\r\n'))
    await write(client, 1000)
    await answered('started')
    await write(client, 1000)
    await answered('finished')
    await closed
  })

  it('does not read a refused upload forever', async function() {
    this.timeout(5000)
    const original = globalThis.setTimeout
    const stub = sinon.stub(globalThis, 'setTimeout').callsFake(function(
      callback: () => void, delay?: number
    ) {
      return original(callback, delay === 30000 ? 100 : delay)
    } as never)
    const {client, closed, answered} = await start((req, res) => {
      req.once('data', () => res.writeHead(413).end('refused'))
    })
    client.write(upload(1e12))
    const more = setInterval(() => client.write(Buffer.alloc(1024)), 5)
    try {
      await answered('refused')
      await closed
    }
    finally {
      clearInterval(more)
      client.destroy()
      stub.restore()
    }
  })
})
