import EventEmitter, {once} from 'node:events'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import {expect} from 'chai'
import sinon from 'sinon'
import WebSocket, {WebSocketServer} from 'ws'
import lifecycle from '../../lib/util/lifecycle.js'
import {
  gateScreenSockets, type ScreenAccessOptions
} from '../../lib/units/device/plugins/screen/access.js'
import {normalizeOrigin} from '../../lib/util/screen-access.js'
import screenPlugin from '../../lib/units/device/plugins/screen/stream.js'
import {onLoopback} from '../helpers/on-loopback.mts'

const ORIGIN = 'http://stf.test'
const SERIAL = 'emulator-5554'

interface Device {
  serial: string
  owner: {email: string, reservationId: string} | null
  usage: string | null
}

const OWNER = 'owner@stf.test'
const OTHER = 'other@stf.test'
const users: Record<string, {email: string, privilege: string}> = {
  owner: {email: OWNER, privilege: 'user'}
, other: {email: OTHER, privilege: 'user'}
, admin: {email: 'admin@stf.test', privilege: 'admin'}
}

// Answers the two STF API calls authorizeScreen makes, with the session cookie naming the user.
function startApi(device: Device) {
  const server = http.createServer((req, res) => {
    const user = users[/ssid=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? '']
    const reply = (status: number, body: unknown) =>
      res.writeHead(status, {'Content-Type': 'application/json'}).end(JSON.stringify(body))
    if (!user) {
      return reply(401, {success: false})
    }
    if (req.url === '/api/v1/user') {
      return reply(200, {success: true, user})
    }
    if (req.url === `/api/v1/user/devices/${SERIAL}`) {
      return device.owner?.email === user.email ?
        reply(200, {success: true, device}) :
        reply(403, {success: false})
    }
    if (req.url === `/api/v1/devices/${SERIAL}`) {
      return reply(200, {success: true, device})
    }
    return reply(404, {success: false})
  })
  return listen(server)
}

async function listen(server: http.Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {server, port: (server.address() as AddressInfo).port}
}

// Resolves with the open socket, or with the HTTP status that refused it.
function connect(port: number, cookie: string | null, origin = ORIGIN) {
  const headers: Record<string, string> = {}
  if (cookie) {
    headers.Cookie = cookie
  }
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`, {origin, headers})
  return new Promise<WebSocket | number>((resolve, reject) => {
    ws.on('open', () => resolve(ws))
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0)
      ws.terminate()
    })
    ws.on('error', reject)
  })
}

function closed(ws: WebSocket) {
  return new Promise<{code: number, reason: string}>(resolve => {
    ws.on('close', (code, reason) => resolve({code, reason: reason.toString()}))
  })
}

describe('Android screen access', function() {
  const reservation = {email: OWNER, reservationId: 'reservation-1'}
  let device: Device, api: Awaited<ReturnType<typeof startApi>>
  const cleanups: Array<() => void> = []

  beforeEach(async function() {
    device = {serial: SERIAL, owner: reservation, usage: null}
    api = await startApi(device)
  })

  afterEach(function() {
    cleanups.splice(0).forEach(cleanup => cleanup())
    api.server.close()
  })

  async function startGate(overrides: Partial<ScreenAccessOptions> = {}) {
    let owner: Device['owner'] = reservation
    const wss = new WebSocketServer({noServer: true})
    const {server, port} = await listen(http.createServer())
    const gate = gateScreenSockets(server, wss, {
      apiUrl: `http://127.0.0.1:${api.port}`, origin: ORIGIN, serial: SERIAL, owner: () => owner
    , ...overrides
    })
    cleanups.push(() => {
      wss.clients.forEach(ws => ws.terminate())
      server.close()
    })
    return {
      port
    , changeOwner(next: Device['owner']) {
        owner = next
        device.owner = next
        gate.revoke()
      }
    }
  }

  it('lets the owner, an administrator, and anyone during automation see the screen'
  , async function() {
    const {port} = await startGate()
    expect(await connect(port, 'ssid=owner')).to.be.an.instanceOf(WebSocket)
    expect(await connect(port, 'ssid=admin')).to.be.an.instanceOf(WebSocket)
    expect(await connect(port, 'ssid=other')).to.equal(403)
    device.usage = 'automation'
    expect(await connect(port, 'ssid=other')).to.be.an.instanceOf(WebSocket)
  })

  it('refuses a viewer without a session, from another origin, or while nobody owns the device'
  , async function() {
    const {port, changeOwner} = await startGate()
    expect(await connect(port, null)).to.equal(403)
    expect(await connect(port, 'ssid=nobody')).to.equal(403)
    expect(await connect(port, 'ssid=owner', 'http://evil.test')).to.equal(403)
    changeOwner(null)
    expect(await connect(port, 'ssid=owner')).to.equal(403)
    expect(await connect(port, 'ssid=admin')).to.equal(403)
  })

  it('closes the screen when the owner releases the device or another one takes it'
  , async function() {
    const {port, changeOwner} = await startGate()
    const owner = await connect(port, 'ssid=owner') as WebSocket
    const admin = await connect(port, 'ssid=admin') as WebSocket
    const ownerClosed = closed(owner)
    const adminClosed = closed(admin)
    changeOwner(null)
    expect(await ownerClosed).to.deep.equal({code: 1008, reason: 'Device access ended'})
    expect(await adminClosed).to.deep.equal({code: 1008, reason: 'Device access ended'})

    changeOwner(reservation)
    const before = await connect(port, 'ssid=owner') as WebSocket
    const beforeClosed = closed(before)
    changeOwner({email: OTHER, reservationId: 'reservation-2'})
    expect((await beforeClosed).code).to.equal(1008)
  })

  it('keeps the screen open across an owner check that changes nothing', async function() {
    const {port, changeOwner} = await startGate()
    const owner = await connect(port, 'ssid=owner') as WebSocket
    let isClosed = false
    owner.on('close', () => {
      isClosed = true
    })
    changeOwner({...reservation})
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(isClosed).to.be.false
    expect(owner.readyState).to.equal(WebSocket.OPEN)
  })

  it('drops a viewer whose owner changed while it was being authorized', async function() {
    const {port, changeOwner} = await startGate()
    let respond!: () => void
    const answered = new Promise<void>(resolve => {
      respond = resolve
    })
    const listeners = api.server.listeners('request') as http.RequestListener[]
    api.server.removeAllListeners('request')
    api.server.on('request', (req, res) => {
      answered.then(() => listeners.forEach(listener => listener(req, res)))
    })
    const pending = connect(port, 'ssid=owner')
    await new Promise(resolve => setTimeout(resolve, 50))
    changeOwner({...reservation, reservationId: 'reservation-2'})
    device.owner = reservation
    respond()
    expect(await pending).to.equal(403)
  })

  // Holds every API request until release() is called; counts the requests and the aborted ones.
  function holdApi() {
    const listeners = api.server.listeners('request') as http.RequestListener[]
    api.server.removeAllListeners('request')
    const held: Array<() => void> = []
    const state = {requests: 0, aborted: 0, release() {
      held.splice(0).forEach(answer => answer())
    }}
    api.server.on('request', (req, res) => {
      state.requests++
      res.on('close', () => {
        if (!res.writableEnded) {
          state.aborted++
        }
      })
      held.push(() => listeners.forEach(listener => listener(req, res)))
    })
    return state
  }

  it('reads the configured origin the way a browser sends it', async function() {
    expect(normalizeOrigin('HTTPS://STF.example.org:443/')).to.equal('https://stf.example.org')
    expect(normalizeOrigin('http://localhost:7100')).to.equal('http://localhost:7100')
    expect(normalizeOrigin('https://stf.example.org/stf')).to.be.null
    expect(normalizeOrigin('https://stf.example.org/?a')).to.be.null
    expect(normalizeOrigin('https://user@stf.example.org')).to.be.null
    expect(normalizeOrigin('ftp://stf.example.org')).to.be.null
    expect(normalizeOrigin('stf.example.org')).to.be.null
    const {port} = await startGate({origin: 'HTTP://STF.test:80/'})
    expect(await connect(port, 'ssid=owner')).to.be.an.instanceOf(WebSocket)
  })

  it('answers 503 beyond 8 checks at once and aborts a check that runs out of time'
  , async function() {
    const held = holdApi()
    const {port} = await startGate({timeout: 300})
    const viewers = Array.from({length: 8}
    , () => connect(port, 'ssid=owner').catch(() => 'dropped'))
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(held.requests).to.equal(8)
    expect(await connect(port, 'ssid=owner')).to.equal(503)
    expect(await Promise.all(viewers)).to.deep.equal(Array(8).fill('dropped'))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(held.aborted).to.equal(8)
    held.release()
  })

  it('closes a viewer that fails two checks in a row, not one', async function() {
    const {port} = await startGate({recheckInterval: 40})
    const admin = await connect(port, 'ssid=admin') as WebSocket
    const adminClosed = closed(admin)
    const owner = await connect(port, 'ssid=owner') as WebSocket
    let ownerOpen = true
    owner.on('close', () => {
      ownerOpen = false
    })
    // one failed check, as while the API restarts
    users.owner = {...users.owner!, email: 'renamed@stf.test'}
    await new Promise(resolve => setTimeout(resolve, 60))
    users.owner = {...users.owner, email: OWNER}
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(ownerOpen).to.be.true

    users.admin = {...users.admin!, privilege: 'user'}
    try {
      expect(await adminClosed).to.deep.equal({code: 1008, reason: 'Device access ended'})
    }
    finally {
      users.admin = {...users.admin, privilege: 'admin'}
    }
    expect(ownerOpen).to.be.true
  })

  describe('in the screen plugin', function() {
    let observe: sinon.SinonStub

    beforeEach(function() {
      observe = sinon.stub(lifecycle, 'observe')
    })

    afterEach(async function() {
      const stops = observe.args.map(([stop]) => stop)
      observe.restore()
      await Promise.all(stops.map(stop => stop()))
    })

    async function startPlugin(access: boolean) {
      let server!: http.Server
      const createServer = http.createServer
      const capture = sinon.stub(http, 'createServer').callsFake((app: any) => {
        server = onLoopback(createServer(app))
        return server
      })
      const target = {width: 1080, height: 1920, rotation: 0, revision: 'rev-1'}
      const display = Object.assign(new EventEmitter(), {
        target, properties: target, refresh: sinon.stub().resolves()
      })
      const group = new EventEmitter()
      await screenPlugin.invoke({
        serial: SERIAL, screenGrabber: 'auto', screenFrameRate: 0, screenJpegQuality: 80
      , screenCodec: 'jpeg', screenH264BitRate: 4000000, screenH264MaxFps: 60
      , screenH264KeyframeInterval: 2
      , ...access ? {
        screenAccessApiUrl: `http://127.0.0.1:${api.port}`, screenAccessOrigin: ORIGIN
      } : {}
      }, {}, {grabber: 'minicap-apk'}, display, {publicPort: 0}, group
      , {on: () => {}}, {}, Object.assign(new EventEmitter(), {supported: false})
      , {setRotationHandler: () => {}}, {path: null, available: false}, {level: 30})
        .finally(() => capture.restore())
      return {port: (server.address() as AddressInfo).port, group}
    }

    it('follows the group: a viewer joins after the owner does and is closed when they leave'
    , async function() {
      const {port, group} = await startPlugin(true)
      expect(await connect(port, 'ssid=owner')).to.equal(403)
      group.emit('join', reservation)
      const ws = await connect(port, 'ssid=owner') as WebSocket
      const wsClosed = closed(ws)
      group.emit('leave', reservation)
      expect((await wsClosed).code).to.equal(1008)
    })

    it('keeps serving every viewer when no access check is configured', async function() {
      const {port} = await startPlugin(false)
      expect(await connect(port, null, 'http://anywhere.test')).to.be.an.instanceOf(WebSocket)
    })
  })
})
