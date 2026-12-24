import assert from 'node:assert/strict'
import http from 'node:http'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {getSystemErrorMap} from 'node:util'
import logger from '../../lib/util/logger.js'
import {iosScreenWakeFailed} from '../../lib/util/automation-lease.js'
import {Coordinator} from '../../lib/units/coordinator/engine.js'
import {HttpFarmBackend} from '../../lib/units/coordinator/backend.js'
import {createCoordinatorApp} from '../../lib/units/coordinator/http.js'
import {CoordinatorAccess} from '../../lib/units/coordinator/access.js'
import type {StateStore} from '../../lib/units/coordinator/state.js'
import type {CoordinatorOptions, CoordinatorState, FarmDevice, GridSlot, GridStatus} from
  '../../lib/units/coordinator/types.js'

const apiToken = 'coordinator-test-token-'.repeat(2)
const stfToken = 'stf-private-test-token-'.repeat(2)
const bearer = 'Bearer ' + apiToken
const basic = 'Basic ' + Buffer.from('coordinator:' + apiToken).toString('base64')
const owner = 'coordinator@example.test'
const projectA = 'project-a-private-test-token-'.repeat(2)
const projectB = 'project-b-private-test-token-'.repeat(2)
const noSpaceErrno = [...getSystemErrorMap()].find(([, [name]]) => name === 'ENOSPC')![0]
interface UpstreamCall {
  method: string
  route: string
  body: any
  headers: http.IncomingHttpHeaders
}

async function listen(server: http.Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as {port: number}).port
}

async function jsonBody(req: http.IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk))
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return {promise, resolve}
}

class MemoryStore implements StateStore {
  state: CoordinatorState = {version: 2, maintenance: [], requests: [], leases: []}
  fail = false
  async load() {
 return structuredClone(this.state)
}
  async save(state: CoordinatorState) {
    if (this.fail) {
      throw Object.assign(new Error('private filesystem error ' + stfToken),
        {errno: noSpaceErrno, syscall: 'write'})
    }
    this.state = structuredClone(state)
  }
}

describe('coordinator HTTP and real upstream adapters', function() {
  const servers: http.Server[] = []
  afterEach(function() {
    for (const server of servers.splice(0)) {
      server.closeAllConnections()
      server.close()
    }
  })

  async function fixture(start = true, projects = false) {
    let time = Date.parse('2026-10-18T00:00:00Z')
    const store = new MemoryStore()
    const devices: FarmDevice[] = ['phone-a', 'phone-b'].map(serial => ({
      serial, model: 'Test phone', version: '15', platform: 'Android', provider: 'android-pool'
      , present: true, ready: true, status: 3, owner: null, usage: null, automationLeaseId: null
    }))
    const grid: GridStatus = {ready: true, nodes: devices.map((_, index) => ({
      id: 'node-' + index, availability: 'UP', slots: [{session: null, stereotype: {
        platformName: 'Android', 'appium:remoteAdbHost': 'adb.test'
      }}]
    }))}
    const stfCalls: UpstreamCall[] = []
    const gridCalls: typeof stfCalls = []
    let nextSession = 0
    let lagNextSessionDeletion = false
    let pendingSlotRetirement: GridSlot | undefined
    let inventoryFails = false
    let inventoryPause: {entered: ReturnType<typeof deferred>
      , release: ReturnType<typeof deferred>} | null = null
    let capturePause: {entered: ReturnType<typeof deferred>
      , release: ReturnType<typeof deferred>} | null = null
    let captureFailure: {status: number, code: string} | null = null
    let renewalPause: {serial: string, entered: ReturnType<typeof deferred>
      , release: ReturnType<typeof deferred>} | null = null
    const reply = (res: http.ServerResponse, value: unknown, status = 200) => {
      res.writeHead(status, {'Content-Type': 'application/json'})
      res.end(JSON.stringify(value))
    }
    const stf = http.createServer(async(req, res) => {
      const route = req.url!
      const body = await jsonBody(req)
      stfCalls.push({method: req.method!, route, body, headers: req.headers})
      if (req.headers.authorization !== 'Bearer ' + stfToken) {
        return reply(res, {success: false}, 401)
      }
      if (route === '/api/v1/user') {
        return reply(res, {success: true, user: {email: owner}})
      }
      if (route === '/api/v1/devices') {
        if (inventoryPause) {
          inventoryPause.entered.resolve()
          await inventoryPause.release.promise
        }
        return reply(res, inventoryFails ? {error: 'private upstream failure ' + stfToken} :
          {success: true, devices: devices.map(device => ({...device
            , provider: {name: device.provider}}))}, inventoryFails ? 502 : 200)
      }
      if (route === '/api/v1/user/devices' && req.method === 'POST') {
        if (capturePause) {
          capturePause.entered.resolve()
          await capturePause.release.promise
        }
        if (captureFailure) {
          const {status, code} = captureFailure
          captureFailure = null
          return reply(res, {success: false, code}, status)
        }
        const device = devices.find(item => item.serial === body.serial)!
        device.owner = {email: owner}
        device.usage = 'automation'
        device.automationLeaseId = body.leaseId
        return reply(res, {success: true, leaseId: body.leaseId})
      }
      const operation =
        /^\/api\/v1\/user\/devices\/([^/]+)\/automation\/(renew|release)$/.exec(route)
      if (operation) {
        if (operation[2] === 'renew' && renewalPause &&
            decodeURIComponent(operation[1]!) === renewalPause.serial) {
          renewalPause.entered.resolve()
          await renewalPause.release.promise
        }
        const device = devices.find(item => item.serial === decodeURIComponent(operation[1]!))!
        if (!device.owner || device.automationLeaseId !== body.leaseId) {
          return reply(res, {success: false}, 409)
        }
        if (operation[2] === 'release') {
          device.owner = null
          device.usage = null
          device.automationLeaseId = null
        }
        return reply(res, {success: true})
      }
      return reply(res, {success: false}, 404)
    })
    const appium = http.createServer(async(req, res) => {
      const route = req.url!
      const body = await jsonBody(req)
      gridCalls.push({method: req.method!, route, body, headers: req.headers})
      if (route === '/status') {
        reply(res, {value: grid})
        if (pendingSlotRetirement) {
          pendingSlotRetirement.session = null
          pendingSlotRetirement = undefined
          grid.ready = true
        }
        return
      }
      // Like Selenium Grid's CheckContentTypeHeader, on every route but /status and /readyz.
      const type = req.headers['content-type'] || ''
      if (type.toLowerCase().replace(/\s+/g, '') !== 'application/json;charset=utf-8') {
        reply(res, {value: {error: 'unknown error', message: type ?
          'Content-Type header does not indicate utf-8 encoded json: ' + type :
          'Content-Type header is missing'}}, 500)
        return
      }
      if (route === '/session' && req.method === 'POST') {
        const slot = grid.nodes.flatMap(node => node.slots).find(item => !item.session)!
        const sessionId = 'session-' + (++nextSession)
        slot.session = {sessionId, capabilities: body.capabilities.alwaysMatch}
        return reply(res, {value: {sessionId, capabilities: slot.session.capabilities}})
      }
      const session = /^\/session\/([^/]+)(\/.*)?$/.exec(route)
      const slot = grid.nodes.flatMap(node => node.slots)
        .find(item => item.session?.sessionId === session?.[1])
      if (!slot) {
        return reply(res, {value: {error: 'invalid session id', message: 'Unknown session'}}, 404)
      }
      if (req.method === 'DELETE' && !session![2]) {
        if (lagNextSessionDeletion) {
          lagNextSessionDeletion = false
          pendingSlotRetirement = slot
        }
        else {
          slot.session = null
        }
        return reply(res, {value: null})
      }
      return reply(res, {value: session![2] === '/source' ? '<App/>' : null})
    })
    servers.push(stf, appium)
    const stfUrl = await listen(stf)
    const gridUrl = await listen(appium)
    const options: CoordinatorOptions = {
      host: '127.0.0.1', port: 8080, publicUrl: 'http://127.0.0.1:8080'
      , stfApiUrl: stfUrl, appiumGridUrl: gridUrl, stfTokenFile: '/unused/stf'
      , apiTokenFile: '/unused/api', stateFile: '/unused/state', adbPoolsFile: '/unused/pools'
      , leaseTtlSeconds: 180, heartbeatIntervalSeconds: 30, pollIntervalSeconds: 1
      , maxDurationSeconds: 21600, maxParallel: 2, upstreamTimeoutSeconds: 1
    }
    const backend = new HttpFarmBackend(stfUrl, gridUrl, stfToken, 1000)
    const createEngine = () => new Coordinator(options, [{provider: 'android-pool', host: 'adb.test'
      , port: 5037, systemPorts: [8200, 8201]}], backend, store, () => time)
    const engine = createEngine()
    if (start) {
      await engine.start()
    }
    const access = new CoordinatorAccess(apiToken, projects ? [
      {id: 'a', tokenSha256: createHash('sha256').update(projectA).digest('hex'), maxParallel: 1}
    , {id: 'b', tokenSha256: createHash('sha256').update(projectB).digest('hex'), maxParallel: 1}
    ] : [])
    const app = http.createServer(createCoordinatorApp(engine, access))
    servers.push(app)
    const url = await listen(app)
    options.publicUrl = url
    const call = async(route: string, method = 'GET', body?: unknown,
      auth: string | null = bearer, headers: Record<string, string> = {}) => {
      const response = await fetch(url + route, {method, redirect: 'error'
        , headers: {'Content-Type': 'application/json', ...(auth ? {Authorization: auth} : {})
          , ...headers}, ...(body === undefined ? {} : {body: JSON.stringify(body)})})
      return {status: response.status, headers: response.headers
      , body: await response.json() as any}
    }
    const allocate = async(key = 'run-a') => {
      const response = await call('/api/v1/requests', 'POST', {runId: key, platform: 'Android'},
        bearer, {'Idempotency-Key': key})
      assert.equal(response.status, 202)
      await engine.tick()
      const request = await call('/api/v1/requests/' + response.body.request.id)
      assert.equal(request.body.request.state, 'allocated')
      const lease = await call('/api/v1/leases/' + request.body.request.leaseId)
      return lease.body.lease
    }
    return {engine, createEngine, backend, store, devices, grid, stfCalls, gridCalls, url, call
      , allocate, configureIPhone(index = 0) {
        const serial = 'IPHONE-' + (index === 0 ? 'A' : 'B')
        const version = '27.2'
        devices[index] = {...devices[index]!, serial, platform: 'iOS', version
          , ios: {wda: {profile: 'valid', checkedAt: new Date(time).toISOString()
            , expiresAt: new Date(time + 86400000).toISOString()}}}
        grid.nodes[index]!.slots[0]!.stereotype = {platformName: 'iOS', 'appium:udid': serial
          , 'appium:platformVersion': version}
        return serial
      }
      , failNextCapture(status: number, code: string) {
        captureFailure = {status, code}
      }
      , lagSessionDeletion() {
        grid.ready = false
        lagNextSessionDeletion = true
      }
      , advance(milliseconds: number) {
 time += milliseconds
}
      , failInventory() {
 inventoryFails = true
}
      , pauseInventory() {
        inventoryPause = {entered: deferred(), release: deferred()}
        return inventoryPause
      }
      , pauseCapture() {
        capturePause = {entered: deferred(), release: deferred()}
        return capturePause
      }
      , pauseRenewal(serial: string) {
        renewalPause = {serial, entered: deferred(), release: deferred()}
        return renewalPause
      }}
  }

  async function uncertainCapture() {
    const f = await fixture(false, true)
    const createdAt = Date.parse('2026-10-17T23:00:00Z')
    const id = '7c8b73f0-f012-49a7-9ce4-5b9ec8048afb'
    f.store.state.requests.push({id: 'failed-capture', projectId: 'a', key: 'uncertain'
      , fingerprint: 'failed-capture', input: {runId: 'uncertain', platform: 'Android'
        , queueTimeoutSeconds: 60, maxDurationSeconds: 1800}, state: 'failed'
      , createdAt, queueDeadlineAt: createdAt + 60000, leaseId: id, error: 'allocation_failed'})
    f.store.state.leases.push({id, projectId: 'a', requestId: 'failed-capture'
      , runId: 'uncertain', runner: 'appium', state: 'quarantined'
      , device: structuredClone(f.devices[0]!), capabilities: {'appium:udid': 'phone-a'
        , 'appium:remoteAdbHost': 'adb.test', platformName: 'Android'}
      , createdAt, expiresAt: createdAt + 180000, deadlineAt: createdAt + 1800000
      , captureUncertain: true, finishState: 'released', error: 'cleanup_unconfirmed'})
    await f.engine.start()
    const body = {reconcileUnowned: true, serial: 'phone-a', captureTransportRetired: true
      , reason: 'Capture producer, all bus queues and consumer were retired under maintenance.'}
    return {...f, id, route: '/api/v1/leases/' + id + '/recover', body}
  }

  it('requires a complete operator acknowledgement before reconciling uncertain capture',
    async function() {
      const f = await uncertainCapture()
      const original = structuredClone(f.store.state)
      for (const body of [null, [], {force: true}, {...f.body, extra: true}
        , {...f.body, actor: 'operator'}, {...f.body, projectId: 'a'}
        , {...f.body, reconcileUnowned: false}, {...f.body, captureTransportRetired: false}
        , {...f.body, captureTransportRetired: 'true'}, {...f.body, serial: ''}
        , {...f.body, serial: 'phone-a\n'}, {...f.body, reason: ''}
        , {...f.body, reason: ' '}, {...f.body, reason: 'not\nretired'}
        , {...f.body, reason: 'x'.repeat(1025)}
        , {reconcileUnowned: true, serial: 'phone-a'}]) {
        const before = f.stfCalls.length
        const response = await f.call(f.route, 'POST', body)
        assert.equal(response.status, 400)
        assert.equal(f.stfCalls.length, before)
        assert.deepEqual(f.store.state, original)
      }
      assert.equal((await f.call(f.route, 'POST', f.body, null)).status, 401)
      for (const token of [projectA, projectB]) {
        assert.equal((await f.call(f.route, 'POST', f.body, 'Bearer ' + token)).status, 403)
      }
      assert.equal((await f.call(f.route, 'POST', {...f.body, serial: 'phone-b'})).status, 409)
      assert.deepEqual(f.store.state, original)
    })

  it('accepts a forced release only from the operator with a complete statement', async() => {
    const f = await uncertainCapture()
    const lease = f.engine.leaseView(f.id)
    const body = {forceRelease: true, deviceChecked: true, serial: 'phone-a', reason: 'Rebooted'}
    const seen: unknown[] = []
    f.engine.recover = async(id, input) => {
      seen.push([id, input])
      return lease
    }
    for (const invalid of [{...body, extra: true}, {...body, forceRelease: false}
      , {...body, deviceChecked: false}, {...body, deviceChecked: 'true'}, {...body, serial: ''}
      , {...body, reason: ' '}, {...body, reason: 'a\nb'}, {...body, reason: 'x'.repeat(1025)}
      , {...body, actor: 'operator'}, {forceRelease: true, serial: 'phone-a', reason: 'Rebooted'}
      , {...f.body, forceRelease: true}]) {
      const response = await f.call(f.route, 'POST', invalid)
      assert.equal(response.status, 400)
      assert.equal(response.body.error.code, 'invalid_forced_release')
    }
    assert.equal((await f.call(f.route, 'POST', body, null)).status, 401)
    for (const token of [projectA, projectB]) {
      assert.equal((await f.call(f.route, 'POST', body, 'Bearer ' + token)).status, 403)
    }
    assert.deepEqual(seen, [])
    assert.equal((await f.call(f.route, 'POST', body)).status, 202)
    assert.deepEqual(seen, [[f.id, {serial: 'phone-a', reason: 'Rebooted', deviceChecked: true
      , actor: 'operator', projectId: 'legacy'}]])
  })

  it('keeps ordinary cleanup conservative and explicitly audits operator reconciliation',
    async function() {
      const f = await uncertainCapture()
      const history = structuredClone(f.store.state.requests)
      assert.equal((await f.call(f.route, 'POST', {})).status, 202)
      assert.equal(f.store.state.leases[0]!.state, 'quarantined')
      const response = await f.call(f.route, 'POST', f.body)
      assert.equal(response.status, 202)
      assert.equal(response.body.lease.state, 'expired')
      const lease = f.store.state.leases[0]!
      assert.equal(lease.captureUncertain, undefined)
      assert.equal(lease.error, undefined)
      assert.deepEqual(lease.captureReconciliation, {at: Date.parse('2026-10-18T00:00:00Z')
        , previousError: 'cleanup_unconfirmed', mode: 'unowned-capture'
        , captureTransportRetired: true, reason: f.body.reason, actor: 'operator'
        , projectId: 'legacy'})
      assert.deepEqual(f.store.state.requests, history)
      assert.equal(f.store.state.leases.length, 1)
      assert.ok(f.stfCalls.every(call => call.method === 'GET'))
      assert.ok(f.gridCalls.every(call => call.method === 'GET' && call.route === '/status'))
      const saved = structuredClone(f.store.state)
      f.advance(1000)
      assert.equal((await f.call(f.route, 'POST', f.body)).status, 202)
      assert.deepEqual(f.store.state, saved)
      assert.equal((await f.call(f.route, 'POST', {...f.body, serial: 'phone-b'})).status, 409)
      assert.deepEqual(f.store.state, saved)
    })

  it('can retry reconciliation when the HTTP connection closes after its durable save',
    async function() {
      const f = await uncertainCapture()
      const entered = deferred()
      const release = deferred()
      const originalSave = f.store.save.bind(f.store)
      let commits = 0
      f.store.save = async state => {
        await originalSave(state)
        commits++
        entered.resolve()
        await release.promise
      }
      const abort = new AbortController()
      const pending = fetch(f.url + f.route, {method: 'POST', signal: abort.signal
        , headers: {Authorization: bearer, 'Content-Type': 'application/json'}
        , body: JSON.stringify(f.body)})
      const rejected = assert.rejects(pending, error => (error as Error).name === 'AbortError')
      await entered.promise
      abort.abort()
      release.resolve()
      await rejected
      const response = await f.call(f.route, 'POST', f.body)
      assert.equal(response.status, 202)
      assert.equal(response.body.lease.state, 'expired')
      assert.equal(commits, 1)
      assert.equal(f.store.state.leases[0]!.captureReconciliation!.previousError,
        'cleanup_unconfirmed')
    })

  it('fails liveness when a reconciled capture cannot be durably saved', async function() {
    const f = await uncertainCapture()
    f.store.fail = true
    const failed = await f.call(f.route, 'POST', f.body)
    assert.equal(failed.status, 503)
    assert.equal(failed.body.error.code, 'state_unavailable')
    assert.equal(f.engine.leaseView(f.id).state, 'quarantined')
    assert.equal(f.store.state.leases[0]!.state, 'quarantined')
    const health = await f.call('/healthz', 'GET', undefined, null)
    assert.equal(health.status, 503)
    assert.deepEqual(health.body, {healthy: false})
  })

  it('exposes readiness before recovery and refuses allocation before startup', async function() {
    const f = await fixture(false)
    const health = await f.call('/healthz', 'GET', undefined, null)
    assert.equal(health.status, 200)
    assert.deepEqual(health.body, {healthy: true})
    assert.equal((await f.call('/readyz', 'GET', undefined, null)).status, 503)
    const response = await f.call('/api/v1/requests', 'POST', {runId: 'early', platform: 'Android'},
      bearer, {'Idempotency-Key': 'early'})
    assert.equal(response.status, 503)
    assert.equal(f.stfCalls.length, 0)
    await f.engine.start()
    assert.equal((await f.call('/readyz', 'GET', undefined, null)).status, 200)
  })

  it('accepts Bearer and Basic authentication and rejects wrong tokens', async function() {
    const f = await fixture()
    for (const token of [bearer, basic]) {
      const result = await f.call('/api/v1/status', 'GET', undefined, token)
      assert.equal(result.status, 200)
      assert.equal(result.headers.get('cache-control'), 'no-store')
    }
    for (const token of [null, 'Bearer wrong', 'Basic ' +
      Buffer.from('other:' + apiToken).toString('base64')]) {
      const result = await f.call('/api/v1/status', 'GET', undefined, token)
      assert.equal(result.status, 401)
      assert.match(result.headers.get('www-authenticate')!, /Basic/)
      assert.doesNotMatch(JSON.stringify(result.body), new RegExp(apiToken))
    }
  })

  it('validates allocation input and enforces HTTP idempotency before dispatch', async function() {
    const f = await fixture()
    const body = {runId: 'run-a', platform: 'Android'}
    assert.equal((await f.call('/api/v1/requests', 'POST', body)).status, 400)
    for (const invalid of [[], {...body, extra: true}, {...body, platform: 'Windows'}
      , {...body, runId: ''}, {...body, queueTimeoutSeconds: 0}
      , {...body, maxDurationSeconds: 21601}]) {
      assert.equal((await f.call('/api/v1/requests', 'POST', invalid, bearer,
        {'Idempotency-Key': 'invalid'})).status, 400)
    }
    const first = await f.call('/api/v1/requests', 'POST', body, bearer,
      {'Idempotency-Key': 'same'})
    const again = await f.call('/api/v1/requests', 'POST', body, bearer,
      {'Idempotency-Key': 'same'})
    assert.equal(first.body.request.id, again.body.request.id)
    assert.equal((await f.call('/api/v1/requests', 'POST', {...body, runId: 'other'}, bearer,
      {'Idempotency-Key': 'same'})).status, 409)
    assert.equal(f.stfCalls.filter(item => item.method === 'POST').length, 0)
  })

  it('does not persist allocation requests with unsupported platforms or runners', async() => {
    const f = await fixture(true, true)
    const before = structuredClone(f.store.state)
    const body = {runId: 'run-a', platform: 'Android', runner: 'appium'}
    const key = {'Idempotency-Key': 'project-request'}
    const auth = 'Bearer ' + projectA
    for (const invalid of [{platform: ['Android']}, {platform: ['iOS']}
      , {runner: ['appium']}, {runner: 'maestro'}]) {
      const response = await f.call('/api/v1/requests', 'POST', {...body, ...invalid}, auth, key)
      assert.equal(response.status, 400, JSON.stringify(invalid))
      assert.equal(response.body.error.code, 'invalid_request')
      assert.deepEqual(f.store.state, before)
    }
    assert.equal((await f.call('/api/v1/requests', 'POST', body, auth, key)).status, 202)
    assert.equal(f.store.state.requests[0]?.input.runner, 'appium')
    assert.equal(f.store.state.requests[0]?.input.platform, 'Android')
  })

  it('runs W3C sessions, heartbeat and fenced cleanup over HTTP', async function() {
    const f = await fixture()
    f.grid.nodes.splice(1)
    const lease = await f.allocate()
    const gateway = '/api/v1/leases/' + lease.id + '/webdriver'
    const created = await f.call(gateway + '/session', 'POST', {capabilities: {
      alwaysMatch: {'appium:appPackage': 'test.package'}, firstMatch: [{}]
    }}, basic, {Cookie: 'private-cookie=secret', 'Idempotency-Key': 'private-idempotency'})
    assert.equal(created.status, 200)
    const session = created.body.value.sessionId
    assert.equal((await f.call(gateway + '/session/' + session + '/source')).body.value, '<App/>')
    const posted = f.gridCalls.find(item => item.route === '/session')!.body
    assert.equal(posted.capabilities.alwaysMatch['appium:udid'], lease.device.serial)
    assert.equal(posted.capabilities.alwaysMatch['appium:systemPort'], 8200)
    assert.equal(posted.capabilities.alwaysMatch['stf:leaseId'], lease.id)
    f.advance(60000)
    const renewed = await f.call('/api/v1/leases/' + lease.id + '/renew', 'POST', {})
    assert.equal(renewed.status, 200)
    assert.ok(Date.parse(renewed.body.lease.expiresAt) > Date.parse(lease.expiresAt))
    const observations = f.gridCalls.filter(item => item.route === '/status').length
    f.lagSessionDeletion()
    assert.equal((await f.call(gateway + '/session/' + session, 'DELETE')).status, 200)
    assert.equal(f.gridCalls.filter(item => item.route === '/status').length, observations + 2)
    assert.equal((await f.call('/api/v1/leases/' + lease.id, 'DELETE')).status, 202)
    await f.engine.tick()
    assert.equal((await f.call('/api/v1/leases/' + lease.id)).body.lease.state, 'released')
    assert.equal(f.devices[0]!.owner, null)
    assert.ok(f.stfCalls.some(item => item.route.endsWith('/automation/release') &&
      item.body.leaseId === lease.id))
    for (const call of f.gridCalls) {
      assert.equal(call.headers.authorization, undefined)
      assert.equal(call.headers.cookie, undefined)
      assert.equal(call.headers['idempotency-key'], undefined)
      assert.doesNotMatch(JSON.stringify(call), new RegExp(apiToken + '|' + stfToken))
    }
    assert.ok(f.stfCalls.every(call => call.headers.authorization === 'Bearer ' + stfToken))
  })

  it('omits parsed JSON bodies from upstream GET and HEAD WebDriver commands', async function() {
    const f = await fixture()
    const lease = await f.allocate()
    const gateway = '/api/v1/leases/' + lease.id + '/webdriver'
    const created = await f.call(gateway + '/session', 'POST', {
      capabilities: {alwaysMatch: {}, firstMatch: [{}]}
    })
    assert.equal(created.status, 200)
    const route = '/session/' + created.body.value.sessionId + '/source'
    for (const method of ['GET', 'HEAD']) {
      // Explicit JSON reproduces a parsed GET body without mocking the upstream adapter.
      const result = await new Promise<{status: number, body: string}>((resolve, reject) => {
        const request = http.request(f.url + gateway + route, {
          method, headers: {Authorization: bearer, 'Content-Type': 'application/json'
            , 'Content-Length': 2}
        }, response => {
          const chunks: Buffer[] = []
          response.on('data', chunk => chunks.push(Buffer.from(chunk)))
          response.once('end', () => resolve({status: response.statusCode!
            , body: Buffer.concat(chunks).toString()}))
          response.once('error', reject)
        })
        request.once('error', reject)
        request.end('{}')
      })
      assert.equal(result.status, 200, result.body)
      if (method === 'GET') {
        assert.equal(JSON.parse(result.body).value, '<App/>')
      }
      else {
        assert.equal(result.body, '')
      }
      const forwarded = f.gridCalls.find(call => call.method === method && call.route === route)
      assert.ok(forwarded, 'The command must reach the real upstream HTTP adapter')
      assert.equal(forwarded.body, null, method + ' must not carry a JSON payload upstream')
      assert.ok(!forwarded.headers['content-length'] || forwarded.headers['content-length'] === '0')
      assert.equal(f.engine.leaseView(lease.id).state, 'active')
    }
  })

  it('cancels declared and chunked oversized WebDriver responses before EOF', async function() {
    this.timeout(7000)
    const declaredClosed = deferred()
    const streamedClosed = deferred()
    const maxBytes = 32 * 1024 * 1024
    const chunk = Buffer.alloc(1024 * 1024, 'a')
    const grid = http.createServer((req, res) => {
      if (req.url === '/declared') {
        res.once('close', declaredClosed.resolve)
        res.writeHead(200, {'Content-Length': maxBytes + 1})
        res.flushHeaders()
        return
      }
      res.once('close', streamedClosed.resolve)
      res.writeHead(200, {'Content-Type': 'application/octet-stream'})
      const write = async() => {
        for (let sent = 0; sent <= maxBytes && !res.destroyed; sent += chunk.length) {
          if (!res.write(chunk)) {
            await Promise.race([once(res, 'drain'), streamedClosed.promise])
          }
        }
      }
      write().catch(error => res.destroy(error as Error))
    })
    servers.push(grid)
    const origin = await listen(grid)
    const backend = new HttpFarmBackend(origin, origin, stfToken, 5000)
    const oversized = {status: 502, message: /Oversized WebDriver response/}
    await assert.rejects(backend.webdriver('GET', '/declared'), oversized)
    await declaredClosed.promise
    await assert.rejects(backend.webdriver('GET', '/streamed'), oversized)
    await streamedClosed.promise
  })

  for (const phase of ['inventory', 'capture'] as const) {
    it(`keeps HTTP heartbeat and commands available during slow ${phase}`, async function() {
      const f = await fixture()
      const active = await f.allocate('active-worker')
      const gateway = '/api/v1/leases/' + active.id + '/webdriver'
      const created = await f.call(gateway + '/session', 'POST', {capabilities: {
        firstMatch: [{platformName: 'ANDROID'}]
      }})
      assert.equal(created.status, 200)
      await f.call('/api/v1/requests', 'POST', {runId: 'slow', platform: 'Android'},
        bearer, {'Idempotency-Key': 'slow'})
      const pause = phase === 'inventory' ? f.pauseInventory() : f.pauseCapture()
      const scheduling = f.engine.tick()
      await pause.entered.promise
      try {
        f.advance(60000)
        const heartbeat = await Promise.race([
          f.call('/api/v1/leases/' + active.id + '/renew', 'POST', {})
        , new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error('HTTP heartbeat blocked by scheduling IO')), 500)
        })])
        assert.equal(heartbeat.status, 200)
        assert.ok(Date.parse(heartbeat.body.lease.expiresAt) > Date.parse(active.expiresAt))
        const source = await f.call(gateway + '/session/' +
          created.body.value.sessionId + '/source')
        assert.equal(source.status, 200)
        assert.equal(source.body.value, '<App/>')
      }
      finally {
        pause.release.resolve()
        await scheduling
      }
    })
  }

  it('does not block another HTTP worker behind a slow gateway ownership check', async function() {
    const f = await fixture()
    const first = await f.allocate('first-worker')
    const second = await f.allocate('second-worker')
    const pause = f.pauseRenewal(first.device.serial)
    const gateway = f.call('/api/v1/leases/' + first.id + '/webdriver/session', 'POST', {
      capabilities: {firstMatch: [{platformName: 'ANDROID'}]}
    })
    await pause.entered.promise
    try {
      f.advance(60000)
      const heartbeat = await Promise.race([
        f.call('/api/v1/leases/' + second.id + '/renew', 'POST', {})
      , new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error('HTTP heartbeat blocked by gateway fence IO')), 500)
      })])
      assert.equal(heartbeat.status, 200)
    }
    finally {
      pause.release.resolve()
      assert.equal((await gateway).status, 200)
    }
  })

  it('rejects nested and firstMatch connection overrides before contacting Grid', async function() {
    const f = await fixture()
    const lease = await f.allocate()
    const route = '/api/v1/leases/' + lease.id + '/webdriver/session'
    for (const supplied of [
      {alwaysMatch: {'appium:options': {udid: 'foreign'}}}
      , {firstMatch: [{'appium:systemPort': 8999}]}
      , {alwaysMatch: {'appium:udid': 'foreign'}, firstMatch: [{}]}
    ]) {
      const response = await f.call(route, 'POST', {capabilities: supplied})
      assert.ok([400, 409].includes(response.status))
      assert.equal(response.body.value.stacktrace, '')
    }
    assert.equal(f.gridCalls.filter(call => call.route === '/session').length, 0)
  })

  it('forwards permitted Appium settings and rejects client control of the host and route',
    async() => {
      const f = await fixture()
      const lease = await f.allocate()
      const route = '/api/v1/leases/' + lease.id + '/webdriver/session'
      const capture = f.stfCalls.find(call => call.route === '/api/v1/user/devices')!
      assert.equal(Object.hasOwn(capture.body, 'screenLifecycle'), false)
      for (const capability of [
        {udid: 'another-phone'}
      , {'appium:app': 'https://example.test/external.apk'}
      , {'appium:otherApps': ['file:///tmp/other.apk']}
      , {'appium:wdaBaseUrl': 'http://127.0.0.1:1234'}
      , {'appium:mjpegScreenshotUrl': 'http://127.0.0.1:9100'}
      , {'appium:chromedriverExecutable': '/tmp/executable'}
      , {'appium:useNewWDA': true}
      , {'appium:fullReset': true}
      ]) {
        const response = await f.call(route, 'POST', {capabilities: {firstMatch: [capability]}})
        assert.equal(response.status, 400, JSON.stringify(capability))
      }
      assert.equal(f.gridCalls.filter(call => call.route === '/session').length, 0)
      const response = await f.call(route, 'POST', {capabilities: {
        alwaysMatch: {platformName: 'android', acceptInsecureCerts: true
          , 'appium:appPackage': 'test.package', 'appium:appWaitDuration': 30000
          , 'appium:appWaitForLaunch': false}
      , firstMatch: [{'appium:appActivity': '.MainActivity', 'appium:language': 'en'}]
      }})
      assert.equal(response.status, 200)
      const create = f.gridCalls.find(call => call.route === '/session')!
      const sent = create.body.capabilities.alwaysMatch
      assert.equal(sent.platformName, 'Android')
      assert.equal(sent['appium:udid'], lease.device.serial)
      assert.equal(sent['stf:leaseId'], lease.id)
      assert.equal(sent.acceptInsecureCerts, true)
      assert.equal(sent['appium:appPackage'], 'test.package')
      assert.equal(sent['appium:appActivity'], '.MainActivity')
      assert.equal(sent['appium:language'], 'en')
      assert.equal(sent['appium:appWaitDuration'], 30000)
      assert.equal(sent['appium:appWaitForLaunch'], false)
    })

  it('fails a confirmed iPhone wake refusal without quarantining or retrying the capture',
    async() => {
      const f = await fixture()
      const serial = f.configureIPhone()
      const submit = (runId: string) => f.call('/api/v1/requests', 'POST',
        {runId, platform: 'iOS', serial}, bearer, {'Idempotency-Key': runId})
      const request = await submit('wake-refused')
      assert.equal(request.status, 202)
      f.failNextCapture(409, 'device_unavailable')
      await f.engine.tick()
      assert.equal(f.engine.requestView(request.body.request.id).state, 'queued')

      f.failNextCapture(409, iosScreenWakeFailed)
      await f.engine.tick()
      const failed = f.engine.requestView(request.body.request.id)
      assert.equal(failed.state, 'failed')
      assert.equal(failed.error, iosScreenWakeFailed)
      assert.ok(failed.leaseId)
      assert.equal(f.engine.leaseView(failed.leaseId).state, 'released')
      const refusedLease = f.store.state.leases.find(lease => lease.id === failed.leaseId)
      assert.ok(refusedLease)
      assert.equal(Object.hasOwn(refusedLease, 'captureUncertain'), false)
      await f.engine.tick()
      assert.deepEqual(f.stfCalls.filter(call => call.route.startsWith('/api/v1/user/devices'))
        .map(call => call.route), ['/api/v1/user/devices', '/api/v1/user/devices'])

      const retry = await submit('device-now-awake')
      assert.equal(retry.status, 202)
      await f.engine.tick()
      assert.equal(f.engine.requestView(retry.body.request.id).state, 'allocated')
    })

  it('tries the next iPhone after a confirmed wake refusal, even after a restart', async() => {
    const f = await fixture()
    const first = f.configureIPhone()
    const second = f.configureIPhone(1)
    const request = await f.call('/api/v1/requests', 'POST',
      {runId: 'wake-fallback', platform: 'iOS'}, bearer, {'Idempotency-Key': 'wake-fallback'})
    assert.equal(request.status, 202)
    const id = request.body.request.id
    f.failNextCapture(409, iosScreenWakeFailed)
    await f.engine.tick()
    const queued = f.engine.requestView(id)
    assert.equal(queued.state, 'queued')
    assert.equal(Object.hasOwn(queued, 'leaseId'), false)
    assert.equal(Object.hasOwn(queued, 'error'), false)
    const [refusedLease] = f.store.state.leases
    assert.ok(refusedLease)
    assert.equal(refusedLease.state, 'released')
    assert.equal(refusedLease.error, iosScreenWakeFailed)
    assert.equal(Object.hasOwn(refusedLease, 'captureUncertain'), false)

    const restarted = f.createEngine()
    await restarted.start()
    await restarted.tick()
    const allocated = restarted.requestView(id)
    assert.equal(allocated.state, 'allocated')
    assert.ok(allocated.leaseId)
    assert.equal(restarted.leaseView(allocated.leaseId).device.serial, second)
    assert.deepEqual(f.stfCalls.filter(call => call.route === '/api/v1/user/devices')
      .map(call => call.body.serial), [first, second])
  })

  it('keeps the original queue timeout after all iPhones refuse to wake', async() => {
    const f = await fixture()
    const first = f.configureIPhone()
    const second = f.configureIPhone(1)
    const request = await f.call('/api/v1/requests', 'POST',
      {runId: 'no-wake', platform: 'iOS', queueTimeoutSeconds: 10}, bearer,
      {'Idempotency-Key': 'no-wake'})
    assert.equal(request.status, 202)
    const id = request.body.request.id
    f.failNextCapture(409, iosScreenWakeFailed)
    await f.engine.tick()
    f.advance(5000)
    f.failNextCapture(409, iosScreenWakeFailed)
    await f.engine.tick()
    await f.engine.tick()
    assert.equal(f.engine.requestView(id).state, 'queued')

    f.advance(5000)
    await f.engine.tick()
    const expired = f.engine.requestView(id)
    assert.equal(expired.state, 'expired')
    assert.equal(expired.error, 'queue_timeout')
    assert.equal(Object.hasOwn(expired, 'leaseId'), false)
    assert.deepEqual(f.stfCalls.filter(call => call.route === '/api/v1/user/devices')
      .map(call => call.body.serial), [first, second])
  })

  it('keeps an ambiguous iPhone capture timeout in quarantine', async() => {
    const f = await fixture()
    const serial = f.configureIPhone()
    f.configureIPhone(1)
    f.failNextCapture(504, iosScreenWakeFailed)
    const request = await f.call('/api/v1/requests', 'POST',
      {runId: 'wake-timed-out', platform: 'iOS'}, bearer,
      {'Idempotency-Key': 'wake-timed-out'})
    assert.equal(request.status, 202)
    await f.engine.tick()
    const failed = f.engine.requestView(request.body.request.id)
    assert.equal(failed.state, 'failed')
    assert.equal(failed.error, 'allocation_failed')
    assert.ok(failed.leaseId)
    assert.equal(f.engine.leaseView(failed.leaseId).state, 'quarantined')
    assert.equal(f.store.state.leases[0]?.captureUncertain, true)
    await f.engine.tick()
    assert.deepEqual(f.stfCalls.filter(call => call.route === '/api/v1/user/devices')
      .map(call => call.body.serial), [serial])
  })

  it('accepts typed device-scoped iOS startup options and rejects nonscalar values', async() => {
    const f = await fixture()
    const serial = f.configureIPhone()
    const request = await f.call('/api/v1/requests', 'POST',
      {runId: 'ios-options', platform: 'iOS', serial}, bearer,
      {'Idempotency-Key': 'ios-options'})
    assert.equal(request.status, 202)
    await f.engine.tick()
    const allocated = f.engine.requestView(request.body.request.id)
    assert.ok(allocated.leaseId)
    const capture = f.stfCalls.find(call => call.route === '/api/v1/user/devices')!
    assert.equal(capture.body.screenLifecycle, true)
    const route = '/api/v1/leases/' + allocated.leaseId + '/webdriver/session'
    for (const capability of [
      {'appium:deviceName': ['iPhone']}
    , {'appium:autoAcceptAlerts': 'true'}
    , {'appium:autoDismissAlerts': 1}
    , {'appium:orientation': {}}
    , {'appium:orientation': 'diagonal'}
    , {'appium:appLaunchStateTimeoutSec': '30'}
    , {'appium:appLaunchStateTimeoutSec': 240}
    , {'appium:appWaitDuration': 1.5}
    , {'appium:waitForIdleTimeout': true}
    , {'appium:wdaEventloopIdleDelay': -1}
    ]) {
      const response = await f.call(route, 'POST', {
        capabilities: {alwaysMatch: capability}
      })
      assert.equal(response.status, 400, JSON.stringify(capability))
    }
    assert.equal(f.gridCalls.filter(call => call.route === '/session').length, 0)
    const supplied = {
      'appium:deviceName': 'iPhone', 'appium:autoAcceptAlerts': true
    , 'appium:autoDismissAlerts': false, 'appium:orientation': 'PORTRAIT'
    , 'appium:appLaunchStateTimeoutSec': 10.5, 'appium:waitForIdleTimeout': 0
    , 'appium:wdaEventloopIdleDelay': 2
    }
    const result = await f.call(route, 'POST', {capabilities: {alwaysMatch: supplied}})
    assert.equal(result.status, 200)
    const create = f.gridCalls.find(call => call.route === '/session')!
    const sent = create.body.capabilities.alwaysMatch
    for (const [key, value] of Object.entries(supplied)) {
      assert.equal(sent[key], value)
    }
    assert.equal(sent['appium:udid'], 'IPHONE-A')
    assert.equal(sent['appium:platformVersion'], '27.2')
  })

  it('rejects malformed W3C arrays rather than silently rewriting them', async function() {
    const f = await fixture()
    const lease = await f.allocate()
    const route = '/api/v1/leases/' + lease.id + '/webdriver/session'
    for (const capabilities of [[], {alwaysMatch: []}, {firstMatch: []}, {firstMatch: [[]]}]) {
      const result = await f.call(route, 'POST', {capabilities})
      assert.equal(result.status, 400, 'Invalid capabilities: ' + JSON.stringify(capabilities))
    }
    assert.equal(f.gridCalls.filter(call => call.route === '/session').length, 0)
  })

  it('prevents a lease from sending commands to another lease session', async function() {
    const f = await fixture()
    const first = await f.allocate('first')
    const second = await f.allocate('second')
    const firstPath = '/api/v1/leases/' + first.id + '/webdriver/session'
    const secondPath = '/api/v1/leases/' + second.id + '/webdriver/session'
    const body = {capabilities: {alwaysMatch: {}, firstMatch: [{}]}}
    const own = await f.call(firstPath, 'POST', body)
    const foreign = await f.call(secondPath, 'POST', body)
    assert.notEqual(own.body.value.sessionId, foreign.body.value.sessionId)
    const count = f.gridCalls.length
    const result = await f.call(firstPath + '/' + foreign.body.value.sessionId + '/source')
    assert.equal(result.status, 404)
    assert.equal(result.body.value.error, 'invalid session id')
    assert.equal(f.gridCalls.length, count)
  })

  it('rejects encoded traversal and queries before forwarding', async function() {
    const f = await fixture()
    const lease = await f.allocate()
    const prefix = '/api/v1/leases/' + lease.id + '/webdriver'
    const before = f.gridCalls.length
    for (const route of ['/session/%2e%2e/status', '/session/a%2fb/source'
      , '/session/a%5cb/source', '/session/a%00/source', '/session/%E0%A4%A/source'
      , '/session/a/source?forwarded=true']) {
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(f.url + '/', {method: 'GET', path: prefix + route
          , headers: {Authorization: bearer}}, res => {
          res.resume()
          res.on('end', () => resolve(res.statusCode!))
        })
        req.on('error', reject)
        req.end()
      })
      assert.ok(status >= 400 && status < 500, route + ' returned ' + status)
    }
    assert.equal(f.gridCalls.length, before)
  })

  it('GET polling never renews worker ownership', async function() {
    const f = await fixture()
    const lease = await f.allocate()
    const renews = f.stfCalls.filter(call => call.route.endsWith('/automation/renew')).length
    f.advance(60000)
    for (const route of ['/api/v1/status', '/api/v1/leases', '/api/v1/leases/' + lease.id
      , '/api/v1/requests/' + lease.requestId]) {
      assert.equal((await f.call(route)).status, 200)
    }
    const current = (await f.call('/api/v1/leases/' + lease.id)).body.lease
    assert.equal(current.expiresAt, lease.expiresAt)
    assert.equal(f.stfCalls.filter(call => call.route.endsWith('/automation/renew')).length, renews)
    assert.equal((await f.call('/api/v1/leases/' + lease.id + '/renew')).status, 404)
  })

  it('namespaces idempotency and enforces fair project quotas', async function() {
    const f = await fixture(true, true)
    const submit = async(token: string, key: string) => {
      const result = await f.call('/api/v1/requests', 'POST', {runId: key, platform: 'Android'},
        'Bearer ' + token, {'Idempotency-Key': key})
      assert.equal(result.status, 202)
      return result.body.request
    }
    const first = await submit(projectA, 'shared-key')
    const queued = await submit(projectA, 'second-a')
    const other = await submit(projectB, 'shared-key')
    assert.notEqual(first.id, other.id)
    await f.engine.tick()
    const a = (await f.call('/api/v1/requests/' + first.id, 'GET', undefined,
      'Bearer ' + projectA)).body.request
    assert.equal(a.state, 'allocated')
    assert.equal((await f.call('/api/v1/requests/' + queued.id, 'GET', undefined,
      'Bearer ' + projectA)).body.request.state, 'queued')
    assert.equal((await f.call('/api/v1/requests/' + other.id, 'GET', undefined,
      'Bearer ' + projectB)).body.request.state, 'allocated')
    assert.equal((await f.call('/api/v1/leases', 'GET', undefined,
      'Bearer ' + projectA)).body.leases.length, 1)
    for (const [method, route] of [
      ['GET', '/api/v1/requests/' + first.id], ['DELETE', '/api/v1/requests/' + first.id]
    , ['GET', '/api/v1/leases/' + a.leaseId], ['DELETE', '/api/v1/leases/' + a.leaseId]
    , ['POST', '/api/v1/leases/' + a.leaseId + '/renew']
    , ['POST', '/api/v1/leases/' + a.leaseId + '/webdriver/session']
    ]) {
      assert.equal((await f.call(route!, method!, method === 'GET' ? undefined : {},
        'Bearer ' + projectB)).status, 404)
    }
    assert.equal((await f.call('/api/v1/leases/' + a.leaseId + '/recover', 'POST', {},
      'Bearer ' + projectA)).status, 403)
    await f.call('/api/v1/leases/' + a.leaseId, 'DELETE', undefined, 'Bearer ' + projectA)
    await f.engine.tick()
    assert.equal((await f.call('/api/v1/requests/' + queued.id, 'GET', undefined,
      'Bearer ' + projectA)).body.request.state, 'allocated')
  })

  it('lets an operator revoke an exact lease across projects after Appium cleanup', async() => {
    const f = await fixture(true, true)
    const allocate = async(token: string, runId: string) => {
      const receipt = await f.call('/api/v1/requests', 'POST',
        {runId, platform: 'Android', serial: 'phone-a'}, 'Bearer ' + token,
        {'Idempotency-Key': runId})
      assert.equal(receipt.status, 202)
      await f.engine.tick()
      const {body} = await f.call('/api/v1/requests/' + receipt.body.request.id)
      assert.equal(body.request.state, 'allocated')
      return body.request.leaseId as string
    }
    const leaseId = await allocate(projectA, 'operator-release-a')
    const path = '/api/v1/leases/' + leaseId
    const created = await f.call(path + '/webdriver/session', 'POST',
      {capabilities: {alwaysMatch: {}, firstMatch: [{}]}}, 'Bearer ' + projectA)
    assert.equal(created.status, 200)
    const sessionId = created.body.value.sessionId
    assert.equal((await f.call(path, 'DELETE', {}, 'Bearer ' + projectB)).status, 404)
    assert.equal(f.devices[0]!.automationLeaseId, leaseId)

    f.lagSessionDeletion()
    const release = f.backend.release.bind(f.backend)
    f.backend.release = async(serial, id) => {
      assert.equal(serial, 'phone-a')
      assert.equal(id, leaseId)
      assert.ok(f.gridCalls.some(call => call.method === 'DELETE' &&
        call.route === '/session/' + sessionId))
      assert.ok(!f.grid.nodes.some(node => node.slots.some(slot =>
        slot.session?.sessionId === sessionId)))
      return release(serial, id)
    }
    const revoked = await f.call(path, 'DELETE')
    assert.equal(revoked.status, 202)
    assert.equal(revoked.body.lease.state, 'cleaning')
    assert.equal(f.devices[0]!.automationLeaseId, leaseId)
    await f.engine.tick()
    assert.equal((await f.call(path)).body.lease.state, 'released')
    assert.equal(f.devices[0]!.automationLeaseId, null)

    const replacement = await allocate(projectB, 'operator-release-b')
    assert.notEqual(replacement, leaseId)
    assert.equal((await f.call(path, 'DELETE')).body.lease.state, 'released')
    await f.engine.tick()
    assert.equal(f.devices[0]!.automationLeaseId, replacement)
  })

  it('redacts storage and upstream errors from HTTP responses and status', async function() {
    const f = await fixture()
    f.failInventory()
    await f.call('/api/v1/requests', 'POST', {runId: 'queued', platform: 'Android'}, bearer,
      {'Idempotency-Key': 'queued'})
    await f.engine.tick()
    const status = await f.call('/api/v1/status')
    assert.equal(status.body.lastError, 'Farm inventory is temporarily unavailable')
    const diagnostics: string[] = []
    const onLog = (entry: logger.Entry) => {
      if (entry.tag === 'coordinator' && entry.priority === logger.Level.ERROR) {
        diagnostics.push(entry.message)
      }
    }
    logger.on('entry', onLog)
    try {
      f.store.fail = true
      const failed = await f.call('/api/v1/requests', 'POST', {runId: 'fail', platform: 'Android'},
        bearer, {'Idempotency-Key': 'fail'})
      assert.equal(failed.status, 503)
      assert.equal(failed.body.error.code, 'state_unavailable')
      const ready = await f.call('/readyz', 'GET', undefined, null)
      const health = await f.call('/healthz', 'GET', undefined, null)
      assert.equal(ready.status, 503)
      assert.equal(health.status, 503)
      assert.deepEqual(health.body, {healthy: false})
      assert.ok(diagnostics.some(message => /write.*ENOSPC/.test(message)))
      assert.doesNotMatch(diagnostics.join(' '), new RegExp(stfToken + '|private filesystem'))
      assert.doesNotMatch(JSON.stringify([status.body, failed.body, health.body]),
        new RegExp(stfToken + '|' + apiToken + '|private filesystem|ENOSPC|stack'))

      f.store.fail = false
      assert.equal((await f.call('/healthz', 'GET', undefined, null)).status, 503)
      const retry = await f.call('/api/v1/requests', 'POST', {runId: 'fail', platform: 'Android'},
        bearer, {'Idempotency-Key': 'fail'})
      assert.equal(retry.status, 503)
      assert.equal(retry.body.error.code, 'not_ready')
    }
    finally {
      logger.removeListener('entry', onLog)
    }
  })
  it('restricts every maintenance operation to the operator and validates JSON before draining',
    async() => {
    const f = await fixture(true, true)
    const id = '34725f38-4b42-4c84-94d8-31eb3baa2478'
    const body = {serial: 'IPHONE-A', operationId: id}
    for (const [route, method] of [['/api/v1/maintenance', 'POST']
      , ['/api/v1/maintenance/' + id, 'GET'], ['/api/v1/maintenance/' + id, 'DELETE']]) {
      assert.equal((await f.call(route!, method!, method === 'POST' ? body : undefined,
        'Bearer ' + projectA)).status, 403)
    }
    for (const value of [null, [], {}, {...body, force: true}
      , {...body, operationId: 'not-a-uuid'}, {...body, serial: 7}]) {
      assert.equal((await f.call('/api/v1/maintenance', 'POST', value)).status, 400)
      assert.deepEqual(f.store.state.maintenance, [])
    }
    assert.equal((await f.call('/api/v1/maintenance', 'POST', body)).status, 404)
    const invalid = await fetch(f.url + '/api/v1/maintenance', {method: 'POST'
      , headers: {Authorization: bearer, 'Content-Type': 'application/json'}, body: '{invalid'})
    assert.equal(invalid.status, 400)
    assert.deepEqual(f.store.state.maintenance, [])
  })

  it('reads the STF maintenance flag as a plain yes or no', async() => {
    const f = await fixture()
    assert.equal((await f.backend.devices())[0]!.maintenance, false)
    f.devices[0] = {...f.devices[0]!, maintenance: {email: 'admin@example.test', name: 'Admin'
      , reason: 'Stuck dialog', since: 1}} as unknown as typeof f.devices[0]
    assert.equal((await f.backend.devices())[0]!.maintenance, true)
  })

  it('sanitizes WDA metadata and verifies fresh upstream checks before reopening', async() => {
    const f = await fixture()
    const id = '34725f38-4b42-4c84-94d8-31eb3baa2478'
    const now = Date.parse('2026-10-18T00:00:00Z')
    f.devices[0] = {...f.devices[0]!, serial: 'IPHONE-A', platform: 'iOS'
      , ios: {wda: {profile: 'valid', checkedAt: new Date(now).toISOString()
        , expiresAt: new Date(now + 86400000).toISOString()}}}
    f.grid.nodes[0]!.slots[0]!.stereotype = {platformName: 'iOS', 'appium:udid': 'IPHONE-A'
      , 'appium:platformVersion': '15'}
    const route = '/api/v1/maintenance/' + id
    const started = await f.call('/api/v1/maintenance', 'POST',
      {serial: 'IPHONE-A', operationId: id})
    assert.equal(started.status, 202)
    assert.equal(started.body.maintenance.state, 'ready')
    assert.equal((await f.call(route)).body.maintenance.serial, 'IPHONE-A')
    const valid = structuredClone(f.devices[0]!.ios!)
    f.devices[0]!.ios!.wda.checkedAt = '2026-10-18'
    assert.equal((await f.backend.devices())[0]!.ios, undefined)
    assert.equal((await f.call(route, 'DELETE', {force: true})).status, 409)
    assert.equal(f.store.state.maintenance.length, 1)
    f.devices[0]!.ios = valid
    assert.equal((await f.call(route, 'DELETE')).status, 200)
    assert.equal((await f.call(route)).status, 404)
    assert.deepEqual(f.store.state.maintenance, [])
    assert.equal(f.stfCalls.filter(call => call.method !== 'GET').length, 0,
      'Maintenance API cannot capture or release STF ownership')
  })
})
