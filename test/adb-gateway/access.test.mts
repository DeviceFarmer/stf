import assert from 'node:assert/strict'
import http from 'node:http'
import {test} from 'node:test'
import type {TestContext} from 'node:test'

import {StfAccess} from '../../lib/units/adb-gateway/access.js'
import {createGateway} from '../../lib/units/adb-gateway/gateway.js'
import {HttpError, originUrl} from '../../lib/units/adb-gateway/types.js'

const fingerprint = Array(16).fill('ab').join(':')
const unrelatedKey = Array(16).fill('cd').join(':')

async function fixture(t: TestContext) {
  const owner = {email: 'developer@example.test', group: 'user-channel'
    , reservationId: 'reservation-1'}
  const state = {
    email: 'developer@example.test', token: 'private-stf-token', status: 200, redirect: false
  , publishAfterMs: 0, pauseProfile: false, inventory: [] as unknown
  , started: false, address: 'public.example.test:12011', requests: [] as string[]
  , bridgeStatus: 200
  , adbKeys: [{fingerprint}], reserveStatus: 200, reserveDelayMs: 0
  , reserveReceipt: undefined as Promise<void> | undefined
  , deferPublication: false, replaceReservation: false, stopStatus: 200
  , afterStart: undefined as (() => void) | undefined
  , device: {
      serial: 'PHONE-123', platform: 'Android', present: true, status: 3, ready: true
    , remoteConnect: true
    , owner: {...owner} as typeof owner | null
    , provider: {name: 'provider-1', channel: 'provider-channel'}, channel: 'device-channel'
    , remoteConnectUrl: 'public.example.test:12011', automationLeaseId: null as string | null
    }
  }
  let scheduledOwner: typeof owner | undefined
  const server = http.createServer((request, response) => {
    state.requests.push(`${request.method} ${request.url}`)
    if (state.redirect) {
      response.writeHead(302, {Location: 'https://untrusted.example.test'})
      response.end()
      return
    }
    response.setHeader('Content-Type', 'application/json')
    if (request.headers.authorization !== `Bearer ${state.token}` || state.status !== 200) {
      response.writeHead(state.status === 200 ? 401 : state.status)
      response.end(JSON.stringify({success: false, description: state.token}))
      return
    }
    let data: object
    if (request.url === '/api/v1/user') {
      if (state.pauseProfile) {
        return
      }
      data = {user: {email: state.email, privilege: 'admin', adbKeys: state.adbKeys}}
    }
    else if (request.method === 'GET' && request.url?.startsWith('/api/v1/devices?fields=')) {
      data = {devices: state.inventory}
    }
    else if (request.method === 'GET' && request.url === '/api/v1/devices/PHONE-123') {
      data = {device: state.device}
    }
    else if (request.method === 'GET' && request.url === '/api/v1/user/devices/PHONE-123') {
      if (!state.device.owner) {
        if (scheduledOwner) {
          state.device.owner = scheduledOwner
        }
        response.writeHead(403).end(JSON.stringify({success: false}))
        return
      }
      data = {device: state.device}
    }
    else if (request.url === '/api/v1/user/devices/PHONE-123/adbReservation' &&
        request.method === 'POST') {
      if (state.reserveStatus !== 200) {
        response.writeHead(state.reserveStatus).end(JSON.stringify({success: false}))
        return
      }
      const claim = {...owner, reservationId: 'new-adb-reservation'}
      const published = state.replaceReservation ?
        {...claim, reservationId: 'other-reservation'} : claim
      if (state.deferPublication) {
        scheduledOwner = published
      }
      else {
        state.device.owner = published
      }
      data = {owner: claim, deviceChannel: state.device.channel}
      if (state.reserveReceipt) {
        response.flushHeaders()
        state.reserveReceipt.then(() => {
          if (!response.destroyed) {
            response.end(JSON.stringify({success: true, ...data}))
          }
        }).catch(() => {})
        return
      }
      if (state.reserveDelayMs) {
        const timer = setTimeout(() => response.end(JSON.stringify({success: true, ...data})),
          state.reserveDelayMs)
        response.once('close', () => clearTimeout(timer))
        return
      }
    }
    else if (request.url === '/api/v1/user/devices/PHONE-123/remoteConnect' &&
        request.method === 'POST') {
      if (state.bridgeStatus !== 200) {
        response.writeHead(state.bridgeStatus).end(JSON.stringify({success: false}))
        return
      }
      state.started = true
      state.afterStart?.()
      if (state.publishAfterMs) {
        setTimeout(() => {
          state.device.remoteConnect = true
        }, state.publishAfterMs)
      }
      data = {remoteConnectUrl: state.address}
    }
    else if (request.url === '/api/v1/user/devices/PHONE-123/remoteConnect' &&
        request.method === 'DELETE') {
      if (state.stopStatus !== 200) {
        response.writeHead(state.stopStatus).end(JSON.stringify({success: false}))
        return
      }
      state.device.remoteConnect = false
      data = {}
    }
    else if (request.method === 'DELETE' &&
        request.url?.startsWith('/api/v1/user/devices/PHONE-123?')) {
      const {searchParams} = new URL(request.url, 'http://127.0.0.1')
      if (state.device.owner?.reservationId !== searchParams.get('reservationId') ||
          state.device.channel !== searchParams.get('deviceChannel')) {
        response.writeHead(409).end(JSON.stringify({success: false}))
        return
      }
      state.device.owner = null
      data = {}
    }
    else {
      response.writeHead(404)
      response.end(JSON.stringify({success: false}))
      return
    }
    response.end(JSON.stringify({success: true, ...data}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  const port = (server.address() as import('node:net').AddressInfo).port
  const options = {
    stfUrl: `http://127.0.0.1:${port}`
  , providers: {'provider-1': {host: 'provider.internal', adbPorts: [12011, 12015]}}
  }
  return {state, options, access: new StfAccess(options)}
}

test('maps the owned device to a configured internal provider and revalidates its binding',
  async t => {
  const {state, access} = await fixture(t)
  const target = await access.open(state.token, 'PHONE-123')
  assert.equal(state.started, true)
  assert.equal(target.host, 'provider.internal')
  assert.equal(target.port, 12011)
  assert.equal(target.serial, 'PHONE-123')
  assert.equal(target.reservationId, 'reservation-1')
  await access.check(state.token, target)
  state.device.channel = 'replacement-worker'
  await assert.rejects(access.check(state.token, target), /session changed/)
  state.device.channel = 'device-channel'
  state.device.owner!.reservationId = 'replacement-reservation'
  await assert.rejects(access.check(state.token, target), /session changed/)
})

test('requires a current reservation ID before starting or reusing a bridge', async t => {
  const {state, access} = await fixture(t)
  const target = await access.open(state.token, 'PHONE-123')
  state.device.owner!.reservationId = ''
  await assert.rejects(access.check(state.token, target), /release this older reservation/i)

  state.started = false
  await assert.rejects(access.open(state.token, 'PHONE-123'), {
    code: 'adb_reservation_required', message: /release this older reservation/i
  })
  assert.equal(state.started, false)
})

test('rejects administrators accessing someone else\'s device, unavailable devices and iOS',
  async t => {
  const {state, access} = await fixture(t)
  state.device.owner!.email = 'someone-else@example.test'
  await assert.rejects(access.open(state.token, 'PHONE-123'), /your own STF account/)
  assert.equal(state.started, false)
  state.device.owner!.email = state.email
  state.device.ready = false
  await assert.rejects(access.open(state.token, 'PHONE-123'), /ready Android device/)
  state.device.ready = true
  for (const status of [1, 2, 4, 5]) {
    state.device.status = status
    await assert.rejects(access.open(state.token, 'PHONE-123'), /ready Android device/)
  }
  assert.equal(state.started, false)
  state.device.status = 3
  state.device.platform = 'iOS'
  await assert.rejects(access.open(state.token, 'PHONE-123'), /Android device/)
})

test('lists only authorized, ready Android devices with usable routes and never starts a bridge',
  async t => {
  const {state, access} = await fixture(t)
  const {device} = state
  state.inventory = [
    {...device, marketName: 'Galaxy S25', name: 'catalogue name'}
    , {...device, serial: 'PHONE-456', model: 'SM-F936B', remoteConnect: false
    , remoteConnectUrl: null}
    , {...device, serial: 'PHONE-789', name: '\u001b\n', model: '  '}
    , {...device, serial: 'OTHER-OWNER'
    , owner: {...device.owner, email: 'someone-else@example.test'}}
    , {...device, serial: 'OLDER-RESERVATION', owner: {...device.owner, reservationId: undefined}}
    , {...device, serial: 'UNRESERVED', owner: null, remoteConnect: false}
    , {...device, serial: 'CLAIMED', owner: null, claimed: true}
    , {...device, serial: 'ABSENT', present: false}
    , {...device, serial: 'OFFLINE', status: 1}
    , {...device, serial: 'UNAUTHORIZED', status: 2}
    , {...device, serial: 'CONNECTING', status: 4}
    , {...device, serial: 'AUTHORIZING', status: 5}
    , {...device, serial: 'NOT-READY', ready: false}
    , {...device, serial: 'IPHONE', platform: 'iOS'}
    , {...device, serial: 'AUTOMATION-LEASE', automationLeaseId: 'lease-1'}
    , {...device, serial: 'MAINTENANCE', owner: null, maintenance: {reason: 'cracked'}}
    , {...device, serial: 'OTHERS-IN-MAINTENANCE', maintenance: {reason: 'cracked'}
    , owner: {...device.owner, email: 'someone-else@example.test'}}
    , {...device, serial: 'HELD-IN-MAINTENANCE', maintenance: {reason: 'cracked'}}
    , {...device, serial: 'UNKNOWN-PROVIDER', provider: {...device.provider, name: 'unconfigured'}}
    , {...device, serial: 'UNKNOWN-WORKER', channel: ''}
    , {...device, serial: 'INVALID-ADB-PORT', remoteConnectUrl: 'public.example.test:5037'}
    , {...device, serial: 'INVALID-ADB-ADDRESS', remoteConnectUrl: 'public.example.test'}
    , {...device, serial: '..'}
    , 'not a device'
  ]
  assert.deepEqual(await access.list(state.token), [
    {serial: 'PHONE-123', name: 'Galaxy S25', state: 'reserved'}
    , {serial: 'PHONE-456', name: 'SM-F936B', state: 'reserved'}
    , {serial: 'PHONE-789', name: 'PHONE-789', state: 'reserved'}
    , {serial: 'UNRESERVED', name: 'UNRESERVED', state: 'available'}
    , {serial: 'HELD-IN-MAINTENANCE', name: 'HELD-IN-MAINTENANCE', state: 'reserved'}
  ])
  assert.match(state.requests[1]!, /,maintenance,/)
  assert.equal(state.started, false)
  assert.equal(state.requests.length, 2)
  assert.equal(state.requests[0], 'GET /api/v1/user')
  assert.match(state.requests[1]!, /^GET \/api\/v1\/devices\?fields=/)
  assert.match(state.requests[1]!, /,status,/)
})

test('refuses a free device in maintenance without asking STF to reserve it', async t => {
  const {state, access} = await fixture(t)
  state.device.owner = null
  Object.assign(state.device, {maintenance: {reason: 'cracked'}})
  await assert.rejects(access.open(state.token, 'PHONE-123'),
    {status: 403, code: 'device_unavailable'})
  assert.ok(!state.requests.some(request => /^(POST|DELETE) /.test(request)))
  assert.equal(state.started, false)
})

test('reserves one free Android for ADB and waits until its exact ownership is visible',
  async t => {
  const {state, access} = await fixture(t)
  state.device.owner = null
  state.deferPublication = true
  const target = await access.open(state.token, 'PHONE-123', undefined, [fingerprint.toUpperCase()])
  assert.equal(target.serial, 'PHONE-123')
  assert.match(target.binding, /new-adb-reservation/)
  const capture = state.requests.indexOf('POST /api/v1/user/devices/PHONE-123/adbReservation')
  const bridge = state.requests.indexOf('POST /api/v1/user/devices/PHONE-123/remoteConnect')
  assert.ok(capture > 0 && bridge > capture + 1)
  assert.equal(state.requests.slice(capture + 1, bridge).length, 2)
  await target.releaseReservation!()
  assert.equal(state.device.owner, null)
})

test('uses a longer timeout for reservation acknowledgements while keeping the ordinary limit',
  {timeout: 3000}, async t => {
  const {state, options} = await fixture(t)
  const access = new StfAccess({...options, timeoutMs: 250})
  state.device.owner = null
  state.reserveDelayMs = 400
  const open = await access.prepare(state.token, 'PHONE-123', undefined, [fingerprint])
  const target = await open()
  assert.equal(target.reservationId, 'new-adb-reservation')
  const capture = state.requests.indexOf('POST /api/v1/user/devices/PHONE-123/adbReservation')
  assert.equal(state.requests.slice(0, capture)
    .filter(request => request === 'GET /api/v1/user').length, 1)
  await target.releaseReservation!()

  state.pauseProfile = true
  await assert.rejects(access.authenticate(state.token), /STF API request failed/)
})

test('releases the exact reservation when its receipt arrives after the gateway deadline',
  {timeout: 4000}, async t => {
  const {state, access} = await fixture(t)
  const gateway = createGateway({access, publicUrl: 'http://127.0.0.1', reservationTimeoutMs: 350})
  await new Promise<void>(resolve => gateway.server.listen(0, '127.0.0.1', resolve))
  const port = (gateway.server.address() as import('node:net').AddressInfo).port
  let sendReceipt!: () => void
  state.reserveReceipt = new Promise<void>(resolve => {
    sendReceipt = resolve
  })
  state.device.owner = null
  const reservePath = '/api/v1/user/devices/PHONE-123/adbReservation'
  const releasePath = '/api/v1/user/devices/PHONE-123' +
    '?reservationId=new-adb-reservation&deviceChannel=device-channel'
  const sessionRequest = () => fetch(`http://127.0.0.1:${port}/adb-tunnel/v1/sessions`, {
    method: 'POST'
    , headers: {Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json'}
    , body: JSON.stringify({serial: 'PHONE-123'})
  })
  try {
    // The upstream API has reserved the phone, but the client gets its own
    // response before the withheld receipt is delivered.
    const response = await sessionRequest()
    assert.equal(response.status, 504)
    assert.equal(state.requests.filter(request => request === `POST ${reservePath}`).length, 1)
    assert.ok(!state.requests.includes(`DELETE ${releasePath}`))
    assert.equal((await sessionRequest()).status, 409)
  }
  finally {
    sendReceipt()
    await gateway.close()
  }
  assert.equal(state.requests.filter(request => request === `DELETE ${releasePath}`).length, 1)
  assert.equal(state.device.owner, null)
  assert.equal(state.started, false)
  assert.ok(!state.requests.includes('POST /api/v1/user/devices/PHONE-123/remoteConnect'))
})

test('rechecks the exact existing reservation before starting Remote ADB', async t => {
  const {state, access} = await fixture(t)
  const open = await access.prepare(state.token, 'PHONE-123')
  state.device.owner!.reservationId = 'later-reservation'
  await assert.rejects(open(), {status: 409, code: 'device_busy'})
  assert.equal(state.started, false)
  assert.ok(!state.requests.some(request => /^(POST|DELETE) /.test(request)))
})

test('does not send an automatic reservation if the prepared opening was cancelled', async t => {
  const {state, access} = await fixture(t)
  state.device.owner = null
  const open = await access.prepare(state.token, 'PHONE-123')
  await assert.rejects(open(AbortSignal.abort()), {name: 'AbortError'})
  assert.ok(!state.requests.some(request => /^(POST|DELETE) /.test(request)))
})

test('does not open a bridge when the reservation fails or changes before being observed',
  async t => {
  const {state, access} = await fixture(t)
  state.device.owner = null
  for (const [status, code] of [
    [404, 'adb_reservation_unsupported'], [501, 'adb_reservation_unsupported'], [403, 'device_busy']
  ] as const) {
    state.reserveStatus = status
    await assert.rejects(access.open(state.token, 'PHONE-123'), error =>
      error instanceof HttpError && error.code === code)
  }
  state.reserveStatus = 200
  state.replaceReservation = true
  await assert.rejects(access.open(state.token, 'PHONE-123'), /reservation changed/)
  assert.equal(state.started, false)
  assert.equal(state.device.owner!.reservationId, 'other-reservation')
  assert.ok(state.requests.includes(
    'DELETE /api/v1/user/devices/PHONE-123' +
      '?reservationId=new-adb-reservation&deviceChannel=device-channel'
  ))
  assert.ok(!state.requests.some(request => request === 'POST /api/v1/user/devices'))
})

test('rolls back a newly reserved Android when STF refuses to start Remote ADB', async t => {
  const {state, access} = await fixture(t)
  state.device.owner = null
  state.bridgeStatus = 500
  await assert.rejects(access.open(state.token, 'PHONE-123'), /STF API is unavailable/)
  assert.equal(state.device.owner, null)
  assert.equal(state.requests.filter(request => request.startsWith('DELETE ')).length, 1)
})

test('keeps a pre-existing reservation when STF refuses to start Remote ADB', async t => {
  const {state, access} = await fixture(t)
  state.bridgeStatus = 500
  await assert.rejects(access.open(state.token, 'PHONE-123'), /STF API is unavailable/)
  assert.equal(state.device.owner?.reservationId, 'reservation-1')
  assert.equal(state.requests.filter(request => request.startsWith('DELETE ')).length, 0)
})

test('reports missing and mismatched ADB keys before booking or opening a device', async t => {
  const {state, access} = await fixture(t)
  state.device.owner = null
  state.adbKeys = []
  await assert.rejects(access.open(state.token, 'PHONE-123'), error =>
    error instanceof HttpError && error.code === 'adb_key_missing')
  state.adbKeys = [{fingerprint}]
  await assert.rejects(access.open(state.token, 'PHONE-123', undefined, [unrelatedKey]), error =>
    error instanceof HttpError && error.code === 'adb_key_unregistered')
  assert.equal(state.requests.filter(request => request.startsWith('POST')).length, 0)
})

test('rejects automation leases before starting a manual bridge', async t => {
  const {state, access} = await fixture(t)
  state.device.automationLeaseId = 'lease-1'
  await assert.rejects(access.open(state.token, 'PHONE-123'), error =>
    error instanceof HttpError && error.status === 409 &&
      error.message.includes('automation lease'))
  assert.equal(state.started, false)
})

test('requires a valid token and device inventory response when listing', async t => {
  const {state, access} = await fixture(t)
  await assert.rejects(access.list('wrong-token'), error =>
    error instanceof HttpError && error.status === 401 && !error.message.includes(state.token))
  assert.deepEqual(state.requests, ['GET /api/v1/user'])
  state.inventory = {not: 'an array'}
  await assert.rejects(access.list(state.token), /invalid device list/)
  state.inventory = []
  assert.deepEqual(await access.list(state.token), [])
})

test('never follows an API-supplied hostname or unconfigured remote port', async t => {
  const {state, access} = await fixture(t)
  state.address = 'unexpected.external.test:5037'
  await assert.rejects(access.open(state.token, 'PHONE-123'), /configured provider routes/)
  state.address = 'http://internal:12011/path'
  await assert.rejects(access.open(state.token, 'PHONE-123'), /invalid Remote ADB address/)
  state.address = 'unexpected.external.test:12011'
  state.device.remoteConnectUrl = state.address
  const target = await access.open(state.token, 'PHONE-123')
  assert.equal(target.host, 'provider.internal')
})

test('rejects a provider before starting Remote ADB, and closes on token revocation or stop',
  async t => {
  const {state, access} = await fixture(t)
  state.device.provider.name = 'unconfigured'
  await assert.rejects(access.open(state.token, 'PHONE-123'), /not configured/)
  assert.equal(state.started, false)
  state.device.provider.name = 'provider-1'
  const target = await access.open(state.token, 'PHONE-123')
  state.device.status = 1
  await assert.rejects(access.check(state.token, target), /ready Android device/)
  state.device.status = 3
  state.device.remoteConnect = false
  await assert.rejects(access.check(state.token, target), /stopped in STF/)
  state.device.remoteConnect = true
  state.status = 401
  await assert.rejects(access.check(state.token, target), error =>
    error instanceof HttpError && error.status === 401 && !error.message.includes(state.token))
})

test('rejects redirects, invalid credentials and invalid serials without leaking upstream text',
  async t => {
  const {state, access} = await fixture(t)
  await assert.rejects(access.open('wrong-token', 'PHONE-123'), /token was rejected/)
  await assert.rejects(access.open('bad\nheader', 'PHONE-123'), /valid STF access token/)
  state.redirect = true
  await assert.rejects(access.open(state.token, 'PHONE-123'), /unavailable/)
  const previous = state.requests.length
  await assert.rejects(access.open(state.token, '../user'), /valid Android device serial/)
  assert.equal(state.requests.length, previous)
})

test('configuration requires HTTPS away from loopback and excludes the shared ADB server', () => {
  for (const url of ['http://stf.example.test', 'https://user:password@stf.example.test'
    , 'https://stf.example.test/prefix', 'https://stf.example.test/?token=secret']) {
    assert.throws(() => originUrl(url, 'server'))
  }
  assert.equal(originUrl('https://stf.example.test', 'server').origin, 'https://stf.example.test')
  // Plain HTTP to a private host needs the explicit opt-in, and still only as a bare origin.
  const providers = {provider: {host: 'internal', adbPorts: [7401]}}
  assert.throws(() => new StfAccess({stfUrl: 'http://proxy:7100', providers}), /HTTPS/)
  assert.throws(() => new StfAccess({stfUrl: 'http://proxy:7100', providers, allowHttpStfUrl: false}), /HTTPS/)
  assert.doesNotThrow(() => new StfAccess({stfUrl: 'http://proxy:7100', providers, allowHttpStfUrl: true}))
  assert.throws(() => new StfAccess({stfUrl: 'http://proxy:7100/api', providers, allowHttpStfUrl: true}))
  assert.throws(() => originUrl('ftp://proxy:7100', 'server', true))
  assert.throws(() => new StfAccess({
    stfUrl: 'https://stf.example.test', providers: {provider: {host: 'internal', adbPorts: [5037]}}
  }), /not 5037/)
})

test('waits briefly for STF to publish a newly started bridge without ignoring ownership checks',
  async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.publishAfterMs = 25
  const target = await access.open(state.token, 'PHONE-123')
  assert.equal(target.port, 12011)
  assert.equal(state.device.remoteConnect, true)
})

test('cancels an authorization deadline before making later STF mutations', async t => {
  const {state, access} = await fixture(t)
  state.pauseProfile = true
  const controller = new AbortController()
  const operation = access.open(state.token, 'PHONE-123', controller.signal)
  setTimeout(() => controller.abort(), 20)
  await assert.rejects(operation, /STF API request failed/)
  assert.equal(state.started, false)
  assert.deepEqual(state.requests, ['GET /api/v1/user'])
})

test('rechecks a tunnel without reading the user profile and still rejects a revoked token',
  async t => {
  const {state, access} = await fixture(t)
  const target = await access.open(state.token, 'PHONE-123')
  state.requests = []
  await access.check(state.token, target)
  assert.deepEqual(state.requests, ['GET /api/v1/user/devices/PHONE-123'])
  state.token = 'rotated-token'
  await assert.rejects(access.check('private-stf-token', target), {status: 401})
})

test('turns off only the Remote ADB that the gateway turned on', async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.publishAfterMs = 1
  const started = await access.open(state.token, 'PHONE-123')
  assert.equal(started.remoteStartedHere, true)
  state.requests = []
  await access.stopRemote(state.token, started)
  assert.deepEqual(state.requests, [
    'GET /api/v1/user/devices/PHONE-123', 'DELETE /api/v1/user/devices/PHONE-123/remoteConnect'
  ])
  assert.equal(state.device.remoteConnect, false)

  state.device.remoteConnect = true
  const reused = await access.open(state.token, 'PHONE-123')
  assert.equal(reused.remoteStartedHere, false)
  state.requests = []
  await access.stopRemote(state.token, reused)
  assert.deepEqual(state.requests, [])
  assert.equal(state.device.remoteConnect, true)
})

test('treats a device that already left its owner as having Remote ADB off', async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.publishAfterMs = 1
  const target = await access.open(state.token, 'PHONE-123')
  state.stopStatus = 403
  await access.stopRemote(state.token, target)
})

test('leaves Remote ADB on once the same account holds the device under a newer reservation',
  async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.publishAfterMs = 1
  const target = await access.open(state.token, 'PHONE-123')
  // The user released the device, used it again and turned Remote ADB on from the UI.
  state.device.owner!.reservationId = 'newer-reservation'
  state.requests = []
  await access.stopRemote(state.token, target)
  assert.deepEqual(state.requests, ['GET /api/v1/user/devices/PHONE-123'])
  assert.equal(state.device.remoteConnect, true)
})

test('cannot turn Remote ADB off with a revoked token', async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.publishAfterMs = 1
  const target = await access.open(state.token, 'PHONE-123')
  state.token = 'rotated-token'
  state.requests = []
  await access.stopRemote('private-stf-token', target)
  assert.deepEqual(state.requests, ['GET /api/v1/user/devices/PHONE-123'])
  assert.equal(state.device.remoteConnect, true)
})

test('turns Remote ADB off again when starting it fails on a device that was already reserved',
  async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.bridgeStatus = 504
  await assert.rejects(access.open(state.token, 'PHONE-123'), {status: 502})
  assert.equal(state.requests.at(-1), 'DELETE /api/v1/user/devices/PHONE-123/remoteConnect')
  assert.ok(state.device.owner)
})

test('leaves Remote ADB of a newer reservation on when starting it fails', async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.address = 'public.example.test:9999'
  // The user released the device, used it again and turned Remote ADB on from the UI.
  state.afterStart = () => {
    state.device.owner!.reservationId = 'newer-reservation'
    state.device.remoteConnect = true
  }
  await assert.rejects(access.open(state.token, 'PHONE-123'), {status: 403})
  assert.equal(state.requests.at(-1), 'GET /api/v1/user/devices/PHONE-123')
  assert.equal(state.device.remoteConnect, true)
})

test('turns Remote ADB off again when STF answers with an address outside the routes', async t => {
  const {state, access} = await fixture(t)
  state.device.remoteConnect = false
  state.address = 'public.example.test:9999'
  await assert.rejects(access.open(state.token, 'PHONE-123'), {status: 403})
  assert.equal(state.requests.at(-1), 'DELETE /api/v1/user/devices/PHONE-123/remoteConnect')
})
