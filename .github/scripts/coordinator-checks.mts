//
// Use a device the way an Appium client of `stf coordinator` does: take a lease,
// open a session at its webdriverUrl, and end the lease by a release and by letting
// it expire. Starts Appium, a Selenium Grid with one relay slot and the coordinator
// itself, against an STF that already runs.
//
// usage: node coordinator-checks.mts <serial> <stf url>
//
// STF_API_AUTOMATION_LEASE_ACCOUNTS is the account to use, which STF must allow leases.
// APPIUM_GRID_DIR is what install-appium-grid.sh filled, STF_LOG_DIR gets the logs of
// the started programs, and PORT_BASE is the first of the ports they listen on.
//
// Stops at the first problem and exits 1. Tokens stay in memory and in a private
// temporary directory: they are never printed or put in an argument.
//

import childProcess from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {promisify} from 'util'

const USER = {
  name: 'coordinator'
, email: process.env.STF_API_AUTOMATION_LEASE_ACCOUNTS || 'coordinator@ci.local'
}
const TOOLS = path.resolve(process.env.APPIUM_GRID_DIR || 'appium-grid')
const LOG_DIR = path.resolve(process.env.STF_LOG_DIR || 'stf-logs')
const PORT_BASE = Number(process.env.PORT_BASE) || 4700
const PORTS = {
  appium: PORT_BASE
, hub: PORT_BASE + 1
, node: PORT_BASE + 2
, publish: PORT_BASE + 3
, subscribe: PORT_BASE + 4
, coordinator: PORT_BASE + 5
, system: PORT_BASE + 10
}
const APPIUM = `http://127.0.0.1:${PORTS.appium}`
const GRID = `http://127.0.0.1:${PORTS.hub}`
const COORDINATOR = `http://127.0.0.1:${PORTS.coordinator}`
const ADB_PORT = Number(process.env.ANDROID_ADB_SERVER_PORT) || 5037

const LEASE_SECONDS = 30
const RENEW_SECONDS = 10
// The first UiAutomator2 start on a fresh emulator is slow. The driver has this long for
// the install and for each of its two launches, and every layer above it waits longer
// than these together.
const DRIVER_SECONDS = 60
const GRID_SECONDS = 210
const UPSTREAM_SECONDS = 240
const CLIENT_SECONDS = 280

// An entry on the first page of the Settings app, and one on the page it opens.
const ENTRY = 'Network & internet'
const NEXT_ENTRY = 'Airplane mode'
const LEFTOVER = '/data/local/tmp/stf-ci-coordinator'
const W3C_ELEMENT = 'element-6066-11e4-a52e-4f735466cecf'

interface Reply {
  status: number
  body: any
}

interface Lease {
  id: string
  state: string
  expiresAt: string
  webdriverUrl: string
  capabilities: Record<string, unknown>
  sessionId?: string
}

interface Program {
  name: string
  child: childProcess.ChildProcess
  exited: Promise<unknown>
}

type Fetcher = (method: string, route: string, body?: unknown) => Promise<Reply>

const started: Program[] = []

function sleep(ms: number) {
  return new Promise<void>(function(resolve) {
    setTimeout(resolve, ms)
  })
}

async function until<T>(what: string, seconds: number, attempt: () => Promise<T | null>) {
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    const value = await attempt()
    if (value !== null) {
      return value
    }
    if (Date.now() > deadline) {
      throw new Error('timed out after ' + seconds + ' s waiting for ' + what)
    }
    await sleep(250)
  }
}

function expect(ok: boolean, what: string) {
  if (!ok) {
    throw new Error(what)
  }
  console.log('  ok   ' + what)
}

async function step(what: string, fn: () => Promise<void>) {
  const from = Date.now()
  console.log(what)
  try {
    await fn()
  }
  catch (err) {
    throw new Error(what + ': ' + (err as Error).message, {cause: err})
  }
  console.log('  ' + ((Date.now() - from) / 1000).toFixed(1) + ' s')
}

async function request(
  method: string, url: string, body?: unknown, headers: Record<string, string> = {}
): Promise<Reply> {
  const response = await fetch(url, {
    method
  , headers: {'Content-Type': 'application/json; charset=utf-8', ...headers}
  , ...(body ? {body: JSON.stringify(body)} : {})
  , signal: AbortSignal.timeout(CLIENT_SECONDS * 1000)
  })
  return {status: response.status, body: await response.json().catch(() => null)}
}

function brief(reply: Reply) {
  const value = reply.body?.value
  return reply.status + ' ' +
    String(value?.message || JSON.stringify(reply.body)).split('\n')[0]!.slice(0, 300)
}

async function adb(serial: string, ...args: string[]) {
  const {stdout} = await promisify(childProcess.execFile)('adb', ['-s', serial, ...args], {
    timeout: 30000
  })
  return stdout.replace(/\r/g, '').trim()
}

// Signs in through the mock auth unit and creates an access token, as a user does in
// the browser.
async function createAccessToken(baseUrl: string) {
  const cookies = new Map<string, string>()

  async function browse(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('Cookie', Array.from(cookies, ([name, value]) => name + '=' + value).join('; '))
    headers.set('X-XSRF-TOKEN', decodeURIComponent(cookies.get('XSRF-TOKEN') || ''))
    const response = await fetch(url, {
      ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(30000)
    })
    response.headers.getSetCookie().forEach(function(cookie) {
      const pair = cookie.split(';')[0]!
      cookies.set(pair.slice(0, pair.indexOf('=')).trim(), pair.slice(pair.indexOf('=') + 1))
    })
    return response
  }

  await browse(baseUrl + '/auth/mock/')
  const login = await browse(baseUrl + '/auth/api/v1/mock', {
    method: 'POST'
  , headers: {'Content-Type': 'application/json'}
  , body: JSON.stringify(USER)
  })
  if (!login.ok) {
    throw new Error('mock sign-in answered ' + login.status)
  }
  let next: string | null = ((await login.json()) as {redirect: string}).redirect
  for (let hops = 0; next && hops < 5; hops++) {
    next = (await browse(new URL(next, baseUrl).href)).headers.get('location')
  }
  const created = await browse(baseUrl + '/api/v1/user/accessTokens?title=coordinator', {
    method: 'POST'
  })
  if (created.status !== 201) {
    throw new Error('creating an access token answered ' + created.status)
  }
  return ((await created.json()) as {token: {id: string}}).token.id
}

function start(name: string, command: string, args: string[], cwd: string, env = {}) {
  const log = fs.openSync(path.join(LOG_DIR, name + '.log'), 'w')
  const child = childProcess.spawn(command, args, {
    cwd, env: {...process.env, ...env}, stdio: ['ignore', log, log]
  })
  fs.closeSync(log)
  const exited = new Promise(function(resolve) {
    child.once('error', function(err) {
      console.log('::error::cannot start ' + name + ': ' + err.message)
      resolve(null)
    })
    child.once('exit', resolve)
  })
  started.push({name, child, exited})
}

async function ready(name: string, seconds: number, attempt: () => Promise<boolean>) {
  const program = started.find(candidate => candidate.name === name)!
  await until(name, seconds, async function() {
    if (!program.child.pid || program.child.exitCode !== null || program.child.signalCode) {
      throw new Error(name + ' exited, see ' + name + '.log')
    }
    return await attempt().catch(() => false) || null
  })
  console.log('  ' + name + ' is ready')
}

// The coordinator goes first and gets the time to give the device back.
async function stopAll() {
  while (started.length) {
    const {name, child, exited} = started.pop()!
    // Does nothing if the program has already exited.
    child.kill('SIGTERM')
    const stopped = await Promise.race([
      exited.then(() => true), sleep(name === 'coordinator' ? 60000 : 10000).then(() => false)
    ])
    if (!stopped) {
      console.log('::warning::' + name + ' did not stop, killing it')
      child.kill('SIGKILL')
      await exited
    }
  }
}

async function startAppiumGrid(work: string) {
  const defaults = {
    'appium:uiautomator2ServerInstallTimeout': DRIVER_SECONDS * 1000
  , 'appium:uiautomator2ServerLaunchTimeout': DRIVER_SECONDS * 1000
  , 'appium:adbExecTimeout': 60000
  }
  start('appium', process.execPath, [
    path.join(TOOLS, 'node_modules/appium/index.js'), '--address', '127.0.0.1'
  , '--port', String(PORTS.appium), '--log-no-colors'
  , '--default-capabilities', JSON.stringify(defaults)
  ], work, {APPIUM_HOME: TOOLS})

  const jar = path.join(TOOLS, 'selenium-server.jar')
  const bus = [
    '--publish-events', 'tcp://127.0.0.1:' + PORTS.publish
  , '--subscribe-events', 'tcp://127.0.0.1:' + PORTS.subscribe
  ]
  start('grid-hub', 'java', [
    '-jar', jar, 'hub', '--host', '127.0.0.1', '--port', String(PORTS.hub), ...bus
  , '--session-request-timeout', String(GRID_SECONDS)
  ], work)

  // The relay from doc/coordinator.md.
  const stereotype = {
    platformName: 'Android', 'appium:automationName': 'UiAutomator2'
  , 'appium:remoteAdbHost': '127.0.0.1', 'appium:adbPort': ADB_PORT
  }
  const config = path.join(work, 'relay.toml')
  fs.writeFileSync(config, [
    '[node]'
  , 'detect-drivers = false'
  , `hub = "${GRID}"`
  , '[relay]'
  , `url = "${APPIUM}"`
  , 'status-endpoint = "/status"'
  , `configs = ["1", '${JSON.stringify(stereotype)}']`
  ].join('\n') + '\n')
  start('grid-node', 'java', [
    '-jar', jar, 'node', '--host', '127.0.0.1', '--port', String(PORTS.node), ...bus
  , '--config', config, '--session-timeout', String(GRID_SECONDS)
  ], work)

  await ready('appium', 60, async() => (await request('GET', APPIUM + '/status')).status === 200)
  await ready('grid-node', 60, async() => (await request('GET', GRID + '/status')).body.value.ready)
}

async function startCoordinator(work: string, baseUrl: string, stfToken: string
, provider: string, projectToken: string) {
  const secret = function(name: string, content: string) {
    const file = path.join(work, name)
    fs.writeFileSync(file, content, {mode: 0o600})
    return file
  }
  start('coordinator', process.execPath, [
    path.resolve(import.meta.dirname, '../../lib/cli/index.js'), 'coordinator'
  , '--port', String(PORTS.coordinator), '--public-url', COORDINATOR
  , '--stf-api-url', baseUrl + '/api/v1', '--appium-grid-url', GRID
  , '--stf-token-file', secret('stf-token', stfToken)
  , '--api-token-file', secret('operator-token', crypto.randomBytes(32).toString('hex'))
  , '--project-tokens-file', secret('projects.json', JSON.stringify({
      version: 1
    , projects: [{
        id: 'ci', maxParallel: 1
      , tokenSha256: crypto.createHash('sha256').update(projectToken).digest('hex')
      }]
    }))
  , '--adb-pools-file', secret('adb-pools.json', JSON.stringify([{
      provider, host: '127.0.0.1', port: ADB_PORT
    , systemPorts: [PORTS.system, PORTS.system + 1]
    }]))
  , '--state-file', path.join(work, 'state', 'coordinator.json')
  , '--lease-ttl-seconds', String(LEASE_SECONDS)
  , '--heartbeat-interval-seconds', String(RENEW_SECONDS)
  , '--upstream-timeout-seconds', String(UPSTREAM_SECONDS)
  ], process.cwd())
  await ready('coordinator', 60,
    async() => (await request('GET', COORDINATOR + '/readyz')).status === 200)
}

class Client {
  serial: string
  stf: Fetcher
  token: string

  constructor(serial: string, stf: Fetcher, token: string) {
    this.serial = serial
    this.stf = stf
    this.token = token
  }

  call(method: string, url: string, body?: unknown) {
    return request(method, url, body, {Authorization: 'Bearer ' + this.token})
  }

  async lease(id: string) {
    const reply = await this.call('GET', `${COORDINATOR}/api/v1/leases/${id}`)
    if (reply.status !== 200) {
      throw new Error('reading the lease answered ' + brief(reply))
    }
    return reply.body.lease as Lease
  }

  async acquire() {
    const submitted = await request('POST', COORDINATOR + '/api/v1/requests', {
      runId: 'ci', runner: 'appium', platform: 'Android', serial: this.serial
    , maxDurationSeconds: 900
    }, {Authorization: 'Bearer ' + this.token, 'Idempotency-Key': crypto.randomUUID()})
    expect(submitted.status === 202, 'the request is accepted: ' + submitted.status)
    const route = `${COORDINATOR}/api/v1/requests/${submitted.body.request.id}`
    const id = await until('a lease', 90, async() =>
      (await this.call('GET', route)).body.request.leaseId as string || null)
    const lease = await until('the lease to become active', 90, async() => {
      const current = await this.lease(id)
      return current.state === 'allocating' ? null : current
    })
    expect(lease.state === 'active', 'the lease is active: ' + lease.state)
    const {device} = (await this.stf('GET', '/devices/' + this.serial)).body
    expect(device.automationLeaseId === id && device.owner?.email === USER.email,
      'STF gave the device to the coordinator for this lease')
    return lease
  }

  renew(lease: Lease) {
    return this.call('POST', `${COORDINATOR}/api/v1/leases/${lease.id}/renew`, {})
  }

  // Renews on a timer until the returned function is called. A lease that a failed
  // renewal ends fails the next check.
  keepAlive(lease: Lease) {
    let last = Promise.resolve()
    const timer = setInterval(() => {
      last = this.renew(lease).then(function(reply) {
        if (reply.status !== 200) {
          console.log('::warning::a renewal answered ' + brief(reply))
        }
      }, function(err) {
        console.log('::warning::a renewal failed: ' + (err as Error).message)
      })
    }, RENEW_SECONDS * 1000)
    return function() {
      clearInterval(timer)
      return last
    }
  }

  createSession(lease: Lease, extra: Record<string, unknown> = {}) {
    return this.call('POST', lease.webdriverUrl + '/session', {
      capabilities: {alwaysMatch: {...lease.capabilities, ...extra}, firstMatch: [{}]}
    })
  }

  async openSession(lease: Lease) {
    const reply = await this.createSession(lease)
    const id = reply.body?.value?.sessionId
    expect(reply.status === 200 && typeof id === 'string',
      'the session opens: ' + (reply.status === 200 ? 200 : brief(reply)))
    return id as string
  }

  async command(lease: Lease, session: string, method: string, route: string, body?: unknown) {
    const reply = await this.call(method, `${lease.webdriverUrl}/session/${session}${route}`, body)
    if (reply.status !== 200) {
      throw new Error(`${method} ${route} answered ${brief(reply)}`)
    }
    return reply.body.value
  }

  // Keeps the last source with the logs.
  async source(lease: Lease, session: string) {
    const source: string = await this.command(lease, session, 'GET', '/source')
    fs.writeFileSync(path.join(LOG_DIR, 'source.xml'), source)
    return source
  }

  // Any app can hang on a slow runner, and its "isn't responding" dialog covers the one
  // under test. A dialog that has gone by itself is no problem, the caller looks again.
  async closeNotResponding(lease: Lease, session: string, source: string) {
    const title = /<[^>]*"android:id\/alertTitle"[^>]*>/.exec(source)?.[0] || ''
    console.log('::warning::closing a dialog over the app under test: ' +
      (/ text="([^"]*)"/.exec(title)?.[1] || 'no title'))
    try {
      const button = await this.command(lease, session, 'POST', '/element', {
        using: 'id', value: 'android:id/aerr_wait'
      })
      await this.command(lease, session, 'POST', `/element/${button[W3C_ELEMENT]}/click`, {})
    }
    catch (err) {
      console.log('  could not tap Wait: ' + (err as Error).message)
    }
  }
}

async function gridSessions(): Promise<string[]> {
  const {nodes} = (await request('GET', GRID + '/status')).body.value
  return nodes.flatMap((node: any) => node.slots)
    .flatMap((slot: any) => slot.session ? [slot.session.sessionId] : [])
}

async function leftovers(serial: string) {
  const packages = await adb(serial, 'shell', 'pm', 'list', 'packages')
  if (!packages.includes('package:com.android.settings')) {
    throw new Error('pm does not list the packages: ' + packages.slice(0, 200))
  }
  return {
    apps: (packages.match(/^package:io\.appium\..+$/gm) || []).length
  , file: (await adb(serial, 'shell', 'ls', path.dirname(LEFTOVER))).split(/\s+/)
      .includes(path.basename(LEFTOVER))
  }
}

async function leaveFile(serial: string) {
  await adb(serial, 'shell', 'touch', LEFTOVER)
  const before = await leftovers(serial)
  expect(before.apps > 0 && before.file,
    'there is something to clean up: ' + JSON.stringify(before))
}

async function expectFree(serial: string, stf: Fetcher, session: string) {
  const {device} = (await stf('GET', '/devices/' + serial)).body
  const state = {
    present: device.present, ready: device.ready, using: device.using
  , owner: device.owner?.email || null, automationLeaseId: device.automationLeaseId || null
  }
  expect(state.present && state.ready && !state.using && !state.owner && !state.automationLeaseId,
    'STF offers the device again: ' + JSON.stringify(state))
  const probe = await request('GET', `${APPIUM}/session/${session}/context`)
  expect(probe.status === 404, 'Appium ended the session: ' + probe.status)
  const slots = await gridSessions()
  expect(slots.length === 0, 'the Grid slot is free: ' + JSON.stringify(slots))
  const after = await leftovers(serial)
  expect(after.apps === 0 && !after.file, 'the device is cleaned up: ' + JSON.stringify(after))
}

function finalState(client: Client, lease: Lease) {
  return until('the lease to end', 150, async function() {
    const {state} = await client.lease(lease.id)
    return ['active', 'cleaning'].includes(state) ? null : state
  })
}

async function checkRelease(client: Client, serial: string, stf: Fetcher) {
  let lease!: Lease
  let session = ''
  await step('Create a lease', async function() {
    lease = await client.acquire()
  })
  const stopRenewing = client.keepAlive(lease)
  try {
    await step('Refuse capabilities', async function() {
      // The gateway answers in the WebDriver format, which has no field for its own code.
      const conflict = await client.createSession(lease, {'appium:udid': 'another-device'})
      expect(conflict.status === 409 &&
        /capability conflicts with the allocated connection/.test(brief(conflict)),
        'another device is a conflict: ' + brief(conflict))
      const invalid = await client.createSession(lease, {'appium:app': '/tmp/app.apk'})
      expect(invalid.status === 400 &&
        /capability is unsupported or has an invalid value/.test(brief(invalid)),
        'an app path is invalid: ' + brief(invalid))
      const current = await client.lease(lease.id)
      expect(current.state === 'active' && !current.sessionId && !(await gridSessions()).length,
        'the lease stays active without a session')
    })

    await step('Use a session', async function() {
      session = await client.openSession(lease)
      expect((await client.lease(lease.id)).sessionId === session, 'the lease has the session')
      // The app capabilities would not do: with noReset, which the lease sets, Appium
      // leaves an app alone whose process is already running, as Settings always is.
      await client.command(lease, session, 'POST', '/execute/sync', {
        script: 'mobile: startActivity'
      , args: [{intent: 'com.android.settings/.Settings', stop: true}]
      })
      const shows = async function(text: string) {
        const source = await client.source(lease, session)
        if (source.includes('"android:id/aerr_wait"')) {
          await client.closeNotResponding(lease, session, source)
          return false
        }
        return source.includes(`text="${text.replaceAll('&', '&amp;')}"`)
      }
      await until('the Settings app', 30, async() => await shows(ENTRY) || null)
      expect(!await shows(NEXT_ENTRY), 'the source shows the first page of the Settings app')
      const element = await client.command(lease, session, 'POST', '/element', {
        using: 'xpath', value: `//*[@text="${ENTRY}"]`
      })
      expect(typeof element[W3C_ELEMENT] === 'string', 'finds an element')
      await client.command(lease, session, 'POST', `/element/${element[W3C_ELEMENT]}/click`, {})
      await until('the tapped entry to open', 30, async() => await shows(NEXT_ENTRY) || null)
      expect(true, 'the source shows the page that the tap opens')
    })

    await step('Renew the lease', async function() {
      const before = Date.parse((await client.lease(lease.id)).expiresAt)
      await sleep(1000)
      const reply = await client.renew(lease)
      expect(reply.status === 200 && Date.parse(reply.body.lease.expiresAt) > before,
        'a renewal moves the expiry: ' + reply.status)
      await sleep(Math.max(0, Date.parse(lease.expiresAt) + 2000 - Date.now()))
      const current = await client.lease(lease.id)
      expect(current.state === 'active', 'the lease outlives its first expiry: ' + current.state)
    })

    await step('Replace a dead session', async function() {
      // Leaves Grid and the lease as newCommandTimeout does, without the 120 s wait.
      const ended = await request('DELETE', `${APPIUM}/session/${session}`)
      expect(ended.status === 200, 'Appium ends the session behind the lease: ' + ended.status)
      expect((await gridSessions()).includes(session) &&
        (await client.lease(lease.id)).sessionId === session, 'Grid and the lease still have it')
      const next = await client.openSession(lease)
      expect(next !== session, 'it is a new session')
      const slots = await gridSessions()
      expect((await client.lease(lease.id)).sessionId === next &&
        slots.length === 1 && slots[0] === next, 'Grid and the lease have only the new one')
      const second = await client.createSession(lease)
      expect(second.status === 409 && /already has an Appium session/.test(brief(second)),
        'a live session is not replaced: ' + brief(second))
      session = next
      expect((await client.source(lease, session))
        .includes('<hierarchy'), 'the new session works')
    })

    await step('Close the session and open another', async function() {
      await client.command(lease, session, 'DELETE', '')
      const current = await client.lease(lease.id)
      expect(current.state === 'active' && !current.sessionId && !(await gridSessions()).length,
        'the lease stays active without a session')
      session = await client.openSession(lease)
      await leaveFile(serial)
    })
  }
  finally {
    await stopRenewing()
  }

  await step('Release the lease', async function() {
    const reply = await client.call('DELETE', `${COORDINATOR}/api/v1/leases/${lease.id}`)
    expect(reply.status === 202, 'the release is accepted: ' + reply.status)
    const state = await finalState(client, lease)
    expect(state === 'released', 'the lease is released: ' + state)
    await expectFree(serial, stf, session)
  })
}

async function checkExpiry(client: Client, serial: string, stf: Fetcher) {
  await step('Let a lease expire', async function() {
    const lease = await client.acquire()
    const stopRenewing = client.keepAlive(lease)
    let session: string
    try {
      session = await client.openSession(lease)
      await leaveFile(serial)
    }
    finally {
      await stopRenewing()
    }
    const expiresAt = Date.parse((await client.lease(lease.id)).expiresAt)
    await sleep(expiresAt - Date.now() - 3000)
    const {state} = await client.lease(lease.id)
    expect(state === 'active', 'the lease is active until it expires: ' + state)
    await sleep(expiresAt - Date.now() + 50)
    const late = await client.call('GET', `${lease.webdriverUrl}/session/${session}/source`)
    expect(late.status === 409 && /no longer active/.test(brief(late)),
      'a command after the expiry is refused: ' + brief(late))
    const final = await finalState(client, lease)
    expect(final === 'expired', 'the lease is expired: ' + final)
    await expectFree(serial, stf, session)
  })
}

async function main() {
  const [serial, baseUrl] = process.argv.slice(2)
  if (!serial || !baseUrl) {
    console.error('usage: coordinator-checks.mts <serial> <stf url>')
    process.exit(2)
  }
  const from = Date.now()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-coordinator-'))
  fs.mkdirSync(LOG_DIR, {recursive: true})
  let failed = false
  async function finish() {
    await stopAll()
    fs.rmSync(work, {recursive: true, force: true})
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => finish().then(() => process.exit(1)))
  }
  try {
    let stf!: Fetcher
    const projectToken = crypto.randomBytes(32).toString('hex')
    await step('Start Appium, Grid and the coordinator', async function() {
      const stfToken = await createAccessToken(baseUrl)
      stf = (method, route, body) => request(method, baseUrl + '/api/v1' + route, body,
        {Authorization: 'Bearer ' + stfToken})
      const {device} = (await stf('GET', '/devices/' + serial)).body
      await startAppiumGrid(work)
      await startCoordinator(work, baseUrl, stfToken, device.provider.name, projectToken)
    })
    const client = new Client(serial, stf, projectToken)
    await checkRelease(client, serial, stf)
    await checkExpiry(client, serial, stf)
  }
  catch (err) {
    failed = true
    console.log('::error::' + (err as Error).message.replace(/\s+/g, ' '))
  }
  await finish()
  console.log((failed ? 'failed' : 'passed') + ' in ' +
    Math.round((Date.now() - from) / 1000) + ' s')
  process.exit(failed ? 1 : 0)
}

main()
