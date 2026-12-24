//
// Check what other users see of the device and may do with it. Then take it through
// the STF API, use it over Remote ADB the way a remote user does, release it, and
// check that nothing of the session is left.
//
// usage: node session-checks.mts <serial> <stf url> <output.json>
//
// Runs after the Playwright suite. STF_WAIT is how many seconds STF may take to start
// its worker for the device.
//
// Writes {checks: {remote_adb, session_cleanup, battery_metrics, screen_access,
// input_access, admin_release}} for merge-checks.mts. All parts of a check run even if an earlier
// one failed, so the log shows every problem. The access tokens and cookies stay in
// memory: they are never printed or put in an argument.
//

import {spawn} from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {io} from 'socket.io-client'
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
function claim(api: Api, serial: string, owned: () => Promise<boolean>, usage?: 'manual') {
  return until('STF to hand the device over', STF_WAIT, async function() {
    const answer = await api('POST', '/user/devices', {serial, ...(usage ? {usage} : {})})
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

// Sends commands to the device as the web UI does.
async function connectSocket(baseUrl: string, session: Session, channel: string) {
  const headers = {Cookie: session.cookies()}
  const state = await (await fetch(baseUrl + '/app/api/v1/state.js', {
    headers, signal: AbortSignal.timeout(30000)
  })).text()
  const url = (/"websocketUrl":("[^"]*")/.exec(state) || [])[1]
  if (!url) {
    throw new Error('the web UI got no WebSocket URL')
  }
  const socket = io(JSON.parse(url), {
    transports: ['websocket'], extraHeaders: headers, forceNew: true, reconnection: false
  })
  await new Promise<void>(function(resolve, reject) {
    socket.on('connect', resolve)
    socket.on('connect_error', reject)
  })
  let seq = 0

  return {
    // Resolves to how STF answered, for the log.
    shell(command: string) {
      return new Promise<string>(function(resolve) {
        const transaction = 'tx.' + crypto.randomUUID()
        const timer = setTimeout(() => resolve('no answer'), 10000)
        const answered = (id: string, answer: string) => {
          if (id === transaction) {
            clearTimeout(timer)
            resolve(answer)
          }
        }
        socket.on('tx.done', id => answered(id, 'done'))
        socket.on('tx.cancel', (id, reason) => answered(id, 'refused: ' + reason?.data))
        socket.emit('shell.command', channel, transaction, {command, timeout: 5000})
      })
    }
  , async tap(x: number) {
      const send = (event: string, data = {}) =>
        socket.emit('input.' + event, channel, {seq: ++seq, ...data})
      send('gestureStart')
      send('touchDown', {contact: 0, x, y: 0.5, pressure: 0.5})
      send('touchCommit')
      await sleep(100)
      send('touchUp', {contact: 0})
      send('touchCommit')
      send('gestureStop')
    }
  , close: () => socket.close()
  }
}

// Reads what arrives at the touch screen, from the emulator's own adb connection. The
// terminal is there because getevent otherwise holds its output back.
async function watchTouch(serial: string) {
  const child = spawn('adb', ['-s', serial, 'shell', '-t', '-t', 'getevent', '-l'], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  child.on('error', err => {
    output += err.message
  })
  ;[child.stdout, child.stderr].forEach(stream => stream.on('data', chunk => {
    output += chunk
  }))
  const watch = {
    touched: () => /\b(ABS_\w+|BTN_TOUCH)\b/.test(output)
  , positions: () => Array.from(output.matchAll(/\bABS_(?:MT_POSITION_)?X\s+([0-9a-f]{8})\b/g)
    , match => parseInt(match[1]!, 16))
  , stop: () => child.kill('SIGKILL')
  }
  try {
    // It lists the input devices first.
    await until('getevent to start', 15, async() => /add device/.test(output) ? true : null)
    // The list takes a moment, and an event before its end would be lost.
    await sleep(1000)
  }
  catch (err) {
    watch.stop()
    throw new Error((err as Error).message + ': ' + output)
  }
  return watch
}

// What counts is what happens on the device, not how STF answers. The other user goes
// first, then the owner does the same, which proves that it would have been seen.
async function checkInput(
  check: Check
, serial: string
, baseUrl: string
, channel: string
, owner: Session
, other: Session
) {
  const file = (who: string) => '/data/local/tmp/stf-ci-shell-' + who
  const sockets: Awaited<ReturnType<typeof connectSocket>>[] = []
  let touch: Awaited<ReturnType<typeof watchTouch>> | null = null
  try {
    await shell(serial, `rm -f ${file('owner')} ${file('other')}`)
    for (const session of [owner, other]) {
      sockets.push(await connectSocket(baseUrl, session, channel))
    }
    const [ownerSocket, otherSocket] = sockets as [typeof sockets[0], typeof sockets[0]]
    touch = await watchTouch(serial)

    // One after the other: a refusal also drops what is still waiting behind it.
    const answer = await otherSocket.shell('echo other > ' + file('other'))
    await otherSocket.tap(0.8)
    await sleep(1000)
    check.expect(!touch.touched(), 'a tap of another user does not arrive')

    console.log('  STF answered the shell command of the owner: ' +
      await ownerSocket.shell('echo owner > ' + file('owner')))
    // Two, because the kernel leaves out a position that is the same as the last one.
    await ownerSocket.tap(0.2)
    await sleep(300)
    await ownerSocket.tap(0.4)
    await until('the taps of the owner', 10,
      async() => touch!.positions().length >= 2 ? true : null).catch(() => {})
    await sleep(500)
    const [first, second, ...more] = touch.positions()
    check.expect(!!first && !!second && !more.length && Math.abs(second / first - 2) < 0.1,
      'the two taps of the owner arrive, and nothing else: x = ' +
      (touch.positions().join(', ') || 'none'))

    const files = (await shell(serial, 'ls /data/local/tmp')).split(/\s+/)
    check.expect(files.includes(path.basename(file('owner'))),
      'the shell command of the owner runs')
    check.expect(!files.includes(path.basename(file('other'))),
      'the shell command of another user does not run: ' + answer)
  }
  finally {
    touch?.stop()
    sockets.forEach(socket => socket.close())
    await shell(serial, `rm -f ${file('owner')} ${file('other')}`)
  }
}

async function checkOtherUsers(serial: string, baseUrl: string, checks: {
  battery: Check, screen: Check, input: Check, release: Check
}) {
  const devicePath = '/user/devices/' + encodeURIComponent(serial)
  const [owner, other, admin] = await Promise.all([USER, OTHER_USER, ADMIN]
    .map(user => signIn(baseUrl, user))) as [Session, Session, Session]
  const owned = async() => (await owner.api('GET', devicePath)).status === 200
  const lookUp = async(session: Session) => {
    const found = await session.api('GET', '/devices/' + encodeURIComponent(serial))
    return found.json.device as
      {owner: unknown, channel: string, display: {url: string}} | undefined
  }

  await checks.battery.step('battery', () => checkBattery(checks.battery, admin, serial))

  // A session of the suite that failed half way still holds the device, for either user.
  await admin.api('DELETE', devicePath)
  await until('the session before to end', 60,
    async() => (await lookUp(admin))?.owner ? null : true)
  // Manual, because everybody who sees a device in automated use may also watch it.
  await claim(owner.api, serial, owned, 'manual')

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

    await checks.input.step('input', async function() {
      const channel = (await lookUp(owner))?.channel
      if (!channel) {
        throw new Error('the device has no channel for commands')
      }
      await checkInput(checks.input, serial, baseUrl, channel, owner, other)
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
      else if (screen) {
        checks.release.expect(false, 'the screen of the owner closed early: ' + closed)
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
  , input: new Check('input_access')
  , release: new Check('admin_release')
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-session-'))
  const devicePath = '/user/devices/' + encodeURIComponent(serial)
  let remote: string | null = null

  // First, because the session with `adb root` below makes SELinux enforcing, and
  // minitouch cannot open /dev/input on an emulator then.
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

  try {
    const sdk = await until(serial + ' to answer', 60, async function() {
      const prop = await run('adb', ['-s', serial, 'shell', 'getprop ro.build.version.sdk'], 10000)
      return Number(prop.stdout) || null
    })
    const expected = expectedOn(sdk)
    console.log('API ' + sdk + ' expects ' + JSON.stringify(expected))
    const {api} = await signIn(baseUrl, USER)

    // The checks with other users still hold the device if they failed half way.
    await api('DELETE', devicePath)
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
