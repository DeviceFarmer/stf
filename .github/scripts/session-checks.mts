//
// Take the device through the STF API, use it over Remote ADB the way a remote
// user does, release it, and check that nothing of the session is left. Then check
// what other users see of the device and may do with it.
//
// usage: node session-checks.mts <serial> <stf url> <output.json>
//
// Runs after the Playwright suite. STF_WAIT is how many seconds STF may take to start
// its worker for the device.
//
// Writes {checks: {remote_adb, session_cleanup, battery_metrics, screen_access,
// admin_release}} for merge-checks.mts. All parts of a check run even if an earlier
// one failed, so the log shows every problem. The access tokens and cookies stay in
// memory: they are never printed or put in an argument.
//

import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import WebSocket from 'ws'

import {PS_COMMAND, PS_FALLBACK_COMMAND, isToolboxPs, parsePs} from
  '../../lib/units/device/plugins/util/leftovers.js'
import {run, shell, sleep} from './adb-shell.mts'

const PACKAGE = 'com.devicefarmer.stf.citest'
// Large enough to need many flow controlled packets in both directions.
const FILE_SIZE = 8 * 1024 * 1024
const FILE_NAME = 'stf-ci-leftover.bin'
const FILE_PATH = '/data/local/tmp/' + FILE_NAME
const STF_WAIT = Number(process.env.STF_WAIT) || 420
// What STF keeps running on a device while nobody uses it.
const STF_PROCESSES = ['stf.agent', 'minitouch', 'minirev']
const USER = {
  name: process.env.STF_USERNAME || 'ci_user'
, email: process.env.STF_EMAIL || 'ci_user@ci.local'
}
const OTHER_USER = {name: 'ci_other_user', email: 'ci_other_user@ci.local'}
// The administrator that `stf migrate` creates.
const ADMIN = {
  name: process.env.STF_ADMIN_NAME || 'administrator'
, email: process.env.STF_ADMIN_EMAIL || 'administrator@fakedomain.com'
}
// android.os.BatteryManager.BATTERY_HEALTH_*, in the words of the metrics.
const BATTERY_HEALTHS = [
  '', 'unknown', 'good', 'overheat', 'dead', 'over_voltage', 'unspecified_failure', 'cold'
]

interface Expected {
  // adbd speaks the shell_v2 protocol, which is what carries exit codes. Older
  // ones announce no features at all, and the client always reports 0.
  shellV2: boolean
  // `adb root` restarts adbd as root, which ends the session, and STF switches it back
  // before the next one. Older emulator images run adbd as root from boot, which
  // nobody asked for and STF leaves alone.
  rootOnRequest: boolean
}

function expectedOn(sdk: number): Expected {
  return {shellV2: sdk >= 24, rootOnRequest: sdk >= 24}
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
    await sleep(500)
  }
}

class Check {
  key: string
  problems: string[] = []
  reached = false

  constructor(key: string) {
    this.key = key
  }

  expect(ok: boolean, what: string) {
    this.reached = true
    console.log('  ' + (ok ? 'ok   ' : 'FAIL ') + what)
    if (!ok) {
      this.problems.push(what)
    }
  }

  async step(what: string, fn: () => Promise<void>) {
    try {
      await fn()
    }
    catch (err) {
      this.expect(false, what + ': ' + (err as Error).message)
    }
  }

  value() {
    return this.problems.length ? 'fail' : 'pass'
  }
}

// Signs in through the mock auth unit and creates an access token, as a user does
// in the browser.
async function signIn(baseUrl: string, user: {name: string, email: string}) {
  const cookies = new Map<string, string>()
  const cookieHeader = () => Array.from(cookies, ([name, value]) => name + '=' + value).join('; ')

  async function browse(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('Cookie', cookieHeader())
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
  , body: JSON.stringify(user)
  })
  if (!login.ok) {
    throw new Error('mock sign-in answered ' + login.status)
  }
  // The redirect carries a one-time token in its URL, so it is not logged either.
  let next: string | null = ((await login.json()) as {redirect: string}).redirect
  for (let hops = 0; next && hops < 5; hops++) {
    const page: Response = await browse(new URL(next, baseUrl).href)
    next = page.headers.get('location')
  }
  const created = await browse(baseUrl + '/api/v1/user/accessTokens?title=session-checks', {
    method: 'POST'
  })
  if (created.status !== 201) {
    throw new Error('creating an access token answered ' + created.status)
  }
  const token = ((await created.json()) as {token: {id: string}}).token.id

  function request(method: string, route: string, body?: unknown) {
    return fetch(baseUrl + '/api/v1' + route, {
      method
    , headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'}
    , ...(body ? {body: JSON.stringify(body)} : {})
      // A release may take up to 65 s, it waits for the cleanup.
    , signal: AbortSignal.timeout(70000)
    })
  }

  async function api(method: string, route: string, body?: unknown) {
    const response = await request(method, route, body)
    const json = await response.json().catch(() => ({})) as Record<string, unknown>
    return {status: response.status, json}
  }

  return {api, request, cookies: cookieHeader}
}

type Session = Awaited<ReturnType<typeof signIn>>
type Api = Session['api']

async function adbPublicKey() {
  // adb keeps its key here even if ANDROID_USER_HOME points elsewhere.
  const key = await run('adb', ['pubkey', path.join(os.homedir(), '.android', 'adbkey')])
  if (key.code !== 0) {
    throw new Error('adb pubkey failed: ' + key.stderr)
  }
  return key.stdout.trim()
}

async function connectRemoteAdb(api: Api, serial: string) {
  // Without the key STF would ask the user in the browser to add it.
  const added = await api('POST', '/user/adbPublicKeys', {publickey: await adbPublicKey()})
  if (added.status !== 200) {
    throw new Error('adding the adb key answered ' + added.status)
  }
  const route = '/user/devices/' + encodeURIComponent(serial) + '/remoteConnect'
  const connect = await api('POST', route)
  if (connect.status !== 200) {
    throw new Error('remoteConnect answered ' + connect.status + ': ' + connect.json.description)
  }
  const remote = String(connect.json.remoteConnectUrl)
  console.log('  remote adb at ' + remote)
  await until('adb connect ' + remote, 30, async function() {
    await run('adb', ['connect', remote])
    const state = await run('adb', ['-s', remote, 'get-state'])
    return state.stdout.trim() === 'device' ? true : null
  })
  return remote
}

function sha256(file: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

async function checkRemoteAdb(check: Check, remote: string, expected: Expected, work: string) {
  await check.step('adb features', async function() {
    const result = await run('adb', ['-s', remote, 'features'])
    const features = result.stdout.split(/\s+/).filter(Boolean)
    if (expected.shellV2) {
      check.expect(result.code === 0 && features.includes('shell_v2'),
        'adb features lists shell_v2: ' + (features.join(' ') || 'nothing ' + result.stderr))
    }
    else {
      check.expect(result.code === 0 && !features.length,
        'adb features is empty: ' + (features.join(' ') || 'nothing ' + result.stderr))
    }
  })

  await check.step('exit code', async function() {
    const want = expected.shellV2 ? 7 : 0
    let code: number | null = null
    for (let attempt = 0; attempt < 5; attempt++) {
      code = (await run('adb', ['-s', remote, 'shell', 'exit 7'])).code
      // 255 is what adb reports when adbd sent no exit code, see shell().
      if (code !== 255) {
        break
      }
      console.log('  adbd ended the shell without an exit code, trying again')
    }
    check.expect(code === want, 'adb shell "exit 7" exits ' + want + ': ' + code)
  })

  await check.step('push and pull', async function() {
    const sent = path.join(work, FILE_NAME)
    const back = sent + '.back'
    fs.writeFileSync(sent, crypto.randomBytes(FILE_SIZE))
    const push = await run('adb', ['-s', remote, 'push', sent, FILE_PATH], 60000)
    check.expect(push.code === 0, 'adb push: ' + (push.code === 0 ? 'done' : push.stderr))
    const pull = await run('adb', ['-s', remote, 'pull', FILE_PATH, back], 60000)
    check.expect(pull.code === 0 && sha256(sent) === sha256(back),
      'adb pull returns the same ' + FILE_SIZE + ' bytes' +
      (pull.code === 0 ? '' : ': ' + pull.stderr))
  })

  await check.step('install', async function() {
    const apk = path.join(work, 'app.apk')
    const build = await run('bash', [
      path.join(import.meta.dirname, 'build-test-apk.sh'), PACKAGE, apk
    ], 60000)
    if (build.code !== 0) {
      throw new Error('cannot build the test APK: ' + build.stderr)
    }
    const install = await run('adb', ['-s', remote, 'install', apk], 90000)
    const installed = install.code === 0 && /^Success$/m.test(install.stdout)
    check.expect(installed,
      'adb install: ' + (installed ? 'done' : install.stdout + install.stderr))
  })
}

// Takes the device. The first answers can be a refusal, for as long as the worker needs
// to start and to clean up. After a timeout (504) the device can still become ours, and
// then STF refuses every further claim.
function claim(api: Api, serial: string, owned: () => Promise<boolean>) {
  return until('STF to hand the device over', STF_WAIT, async function() {
    const answer = await api('POST', '/user/devices', {serial})
    return answer.status === 200 || await owned() ? true : null
  })
}

// `adb root` over Remote ADB restarts adbd, so the session ends without a release.
// Leaves the device to the next session, and SELinux as on a real device.
async function checkRootedSession(
  check: Check
, api: Api
, serial: string
, owned: () => Promise<boolean>
) {
  await claim(api, serial, owned)
  const remote = await connectRemoteAdb(api, serial)
  try {
    const left = await shell(remote, `echo left > ${FILE_PATH}; cat ${FILE_PATH}`)
    check.expect(left === 'left', 'the session left a file in /data/local/tmp: ' + left)
    await run('adb', ['-s', remote, 'root'])
    const uid = () => run('adb', ['-s', serial, 'shell', 'id'], 10000)
    await until('adbd to run as root', 60, async function() {
      return /^uid=0\b/.test((await uid()).stdout) ? true : null
    })
    check.expect(true, 'the session switched adbd to root')
    // android-leg.sh made it permissive for minitouch, and only root can undo that. STF
    // waits longer than this before it switches adbd back.
    const selinux = await shell(serial, 'setenforce 1 2>&1; getenforce')
    check.expect(selinux === 'Enforcing', 'SELinux is enforcing again: ' + selinux)
    await until('the session to end', 60, async() => await owned() ? null : true)
  }
  finally {
    await run('adb', ['disconnect', remote])
  }

  const cutAt = Date.now()
  await claim(api, serial, owned)
  const id = await shell(serial, 'id')
  check.expect(/^uid=2000\b/.test(id), 'the next session, after ' +
    Math.round((Date.now() - cutAt) / 1000) + ' s, has no root: ' + id.split(' ')[0])
  const file = await shell(serial, `ls ${FILE_PATH} 2>&1`)
  check.expect(file.includes('No such file or directory'),
    'the file in /data/local/tmp of the cut off session is gone: ' + file)
}

type Presence = 'present' | 'gone' | `unclear: ${string}`

interface Leftovers {
  app: Presence
  file: Presence
  process: Presence
}

// 'gone' takes an answer that says so. A probe that failed, or that adbd cut off,
// says neither and must not count as a cleanup that worked.
async function probe(
  serial: string
, command: string
, present: (output: string) => boolean
, gone: (output: string) => boolean
): Promise<Presence> {
  let output = ''
  for (let attempt = 0; attempt < 5; attempt++) {
    output = await shell(serial, command)
    if (present(output)) {
      return 'present'
    }
    if (gone(output)) {
      return 'gone'
    }
    await sleep(500)
  }
  return `unclear: ${output}`
}

// Looks from the emulator's own adb connection, not through STF.
async function findLeftovers(serial: string, pid: string): Promise<Leftovers> {
  const missing = (output: string) => output.includes('No such file or directory')
  return {
    // pm prints nothing for an unknown package, and nothing useful when it fails, so
    // it also has to find one that is always there.
    app: await probe(serial, `pm path ${PACKAGE}; echo then; pm path android`
    , output => /package:[^]*\bthen\b/.test(output)
    , output => /^then\s+package:/.test(output))
  , file: await probe(serial, `ls ${FILE_PATH} 2>&1`, output => output === FILE_PATH, missing)
    // The pid may belong to something else by now.
  , process: !pid ? 'gone' : await probe(serial, `cat /proc/${pid}/cmdline 2>&1`
    , output => output.includes('sleep')
    , output => missing(output) || (output !== '' && !/^\S+: /.test(output)))
  }
}

async function listProcesses(serial: string) {
  const output = await shell(serial, PS_COMMAND)
  return parsePs(isToolboxPs(output) ? await shell(serial, PS_FALLBACK_COMMAND) : output)
}

async function stfProcesses(serial: string) {
  const procs = await listProcesses(serial)
  return new Map(STF_PROCESSES.map(function(name) {
    return [name, procs.filter(proc => proc.name.split('/').pop() === name)
      .map(proc => proc.pid).join(' ')] as const
  }))
}

// Returns the pid of a background job that outlived its shell, as init's child.
async function startOrphan(remote: string, serial: string, root: boolean) {
  // The shells below API 24 run on a terminal and take their jobs with them, unless
  // those ignore the hangup. By path, because the shell of older levels has a sleep
  // of its own, whose process keeps the adb connection open.
  const job = 'trap "" HUP; /system/bin/sleep 600 </dev/null >/dev/null 2>&1 & echo pid=$!'
  // Cleanup spares root processes it cannot tell from services, so on an adbd that
  // is root anyway the job has to belong to the shell user, as on a real device.
  const output = await shell(remote, root ? `su shell sh -c '${job}'` : job)
  const pid = (/pid=(\d+)/.exec(output) || [])[1]
  if (!pid) {
    throw new Error('no background process: ' + output)
  }
  await until('process ' + pid + ' to become an orphan of the shell user', 10, async function() {
    const proc = (await listProcesses(serial)).find(candidate => candidate.pid === Number(pid))
    return proc && proc.ppid === 1 && proc.user === 'shell' ? true : null
  })
  return pid
}

// The metrics against what the device itself says, after a change of the level.
async function checkBattery(check: Check, admin: Session, serial: string) {
  const level = 37
  async function series(name: string, labels = '') {
    const response = await admin.request('GET', '/metrics')
    if (response.status !== 200) {
      throw new Error('the metrics answered ' + response.status)
    }
    const start = `stf_device_battery_${name}{serial="${serial}",${labels}app="stf"} `
    const line = (await response.text()).split('\n').find(sample => sample.startsWith(start))
    return line ? Number(line.slice(start.length)) : null
  }

  try {
    await shell(serial, 'dumpsys battery set level ' + level)
    const dump = await shell(serial, 'dumpsys battery')
    const says = (name: string) =>
      Number((new RegExp('^\\s*' + name + ': (-?\\d+)$', 'm').exec(dump) || [])[1])
    check.expect(says('level') === level, 'the device is at ' + level + ': ' + says('level'))

    const want = level / says('scale')
    let ratio: number | null = null
    await until('the level', 20, async function() {
      ratio = await series('level_ratio')
      return ratio === want ? true : null
    }).catch(() => {})
    check.expect(ratio === want, 'the metrics have the level ' + want + ': ' + ratio)

    // STF exports neither of them for a device that reports no voltage.
    const millivolts = says('voltage')
    const volts = await series('voltage_volts')
    const celsius = await series('temperature_celsius')
    const wantVolts = millivolts > 0 ? millivolts / 1000 : null
    const wantCelsius = millivolts > 0 ? says('temperature') / 10 : null
    check.expect(volts === wantVolts, 'the metrics have the voltage ' + wantVolts + ': ' + volts)
    check.expect(celsius === wantCelsius,
      'the metrics have the temperature ' + wantCelsius + ': ' + celsius)
    const health = BATTERY_HEALTHS[says('health')]
    check.expect(await series('health', `health="${health}",`) === 1,
      'the metrics have the health ' + health)
  }
  finally {
    await shell(serial, 'dumpsys battery reset')
  }
}

// Opens the screen as a browser does, with the cookies of a session. Resolves to the
// socket, or to the status of the refusal.
function openScreen(url: string, origin: string, session: Session | null) {
  return new Promise<WebSocket | number>(function(resolve, reject) {
    const ws = new WebSocket(url, {
      origin
    , handshakeTimeout: 15000
    , headers: session ? {Cookie: session.cookies()} : {}
    })
    ws.on('open', () => resolve(ws))
    ws.on('unexpected-response', function(request, response) {
      request.destroy()
      resolve(response.statusCode!)
    })
    ws.on('error', reject)
  })
}

async function checkOtherUsers(serial: string, baseUrl: string, checks: {
  battery: Check, screen: Check, release: Check
}) {
  const devicePath = '/user/devices/' + encodeURIComponent(serial)
  const [owner, other, admin] = await Promise.all([USER, OTHER_USER, ADMIN]
    .map(user => signIn(baseUrl, user))) as [Session, Session, Session]
  const owned = async() => (await owner.api('GET', devicePath)).status === 200
  const lookUp = async(session: Session) => {
    const found = await session.api('GET', '/devices/' + encodeURIComponent(serial))
    return found.json.device as {owner: unknown, display: {url: string}} | undefined
  }

  await checks.battery.step('battery', () => checkBattery(checks.battery, admin, serial))

  // A session that failed half way still holds the device, and as an automated one,
  // which everybody who sees the device may also watch. So this one is manual.
  if (await owned()) {
    await owner.api('DELETE', devicePath)
    await until('the session before to end', 60, async() => await owned() ? null : true)
  }
  await until('STF to hand the device over again', 60, async function() {
    const claim = await owner.api('POST', '/user/devices', {serial, usage: 'manual'})
    return claim.status === 200 || await owned() ? true : null
  })

  let screen: WebSocket | null = null
  let closed: number | null = null
  try {
    await checks.screen.step('screen', async function() {
      const origin = new URL(baseUrl).origin
      // Seen by the other user, so that is not what the refusal is about.
      const url = (await lookUp(other))?.display.url
      checks.screen.expect(!!url, 'another user sees the device in STF')
      const opened = await openScreen(url!, origin, owner)
      checks.screen.expect(typeof opened !== 'number', 'the owner opens the screen' +
        (typeof opened === 'number' ? ': ' + opened : ''))
      if (typeof opened !== 'number') {
        screen = opened
        screen.on('close', code => {
          closed = code
        })
      }
      for (const [who, session] of [['another user', other], ['nobody', null]] as const) {
        const answer = await openScreen(url!, origin, session)
        checks.screen.expect(answer === 403, 'the screen is refused to ' + who + ': ' +
          (typeof answer === 'number' ? answer : 'it opened'))
        if (typeof answer !== 'number') {
          answer.terminate()
        }
      }
    })

    await checks.release.step('release', async function() {
      const refused = await other.api('DELETE', devicePath)
      checks.release.expect(refused.status === 403,
        'another user cannot release the device: ' + refused.status)
      checks.release.expect(await owned(), 'the owner still has it')
      const watching = !!screen && closed === null

      const release = await admin.api('DELETE', devicePath)
      checks.release.expect(release.status === 200,
        'an administrator can release it: ' + release.status)
      await until('the owner to lose the device', 10, async() => await owned() ? null : true)
      const device = await lookUp(admin)
      checks.release.expect(!!device && !device.owner, 'nobody has the device')
      if (watching) {
        // STF also checks open screens every 30 s, which is not what this is about.
        await until('the screen of the owner to close', 10,
          async() => closed === null ? null : true)
        checks.release.expect(closed === 1008, 'STF closed the screen of the owner: ' + closed)
      }
      else {
        console.log('  the owner had no open screen to lose, see screen_access')
      }
    })
  }
  finally {
    (screen as WebSocket | null)?.terminate()
    if (await owned()) {
      await owner.api('DELETE', devicePath)
    }
  }
}

async function main() {
  const [serial, baseUrl, output] = process.argv.slice(2)
  if (!serial || !baseUrl || !output) {
    console.error('usage: session-checks.mts <serial> <stf url> <output.json>')
    process.exit(2)
  }
  const started = Date.now()
  const remoteAdb = new Check('remote_adb')
  const cleanup = new Check('session_cleanup')
  const others = {
    battery: new Check('battery_metrics')
  , screen: new Check('screen_access')
  , release: new Check('admin_release')
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-session-'))
  const devicePath = '/user/devices/' + encodeURIComponent(serial)
  let remote: string | null = null

  try {
    const sdk = await until(serial + ' to answer', 60, async function() {
      const prop = await run('adb', ['-s', serial, 'shell', 'getprop ro.build.version.sdk'], 10000)
      return Number(prop.stdout) || null
    })
    const expected = expectedOn(sdk)
    console.log('API ' + sdk + ' expects ' + JSON.stringify(expected))
    const {api} = await signIn(baseUrl, USER)

    // A suite that failed half way still holds the device.
    const held = await api('DELETE', devicePath)
    if (held.status === 200) {
      console.log('  released the device the Playwright suite still held')
    }
    const owned = async() => (await api('GET', devicePath)).status === 200
    await until('the first session to end', 60, async() => await owned() ? null : true)

    let root = false
    await cleanup.step('adb root', async function() {
      if (expected.rootOnRequest) {
        await checkRootedSession(cleanup, api, serial, owned)
      }
      const requested = await shell(serial, 'getprop service.adb.root')
      cleanup.expect(requested !== '1', 'service.adb.root is not set: "' + requested + '"')
      root = /^uid=0\b/.test(await shell(serial, 'id'))
    })

    await claim(api, serial, owned)

    await remoteAdb.step('Remote ADB', async function() {
      remote = await connectRemoteAdb(api, serial)
      await checkRemoteAdb(remoteAdb, remote, expected, work)
    })

    await cleanup.step('cleanup', async function() {
      if (!remote) {
        throw new Error('no Remote ADB session to leave anything behind')
      }
      let pid = ''
      await cleanup.step('background process', async function() {
        pid = await startOrphan(remote!, serial, root)
      })
      const before = await findLeftovers(serial, pid)
      const kept = await stfProcesses(serial)
      cleanup.expect(Object.values(before).every(state => state === 'present'),
        'before the release there is something to clean up: ' + JSON.stringify(before))
      console.log('  STF runs ' + JSON.stringify(Object.fromEntries(kept)))
      cleanup.expect(Array.from(kept.values()).every(Boolean), 'STF runs all its processes')

      const releasedAt = Date.now()
      const release = await api('DELETE', devicePath)
      cleanup.expect(release.status === 200,
        'the release answers 200 after ' + (Date.now() - releasedAt) + ' ms: ' + release.status)

      // STF releases only after the cleanup, so there is nothing to wait for.
      const after = await findLeftovers(serial, pid)
      cleanup.expect(after.app === 'gone', 'the installed app is gone: ' + after.app)
      cleanup.expect(after.file === 'gone', 'the file in /data/local/tmp is gone: ' + after.file)
      cleanup.expect(after.process === 'gone', 'the background process is gone: ' + after.process)
      const survivors = await stfProcesses(serial)
      cleanup.expect(JSON.stringify([...survivors]) === JSON.stringify([...kept]),
        'STF still runs the same processes: ' + JSON.stringify(Object.fromEntries(survivors)))
    })
  }
  catch (err) {
    remoteAdb.expect(false, (err as Error).message)
    cleanup.expect(false, (err as Error).message)
  }
  finally {
    if (remote) {
      await run('adb', ['disconnect', remote])
    }
    fs.rmSync(work, {recursive: true, force: true})
  }

  const othersStarted = Date.now()
  try {
    await checkOtherUsers(serial, baseUrl, others)
  }
  catch (err) {
    const message = (err as Error).message
    console.log('  stopped: ' + message)
    Object.values(others).filter(check => !check.reached)
      .forEach(check => check.expect(false, message))
  }
  console.log('  the checks with other users took ' + (Date.now() - othersStarted) + ' ms')

  const checks: Record<string, string> = {}
  ;[remoteAdb, cleanup, ...Object.values(others)].forEach(function(check) {
    checks[check.key] = check.value()
    check.problems.forEach(function(problem) {
      console.log('::error::' + check.key + ': ' + problem.replace(/\s+/g, ' '))
    })
  })
  fs.writeFileSync(output, JSON.stringify({checks}, null, 2))
  console.log(JSON.stringify(checks) + ' in ' + Math.round((Date.now() - started) / 1000) + ' s')
}

main()
