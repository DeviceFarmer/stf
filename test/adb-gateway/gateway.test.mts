import assert from 'node:assert/strict'
import {once} from 'node:events'
import net from 'node:net'
import {test, type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocket} from 'ws'
import {createGateway} from '../../lib/units/adb-gateway/gateway.js'
import logger from '../../lib/util/logger.js'
import {HttpError, type Access, type Target} from '../../lib/units/adb-gateway/types.js'

interface IssuedSession {
  id: string
  serial: string
  websocketUrl: string
  ticket: string
  controlToken: string
  expiresAt: string
  sessionExpiresAt: string
  startupConfirmation?: true
}

const statusToken = 'gateway-status-service'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return {promise, resolve}
}

function adbPacket(command: string, data = '', arg0 = 0, arg1 = 0) {
  const payload = Buffer.from(data)
  const header = Buffer.alloc(24)
  const code = Buffer.from(command).readUInt32LE()
  header.writeUInt32LE(code, 0)
  header.writeUInt32LE(arg0, 4)
  header.writeUInt32LE(arg1, 8)
  header.writeUInt32LE(payload.length, 12)
  header.writeUInt32LE(payload.reduce((sum, value) => sum + value, 0), 16)
  header.writeUInt32LE((~code) >>> 0, 20)
  return Buffer.concat([header, payload])
}

async function fixture(
  t: TestContext, overrides: Partial<Parameters<typeof createGateway>[0]> = {}
) {
  const targetSockets = new Set<net.Socket>()
  const received: Buffer[] = []
  let connections = 0
  const echo = net.createServer(socket => {
    connections++
    targetSockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => targetSockets.delete(socket))
    socket.on('data', chunk => received.push(Buffer.from(chunk)))
    socket.pipe(socket)
  })
  echo.listen(0, '127.0.0.1')
  await once(echo, 'listening')
  const target: Target = {
    serial: 'phone-1', email: 'developer@example.test', reservationId: 'reservation-1'
    , host: '127.0.0.1'
    , port: (echo.address() as net.AddressInfo).port, provider: 'test-provider', binding: 'lease-1'
  }
  let valid = true
  let checks = 0
  const access: Access & {
    open(token: string, serial: string, signal?: AbortSignal, keys?: string[]): Promise<Target>
  } = {
    async list(token) {
      if (token !== 'stf-user-token') {
        throw new HttpError(401, 'Invalid STF token')
      }
      return [{serial: target.serial, name: 'Test phone'}]
    }
    , async prepare(token, serial, _signal, keys) {
      if (token !== 'stf-user-token') {
        throw new HttpError(401, 'Invalid STF token')
      }
      if (serial !== target.serial) {
        throw new HttpError(403, 'Device is not owned by you')
      }
      return signal => this.open(token, serial, signal, keys)
    }
    , async open() {
      return {...target}
    }
    , async check(token, binding) {
      checks++
      if (!valid || token !== 'stf-user-token' || binding.binding !== target.binding) {
        throw new HttpError(403, 'Device lease has ended')
      }
    }
  }
  const gateway = createGateway({
    access, publicUrl: 'http://127.0.0.1', internalToken: statusToken, pollMs: 20, ...overrides
  })
  gateway.server.listen(0, '127.0.0.1')
  await once(gateway.server, 'listening')
  const base = `http://127.0.0.1:${(gateway.server.address() as net.AddressInfo).port}`
  t.after(async() => {
    await gateway.close()
    for (const socket of targetSockets) {
      socket.destroy()
    }
    await new Promise<void>((resolve, reject) =>
      echo.close(error => error ? reject(error) : resolve()))
  })
  return {
    access, target, base, gateway
    , get connections() {
      return connections
    }
    , get checks() {
      return checks
    }
    , get received() {
      return Buffer.concat(received)
    }
    , disconnectTarget() {
      for (const socket of targetSockets) {
      socket.destroy()
    }
}
    , revoke() {
      valid = false
    }
    , async active() {
      const response = await fetch(`${base}/internal/v1/active`, {
        headers: {Authorization: `Bearer ${statusToken}`}
      })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      return await response.json()
    }
    , async request(
      body: unknown = {serial: target.serial}, token = 'stf-user-token',
      headers: Record<string, string> = {}
    ) {
      return fetch(`${base}/adb-tunnel/v1/sessions`, {
        method: 'POST'
        , headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`
          , ...headers}
        , body: JSON.stringify(body)
      })
    }
    , async issue(startupConfirmation = false) {
      const response = await this.request({serial: target.serial, startupConfirmation})
      assert.equal(response.status, 201)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      return await response.json() as IssuedSession
    }
    , connect(session: IssuedSession, credential = session.ticket, origin?: string) {
      const path = new URL(session.websocketUrl).pathname
      const ws = new WebSocket(`${base.replace('http:', 'ws:')}${path}`, {
        headers: {Authorization: `Bearer ${credential}`}, origin, handshakeTimeout: 1500
      })
      ws.on('error', () => {})
      return once(ws, 'open').then(() => ws)
    }
    , async remove(session: IssuedSession, credential = session.controlToken) {
      return fetch(`${base}/adb-tunnel/v1/sessions/${session.id}`, {
        method: 'DELETE', headers: {Authorization: `Bearer ${credential}`}
      })
    }
    , async ready(session: IssuedSession, credential = session.controlToken) {
      return fetch(`${base}/adb-tunnel/v1/sessions/${session.id}/ready`, {
        method: 'POST', headers: {Authorization: `Bearer ${credential}`}
      })
    }
  }
}

test('lists ADB devices for a STF bearer token without opening a tunnel', async t => {
  const f = await fixture(t)
  const route = `${f.base}/adb-tunnel/v1/devices`
  assert.equal((await fetch(route)).status, 401)
  assert.equal((await fetch(route, {headers: {Authorization: 'Bearer token'}})).status, 401)
  const headers = {Authorization: 'Bearer stf-user-token'}
  assert.equal((await fetch(route, {headers: {...headers, Origin: 'https://foreign.example'}})).status, 403)
  const response = await fetch(route, {headers})
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(),
    {devices: [{serial: f.target.serial, name: 'Test phone'}]})
  assert.equal(f.connections, 0)
})

test('forwards valid ADB fingerprints and returns a structured registration error', async t => {
  const f = await fixture(t)
  const fingerprint = Array(16).fill('ab').join(':')
  let requests = 0
  f.access.prepare = async(_token, _serial, _signal, keys) => {
    requests++
    assert.deepEqual(keys, [fingerprint])
    throw new HttpError(403, 'Register an ADB key in STF', 'adb_key_unregistered')
  }
  const rejected = await f.request({serial: f.target.serial, adbKeyFingerprints: ['invalid-key']})
  assert.equal(rejected.status, 400)
  assert.equal(requests, 0)
  const response = await f.request({serial: f.target.serial, adbKeyFingerprints: [fingerprint]})
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(),
    {error: 'Register an ADB key in STF', code: 'adb_key_unregistered'})
  assert.equal(requests, 1)
})

test('native HTTP/WS flow forwards binary ADB through the server-resolved target', async t => {
  const f = await fixture(t)
  const health = await fetch(`${f.base}/healthz`)
  assert.equal(health.status, 200)
  assert.equal((await fetch(`${f.base}/adb-tunnel/v1/active`)).status, 404)
  const session = await f.issue()
  assert.deepEqual(await f.active(), {devices: []})
  assert.notEqual(session.ticket, session.controlToken)
  assert.ok(!session.websocketUrl.includes(session.ticket))
  assert.ok(!session.websocketUrl.includes('stf-user-token'))
  const ws = await f.connect(session)
  for (const headers of [{}, {Authorization: 'Bearer stf-user-token'}]) {
    const denied = await fetch(`${f.base}/internal/v1/active`, {headers})
    assert.equal(denied.status, 401)
    assert.doesNotMatch(await denied.text(), /"devices"\s*:/)
  }
  assert.deepEqual(await f.active(), {devices: [{
    serial: f.target.serial, ownerEmail: f.target.email, reservationId: f.target.reservationId
  }]})
  const payload = adbPacket('CNXN', 'host::\0', 0x01000001, 1024 * 1024)
  const message = once(ws, 'message')
  ws.send(payload)
  const [response, binary] = await message
  assert.deepEqual(response, payload)
  assert.equal(binary, true)
  assert.equal(f.connections, 1)
  const closed = once(ws, 'close')
  assert.equal((await f.remove(session)).status, 200)
  await closed
  assert.deepEqual(await f.active(), {devices: []})
})

test('disables the internal status route without a valid service token', async t => {
  for (const internalToken of ['', 'gateway-status-service\n']) {
    const f = await fixture(t, {internalToken})
    const response = await fetch(`${f.base}/internal/v1/active`, {
      headers: {Authorization: `Bearer ${statusToken}`}
    })
    assert.equal(response.status, 404)
    assert.doesNotMatch(await response.text(), /"devices"\s*:/)
    assert.equal((await f.request()).status, 201)
  }
})

test('requires STF authorization and rejects foreign browser origins', async t => {
  const f = await fixture(t)
  assert.equal((await f.request(undefined, 'invalid')).status, 401)
  assert.equal((await f.request({serial: 'other-phone'})).status, 403)
  assert.equal((await f.request(undefined, 'stf-user-token', {Origin: 'https://foreign.example'})).status, 403)
  const session = await f.issue()
  await assert.rejects(f.connect(session, session.ticket, 'https://foreign.example'), /403/)
  assert.equal(f.connections, 0)
  const ws = await f.connect(session)
  ws.terminate()
})

test('keeps authenticated session capacity available while another request checks its credential',
  async t => {
  const f = await fixture(t, {maxSessions: 1})
  const checking = deferred()
  const proceed = deferred()
  const prepare = f.access.prepare.bind(f.access)
  f.access.prepare = async(token, serial, signal, keys) => {
    if (token !== 'stf-user-token') {
      checking.resolve()
      await proceed.promise
    }
    return prepare(token, serial, signal, keys)
  }
  const pending = f.request(undefined, 'unverified-token')
  try {
    await checking.promise
    assert.equal((await f.request()).status, 201)
  }
  finally {
    proceed.resolve()
  }
  assert.equal((await pending).status, 401)
})

test('keeps session and device slots available until STF eligibility has been checked', async t => {
  const f = await fixture(t, {maxSessions: 1})
  const checking = deferred()
  const proceed = deferred()
  const prepare = f.access.prepare.bind(f.access)
  f.access.prepare = async(token, serial, signal, keys) => {
    if (token === 'account-without-device-access') {
      checking.resolve()
      await proceed.promise
      throw new HttpError(403, 'Device is not visible to this STF account')
    }
    return prepare(token, serial, signal, keys)
  }
  const pending = f.request(undefined, 'account-without-device-access')
  try {
    await checking.promise
    assert.equal((await f.request()).status, 201)
  }
  finally {
    proceed.resolve()
  }
  assert.equal((await pending).status, 403)
})

test('shares the startup deadline between authentication and reservation',
  {timeout: 3000}, async t => {
  const f = await fixture(t, {reservationTimeoutMs: 650})
  const prepare = f.access.prepare.bind(f.access)
  let reservationStarted = false
  f.access.prepare = async(token, serial, signal, keys) => {
    await delay(400, undefined, {signal})
    return prepare(token, serial, signal, keys)
  }
  f.access.open = async(_token, _serial, signal) => {
    reservationStarted = true
    await delay(400, undefined, {signal})
    return f.target
  }
  assert.equal((await f.request()).status, 504)
  assert.equal(reservationStarted, true)
})

test('tickets and control credentials have distinct permissions', async t => {
  const f = await fixture(t)
  const session = await f.issue()
  assert.equal((await f.remove(session, session.ticket)).status, 404)
  await assert.rejects(f.connect(session, session.controlToken), /401/)
  const ws = await f.connect(session)
  await assert.rejects(f.connect(session), /401/)
  assert.equal(ws.readyState, WebSocket.OPEN)
  ws.terminate()
})

test('only authenticated SDK confirmation makes a new tunnel active and commits its ' +
  'auto-reservation', async t => {
  const f = await fixture(t)
  let releases = 0
  f.target.releaseReservation = async() => {
    releases++
  }
  const session = await f.issue(true)
  assert.equal(session.startupConfirmation, true)
  assert.equal((await f.ready(session)).status, 409)
  const ws = await f.connect(session)
  assert.deepEqual(await f.active(), {devices: []})
  const competing = await f.request()
  assert.equal(competing.status, 409)
  assert.equal((await f.ready(session, session.ticket)).status, 404)
  for (let attempt = 0; attempt < 2; attempt++) {
    const confirmed = await f.ready(session)
    assert.equal(confirmed.status, 200)
    assert.deepEqual(await confirmed.json(), {ready: true})
  }
  assert.deepEqual(await f.active(), {devices: [{
    serial: f.target.serial, ownerEmail: f.target.email, reservationId: f.target.reservationId
  }]})
  const ended = once(ws, 'close')
  assert.equal((await f.remove(session)).status, 200)
  await ended
  assert.equal(releases, 0)
})

test('rolls back both an unused ticket and a stream whose SDK never confirms readiness',
  async t => {
  const f = await fixture(t, {ticketTtlMs: 200, startupTtlMs: 50})
  let released = deferred()
  f.target.releaseReservation = async() => {
    released.resolve()
  }
  await f.issue(true)
  await released.promise
  released = deferred()
  await new Promise(resolve => setImmediate(resolve))
  const session = await f.issue(true)
  const ws = await f.connect(session)
  await Promise.all([once(ws, 'close'), released.promise])
  assert.equal((await f.ready(session)).status, 404)
  assert.deepEqual(await f.active(), {devices: []})
})

test('cancels the auto-reservation if the client drops the response during STF booking',
  {timeout: 2000}, async t => {
  const f = await fixture(t)
  const reserving = deferred()
  const reserved = deferred()
  const released = deferred()
  const disconnected = deferred()
  f.gateway.server.prependOnceListener('request', (_request, response) => {
    response.once('close', () => disconnected.resolve())
  })
  f.access.open = async() => {
    reserving.resolve()
    await reserved.promise
    return {...f.target, releaseReservation: async() => {
      released.resolve()
    }}
  }
  const controller = new AbortController()
  const request = fetch(`${f.base}/adb-tunnel/v1/sessions`, {
    method: 'POST'
    , headers: {'Content-Type': 'application/json', Authorization: 'Bearer stf-user-token'}
    , body: JSON.stringify({serial: f.target.serial, startupConfirmation: true})
    , signal: controller.signal
  })
  const aborted = assert.rejects(request, {name: 'AbortError'})
  await reserving.promise
  controller.abort()
  await Promise.all([aborted, disconnected.promise])
  reserved.resolve()
  await released.promise
  assert.deepEqual(await f.active(), {devices: []})
})

test('holds the startup slot after a timeout until the underlying reservation is rolled back',
  async t => {
  const f = await fixture(t, {reservationTimeoutMs: 100})
  const reserved = deferred()
  const rollingBack = deferred()
  const rolledBack = deferred()
  const originalOpen = f.access.open
  f.access.open = async() => {
    await reserved.promise
    return {...f.target, async releaseReservation() {
      rollingBack.resolve()
      await rolledBack.promise
    }}
  }
  try {
    assert.equal((await f.request()).status, 504)
    assert.equal((await f.request()).status, 409)
    reserved.resolve()
    await rollingBack.promise
    assert.equal((await f.request()).status, 409)
  }
  finally {
    reserved.resolve()
    rolledBack.resolve()
  }
  await new Promise(resolve => setImmediate(resolve))
  f.access.open = originalOpen
  assert.equal((await f.request()).status, 201)
})

test('claims one-use tickets before asynchronous authorization and preserves the winning stream',
  async t => {
  const f = await fixture(t)
  let release!: () => void
   , entered!: () => void
  const checkEntered = new Promise<void>(resolve => {
    entered = resolve
  })
  f.access.check = async() => {
    entered()
    await new Promise<void>(resolve => {
      release = resolve
    })
  }
  const session = await f.issue()
  const first = f.connect(session)
  await checkEntered
  await assert.rejects(f.connect(session), /401/)
  release()
  const winner = await first
  assert.equal(f.connections, 1)
  assert.equal(winner.readyState, WebSocket.OPEN)
  winner.terminate()
})

test('rechecks ownership before opening TCP and consumes a rejected ticket', async t => {
  const f = await fixture(t)
  const session = await f.issue()
  f.revoke()
  await assert.rejects(f.connect(session), /403/)
  assert.equal(f.connections, 0)
  await assert.rejects(f.connect(session), /401/)
})

test('revokes an active stream when the STF lease or token becomes invalid', async t => {
  const f = await fixture(t)
  const session = await f.issue()
  const ws = await f.connect(session)
  const closed = once(ws, 'close')
  f.revoke()
  await closed
  assert.ok(f.checks >= 2)
  assert.deepEqual(await f.active(), {devices: []})
  await assert.rejects(f.connect(session), /401/)
})

test('connection tickets expire and pending sessions release capacity', async t => {
  const f = await fixture(t, {ticketTtlMs: 40, maxSessions: 1})
  const session = await f.issue()
  assert.equal((await f.request()).status, 503)
  await new Promise(resolve => setTimeout(resolve, 70))
  await assert.rejects(f.connect(session), /401/)
  assert.equal((await f.request()).status, 201)
})

test('enforces hard session lifetime and refuses reconnecting a dead session', async t => {
  const f = await fixture(t, {sessionTtlMs: 100})
  const session = await f.issue()
  const ws = await f.connect(session)
  await once(ws, 'close')
  await assert.rejects(f.connect(session), /401/)
})

test('fails closed when an active authorization check hangs', {timeout: 8000}, async t => {
  const f = await fixture(t)
  const session = await f.issue()
  const ws = await f.connect(session)
  f.access.check = () => new Promise(() => {})
  await once(ws, 'close')
  assert.equal((await f.remove(session)).status, 404)
})

test('bounds request bodies and accepts only binary stream messages', async t => {
  const f = await fixture(t)
  assert.equal((await f.request({serial: 'phone-1', extra: 'x'.repeat(9000)})).status, 413)
  const session = await f.issue()
  const ws = await f.connect(session)
  const closed = once(ws, 'close')
  ws.send('not an ADB packet')
  await closed
})

test('TCP disconnect ends the session without allowing reuse of the ticket', async t => {
  const f = await fixture(t)
  const session = await f.issue()
  const ws = await f.connect(session)
  const closed = once(ws, 'close')
  f.disconnectTarget()
  await closed
  await assert.rejects(f.connect(session), /401/)
})

test('DELETE cancels a claimed ticket while its authorization check is still pending', async t => {
  const f = await fixture(t)
  let release!: () => void
   , entered!: () => void
  const checkEntered = new Promise<void>(resolve => {
    entered = resolve
  })
  f.access.check = async() => {
    entered()
    await new Promise<void>(resolve => {
      release = resolve
    })
  }
  const session = await f.issue()
  const refused = assert.rejects(f.connect(session))
  await checkEntered
  assert.equal((await f.remove(session)).status, 200)
  await refused
  release()
  assert.equal(f.connections, 0)
})

test('blocks a forbidden ADB service before any of its bytes reach the farm', async t => {
  const f = await fixture(t)
  const session = await f.issue()
  const ws = await f.connect(session)
  const closed = once(ws, 'close')
  ws.send(adbPacket('OPEN', 'host:devices\0', 1))
  await closed
  assert.equal(f.received.length, 0)
})

test('bounds individual WebSocket messages', async t => {
  const f = await fixture(t)
  const session = await f.issue()
  const ws = await f.connect(session)
  const closed = once(ws, 'close')
  ws.send(Buffer.alloc(2 * 1024 * 1024))
  await closed
  assert.equal(f.received.length, 0)
})

function collectWarnings(t: TestContext) {
  const warnings: string[] = []
  const collect = (entry: logger.Entry) => {
    if (entry.tag === 'adb-gateway' && entry.priority === logger.Level.WARNING) {
      warnings.push(entry.message)
    }
  }
  logger.on('entry', collect)
  t.after(() => logger.off('entry', collect))
  return warnings
}

test('logs why a tunnel was closed with the prefix of the service only', async t => {
  const f = await fixture(t)
  const warnings = collectWarnings(t)
  const services = [
    ['abb_exec:package\0install\0secret-app\0', '"abb_exec:"']
    , ['host:transport:secret-phone\0', '"host:"']
    , ['secret-name\0', '"unnamed"']
    , ['Secret:name\0', '"unnamed"']
    , ['tcp:8080:secret.example\0', '"tcp:"']
  ] as const
  for (const [service, logged] of services) {
    const ws = await f.connect(await f.issue())
    const closed = once(ws, 'close')
    ws.send(adbPacket('OPEN', service, 1))
    await closed
    const warning = warnings.pop() ?? ''
    assert.ok(warning.includes(`"phone-1", refused service ${logged}: ADB `), warning)
    assert.doesNotMatch(warning, /secret/i)
    assert.equal(warnings.length, 0)
  }
})

test('logs why it closed a tunnel with an invalid packet', async t => {
  const f = await fixture(t)
  const warnings = collectWarnings(t)
  const ws = await f.connect(await f.issue())
  const closed = once(ws, 'close')
  const packet = adbPacket('OPEN', 'shell:secret\0', 1)
  packet.writeUInt32LE(0, 20)
  ws.send(packet)
  await closed
  assert.deepEqual(warnings, ['Closing the ADB tunnel to "phone-1": Invalid ADB packet magic'])
})

test('keeps the tunnel when it refuses a service that it does not support', async t => {
  const f = await fixture(t)
  const warnings = collectWarnings(t)
  const ws = await f.connect(await f.issue())
  for (const [service, forwarded] of [
    ['reverse:other:tcp:12345;tcp:54321\0', 'stf-refused:\0'], ['sync:\0', 'sync:\0']
  ] as const) {
    const answer = once(ws, 'message')
    ws.send(adbPacket('OPEN', service, 1))
    assert.deepEqual((await answer)[0], adbPacket('OPEN', forwarded, 1))
  }
  assert.equal(ws.readyState, WebSocket.OPEN)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!, /stream .*"phone-1", refused service "reverse:": ADB reverse request/)
  assert.doesNotMatch(warnings[0]!, /12345|54321/)
})

test('limits the log of refused services across tunnels', async t => {
  const f = await fixture(t)
  const warnings = collectWarnings(t)
  const refuse = async() => {
    const ws = await f.connect(await f.issue())
    const closed = once(ws, 'close')
    ws.send(adbPacket('OPEN', 'host:devices\0', 1))
    await closed
  }
  for (let i = 0; i < 13; i++) {
    await refuse()
  }
  assert.equal(warnings.length, 10)

  const now = performance.now.bind(performance)
  t.mock.method(performance, 'now', () => now() + 60000)
  await refuse()
  assert.equal(warnings.length, 12)
  assert.match(warnings[10]!, /not log 3 more/)
  assert.match(warnings[11]!, /"host:"/)
})

test('gateway shutdown closes active clients', async t => {
  const f = await fixture(t)
  const session = await f.issue()
  const ws = await f.connect(session)
  const closed = once(ws, 'close')
  await f.gateway.close()
  await closed
})

function stopRecorder(f: Awaited<ReturnType<typeof fixture>>, startedHere = true) {
  const stops: {token: string, serial: string}[] = []
  let pending: ReturnType<typeof deferred> | undefined
  f.access.open = async() => ({...f.target, remoteStartedHere: startedHere})
  f.access.stopRemote = async(token, target) => {
    stops.push({token, serial: target.serial})
    await pending?.promise
  }
  return {
    stops
    , hold() {
      pending = deferred()
      return pending
    }
  }
}

test('turns off the Remote ADB it started once the tunnel closes', async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  const session = await f.issue()
  const ws = await f.connect(session)
  // The socket may close before the response arrives
  const closed = once(ws, 'close')
  assert.equal((await f.remove(session)).status, 200)
  await closed
  assert.deepEqual(recorder.stops, [{token: 'stf-user-token', serial: f.target.serial}])
})

test('keeps Remote ADB on while another tunnel to the device is still open', async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  const first = await f.issue()
  await f.connect(first)
  // The second tunnel finds Remote ADB already on, but the gateway still owns it.
  f.access.open = async() => ({...f.target, remoteStartedHere: false})
  const second = await f.issue()
  await f.connect(second)
  assert.equal((await f.remove(first)).status, 200)
  assert.deepEqual(recorder.stops, [])
  assert.equal((await f.remove(second)).status, 200)
  assert.equal(recorder.stops.length, 1)
})

test('leaves Remote ADB on when it was already on before the tunnel', async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f, false)
  const session = await f.issue()
  await f.connect(session)
  assert.equal((await f.remove(session)).status, 200)
  assert.deepEqual(recorder.stops, [])
})

test('turns off Remote ADB when a tunnel is never connected', async t => {
  const f = await fixture(t, {ticketTtlMs: 50})
  const recorder = stopRecorder(f)
  await f.issue()
  await delay(150)
  assert.equal(recorder.stops.length, 1)
})

test('refuses a new tunnel to the device until Remote ADB has been turned off', async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  const stop = recorder.hold()
  const session = await f.issue()
  await f.connect(session)
  const removal = f.remove(session)
  while (recorder.stops.length === 0) {
    await delay(5)
  }
  const refused = await f.request()
  assert.equal(refused.status, 409)
  assert.equal((await refused.json() as {code?: string}).code, 'device_busy')
  stop.resolve()
  assert.equal((await removal).status, 200)
  const reopened = await f.request()
  assert.equal(reopened.status, 201)
})

test('gateway shutdown waits for Remote ADB to be turned off', async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  const stop = recorder.hold()
  const session = await f.issue()
  await f.connect(session)
  let closed = false
  const closing = f.gateway.close().then(() => {
    closed = true
  })
  while (recorder.stops.length === 0) {
    await delay(5)
  }
  await delay(20)
  assert.equal(closed, false)
  stop.resolve()
  await closing
  assert.equal(closed, true)
})

test('turns Remote ADB off with the token of the last tunnel to close', async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  const prepare = f.access.prepare.bind(f.access)
  f.access.prepare = async(token, serial, signal, keys) =>
    prepare(token === 'second-token' ? 'stf-user-token' : token, serial, signal, keys)
  f.access.check = async() => {}
  const first = await f.issue()
  await f.connect(first)
  f.access.open = async() => ({...f.target, remoteStartedHere: false})
  const response = await f.request({serial: f.target.serial}, 'second-token')
  assert.equal(response.status, 201)
  const second = await response.json() as {controlToken: string, id: string}
  assert.equal((await f.remove(first)).status, 200)
  assert.equal((await fetch(`${f.base}/adb-tunnel/v1/sessions/${second.id}`, {
    method: 'DELETE', headers: {Authorization: `Bearer ${second.controlToken}`}
  })).status, 200)
  assert.deepEqual(recorder.stops, [{token: 'second-token', serial: f.target.serial}])
})

test('turns Remote ADB off for a newer reservation while an older tunnel is still open',
  async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  const prepare = f.access.prepare.bind(f.access)
  f.access.prepare = async(token, serial, signal, keys) =>
    prepare(token === 'second-token' ? 'stf-user-token' : token, serial, signal, keys)
  f.access.check = async() => {}
  // The first tunnel's reservation has ended, but its next poll has not noticed yet.
  f.access.open = async() => ({...f.target, remoteStartedHere: false})
  const first = await f.issue()
  await f.connect(first)
  f.access.open = async() => ({
    ...f.target, reservationId: 'reservation-2', remoteStartedHere: true
  })
  const response = await f.request({serial: f.target.serial}, 'second-token')
  assert.equal(response.status, 201)
  const second = await response.json() as {controlToken: string, id: string}
  assert.equal((await fetch(`${f.base}/adb-tunnel/v1/sessions/${second.id}`, {
    method: 'DELETE', headers: {Authorization: `Bearer ${second.controlToken}`}
  })).status, 200)
  assert.deepEqual(recorder.stops, [{token: 'second-token', serial: f.target.serial}])
  assert.equal((await f.remove(first)).status, 200)
  assert.equal(recorder.stops.length, 1)
})

test('keeps the last tunnel\'s token for its Remote ADB while another tunnel starts and fails',
  async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  const prepare = f.access.prepare.bind(f.access)
  f.access.prepare = async(token, serial, signal, keys) =>
    prepare(token === 'second-token' ? 'stf-user-token' : token, serial, signal, keys)
  f.access.check = async() => {}
  const first = await f.issue()
  await f.connect(first)
  const called = deferred()
  const failing = deferred()
  f.access.open = async() => {
    called.resolve()
    await failing.promise
    throw new HttpError(403, 'Device is not owned by you')
  }
  const second = f.request({serial: f.target.serial}, 'second-token')
  await called.promise
  assert.equal((await f.remove(first)).status, 200)
  assert.deepEqual(recorder.stops, [])
  failing.resolve()
  assert.equal((await second).status, 403)
  for (let attempt = 0; recorder.stops.length === 0 && attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.deepEqual(recorder.stops, [{token: 'stf-user-token', serial: f.target.serial}])
})

test('rejects timers that Node would fire after 1 ms and a poll slower than a minute', () => {
  const options = {access: {} as never, publicUrl: 'http://127.0.0.1'}
  for (const limits of [{sessionTtlMs: 2 ** 31}, {ticketTtlMs: 2 ** 31}, {pollMs: 60001}]) {
    assert.throws(() => createGateway({...options, ...limits}), /at most/)
  }
})

test('leaves Remote ADB alone once a newer reservation found it already on', async t => {
  const f = await fixture(t)
  const recorder = stopRecorder(f)
  f.access.check = async() => {}
  const first = await f.issue()
  await f.connect(first)
  // The device was released and reserved again, and its new owner turned Remote ADB on.
  f.access.open = async() => ({
    ...f.target, reservationId: 'reservation-2', remoteStartedHere: false
  })
  const second = await f.issue()
  assert.equal((await f.remove(first)).status, 200)
  assert.equal((await f.remove(second)).status, 200)
  assert.deepEqual(recorder.stops, [])
})
