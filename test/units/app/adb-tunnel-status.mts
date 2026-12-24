import assert from 'node:assert/strict'
import {once} from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import sinon from 'sinon'

import type App from '../../../lib/units/app/index.js'
import jwtutil from '../../../lib/util/jwtutil.js'
import logger from '../../../lib/util/logger.js'
import pathutil from '../../../lib/util/pathutil.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'
import {onLoopback} from '../../helpers/on-loopback.mts'

const endpoint = '/app/api/v1/adb-tunnel/active'
const secret = 'adb-tunnel-status-test'
const gatewayToken = 'adb-gateway~service-secret'
const account = {
  name: 'Test', email: 'browser@example.com', privilege: 'user', groups: {subscribed: ['visible']}
}
const other = {...account, email: 'other@example.com'}
const admin = {...account, email: 'admin@example.com', privilege: 'admin'}
const unsubscribed = {...admin, email: 'unsubscribed@example.com', groups: {subscribed: ['other']}}
const owner = {email: account.email, reservationId: 'current'}
const visible = {serial: 'visible-device', present: true, platform: 'Android'
  , status: 3, ready: true, owner, group: {id: 'visible'}}
const offline = {...visible, serial: 'offline-device', status: 1}
const previousOwner = {...visible, serial: 'reassigned-device'
  , owner: {...owner, email: other.email}}
const rebooked = {
  ...visible, serial: 'rebooked-device', owner: {...owner, reservationId: 'new-reservation'}
}
const hidden = {...visible, serial: 'hidden-device', group: {id: 'hidden'}}
const inactive = {...visible, serial: 'inactive-device'}
const storedDevices = [visible, previousOwner, rebooked, offline, hidden, inactive]

type GatewayOptions = Pick<
  Parameters<typeof App>[0], 'adbTunnelGatewayUrl' | 'adbTunnelGatewayToken'
>

describe('STF browser ADB tunnel status', function() {
  let createApp: typeof App
   , app: http.Server
   , gateway: http.Server
   , gatewayRequests: http.IncomingMessage[]
   , gatewayResponse: unknown
   , lookups: Array<{groups: string[], serials: string[]}>
   , originalEnv: NodeJS.ProcessEnv

  before(async function() {
    const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: {
      async saveUserAfterLogin() {}
      , async loadUser(email: string) {
        return [account, admin, other, unsubscribed].find(user => user.email === email) ?? null
      }
      , async loadAdbTunnelStatusDevices(groups: string[], serials: string[]) {
        lookups.push({groups, serials})
        return storedDevices.filter(device =>
          groups.includes(device.group.id) && serials.includes(device.serial))
      }
    }})
    const authUrl = new URL('../../../lib/units/app/middleware/auth.js', import.meta.url)
    const statusUrl = new URL('../../../lib/units/app/middleware/adb-tunnel-status.js'
    , import.meta.url)
    const appUrl = new URL('../../../lib/units/app/index.js', import.meta.url)
    try {
      const restoreAuth = mockModule(authUrl, {default: (await importFresh(authUrl)).default})
      const restoreStatus = mockModule(statusUrl, {default: (await importFresh(statusUrl)).default})
      try {
        createApp = (await importFresh(appUrl)).default
      }
      finally {
        restoreStatus()
        restoreAuth()
      }
    }
    finally {
      restoreDb()
    }
  })

  function origin(server: http.Server) {
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  }

  async function startApp(gatewayOptions: GatewayOptions = {
    adbTunnelGatewayUrl: origin(gateway), adbTunnelGatewayToken: gatewayToken
  }) {
    const hasBuild = sinon.stub(fs, 'existsSync').callThrough()
    hasBuild.withArgs(pathutil.resource('build')).returns(true)
    const createServer = http.createServer
    const capture = sinon.stub(http, 'createServer').callsFake((app: any) =>
      onLoopback(createServer(app)))
    try {
      app = createApp({
        port: 0, ssid: 'adb-tunnel-status', secret
        , authUrl: '/auth/oauth/', websocketUrl: 'https://stf.example.com/'
        , ...gatewayOptions
      })
    }
    finally {
      capture.restore()
      hasBuild.restore()
    }
    await once(app, 'listening')
  }

  async function login(identity = account) {
    const jwt = jwtutil.encode({payload: identity, secret, header: {exp: Date.now() + 60000}})
    const login = await fetch(`${origin(app)}/?jwt=${encodeURIComponent(jwt)}`, {
      redirect: 'manual'
    })
    assert.equal(login.status, 302)
    return login.headers.getSetCookie().map(cookie => cookie.split(';', 1)[0]!).join('; ')
  }

  beforeEach(async function() {
    originalEnv = process.env
    process.env = {...originalEnv}
    delete process.env.STF_ADB_TUNNEL_GATEWAY_URL
    delete process.env.STF_ADB_TUNNEL_GATEWAY_TOKEN
    lookups = []
    gatewayRequests = []
    gatewayResponse = {devices: [
      {serial: visible.serial, ownerEmail: owner.email, reservationId: owner.reservationId}
      , {serial: previousOwner.serial, ownerEmail: owner.email, reservationId: owner.reservationId}
      , {serial: rebooked.serial, ownerEmail: owner.email, reservationId: 'expired-reservation'}
      , {serial: offline.serial, ownerEmail: owner.email, reservationId: owner.reservationId}
      , {serial: hidden.serial, ownerEmail: owner.email, reservationId: owner.reservationId}
      , {serial: visible.serial, ownerEmail: owner.email, reservationId: 'expired-reservation'}
    ]}
    gateway = http.createServer((req, res) => {
      gatewayRequests.push(req)
      if (req.headers.authorization !== `Bearer ${gatewayToken}`) {
        res.writeHead(401).end('Private gateway authentication error')
        return
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(gatewayResponse))
    }).listen(0, '127.0.0.1')
    await once(gateway, 'listening')
  })

  afterEach(async function() {
    process.env = originalEnv
    await Promise.all([app, gateway].filter(server => server?.listening)
      .map(server => new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
      })))
  })

  it('checks the browser session, device visibility and current owner', async function() {
    process.env.STF_ADB_TUNNEL_GATEWAY_URL = origin(gateway)
    process.env.STF_ADB_TUNNEL_GATEWAY_TOKEN = gatewayToken
    await startApp({})
    const anonymous = await fetch(origin(app) + endpoint, {redirect: 'manual'})
    assert.equal(anonymous.status, 302)
    assert.equal(gatewayRequests.length, 0)

    const headers = {Cookie: await login(), Authorization: 'Bearer browser-token'}
    const state = await fetch(`${origin(app)}/app/api/v1/state.js`, {headers})
    const stateScript = await state.text()
    assert.match(stateScript, /"adbTunnelStatusEnabled":true/)
    assert.ok(!stateScript.includes(gatewayToken))
    assert.ok(!stateScript.includes(origin(gateway)))

    const response = await fetch(origin(app) + endpoint, {headers})
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), {
      devices: [{serial: visible.serial, reservationId: owner.reservationId}]
    })
    assert.deepEqual(lookups, [{
      groups: ['visible']
      , serials: [
        visible.serial, previousOwner.serial, rebooked.serial, offline.serial, hidden.serial
      ]
    }])
    assert.equal(gatewayRequests[0]?.url, '/internal/v1/active')
    assert.equal(gatewayRequests[0]?.headers.authorization, `Bearer ${gatewayToken}`)
    assert.ok(gatewayRequests[0] && !('cookie' in gatewayRequests[0].headers))

    gatewayResponse = {devices: []}
    const cleared = await fetch(origin(app) + endpoint, {headers})
    assert.deepEqual(await cleared.json(), {devices: []})
    assert.equal(lookups.length, 1)

    gatewayResponse = {devices: [null]}
    assert.equal((await fetch(origin(app) + endpoint, {headers})).status, 502)
  })

  it('omits the gateway route and polling flag when disabled', async function() {
    await startApp({})
    const headers = {Cookie: await login()}
    const state = await fetch(`${origin(app)}/app/api/v1/state.js`, {headers})
    assert.doesNotMatch(await state.text(), /adbTunnelStatusEnabled/)
    assert.equal((await fetch(origin(app) + endpoint, {headers})).status, 404)
    assert.equal(gatewayRequests.length, 0)
  })

  const badgeDisabledCases = [
    {reason: 'missing'}
    , {reason: 'empty', token: ''}
    , {reason: 'malformed', token: 'private-test-credential\n'}
    , {reason: 'too long', token: 'a'.repeat(4090)}
  ]
  badgeDisabledCases.forEach(({reason, token}) => {
    it(`keeps STF usable when the gateway token is ${reason}`, async function() {
      process.env.STF_ADB_TUNNEL_GATEWAY_URL = origin(gateway)
      if (typeof token === 'string') {
        process.env.STF_ADB_TUNNEL_GATEWAY_TOKEN = token
      }
      const warnings: string[] = []
      const captureWarning = (entry: logger.Entry) => {
        if (entry.tag === 'app' && entry.priority === logger.Level.WARNING) {
          warnings.push(entry.message)
        }
      }
      logger.on('entry', captureWarning)
      try {
        await startApp({})
      }
      finally {
        logger.off('entry', captureWarning)
      }
      assert.deepEqual(warnings, [
        'ADB tunnel status disabled. Configure a valid STF_ADB_TUNNEL_GATEWAY_TOKEN.'
      ])
      const headers = {Cookie: await login()}
      const state = await fetch(`${origin(app)}/app/api/v1/state.js`, {headers})
      assert.equal(state.status, 200)
      assert.doesNotMatch(await state.text(), /adbTunnelStatusEnabled/)
      assert.equal((await fetch(origin(app) + endpoint, {headers})).status, 404)
      assert.equal(gatewayRequests.length, 0)
    })
  })

  it('keeps the gateway rejection private when its token is rejected', async function() {
    await startApp({adbTunnelGatewayUrl: origin(gateway), adbTunnelGatewayToken: 'wrong-token'})
    const headers = {Cookie: await login(), Authorization: `Bearer ${gatewayToken}`}
    const response = await fetch(origin(app) + endpoint, {headers})
    assert.equal(response.status, 502)
    assert.equal(await response.text(), 'Bad Gateway')
    assert.equal(gatewayRequests.length, 1)
    assert.equal(gatewayRequests[0]?.headers.authorization, 'Bearer wrong-token')
    assert.equal(lookups.length, 0)
  })

  it('limits reservations to devices visible to users and administrators', async function() {
    await startApp()
    const expected = {devices: [{serial: visible.serial, reservationId: owner.reservationId}]}
    const headers = {Cookie: await login(other)}
    const response = await fetch(origin(app) + endpoint, {headers})
    assert.deepEqual(await response.json(), expected)

    headers.Cookie = await login(admin)
    const asAdmin = await fetch(origin(app) + endpoint, {headers})
    assert.deepEqual(await asAdmin.json(), expected)

    headers.Cookie = await login(unsubscribed)
    const withoutGroup = await fetch(origin(app) + endpoint, {headers})
    assert.deepEqual(await withoutGroup.json(), {devices: []})
  })

  it('ignores legacy gateway entries without a reservation identity', async function() {
    await startApp()
    gatewayResponse = {devices: [{serial: visible.serial, ownerEmail: owner.email}]}
    const headers = {Cookie: await login(other)}
    const response = await fetch(origin(app) + endpoint, {headers})
    assert.deepEqual(await response.json(), {devices: []})
    assert.equal(lookups.length, 0)
  })
})
