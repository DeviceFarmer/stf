//
// Take the device through the STF API, use it over Remote ADB the way a remote
// user does, release it, and check that nothing of the session is left.
//
// usage: node session-checks.mts <serial> <stf url> <output.json>
//
// Runs after the Playwright suite, whose release ends a session on a device that
// android-leg.sh switched to root. ADB_ROOT_REQUESTED carries what
// service.adb.root was before that session, and STF_WAIT how many seconds STF may
// take to start its worker for the device.
//
// Writes {checks: {remote_adb, session_cleanup}} for merge-checks.mts. All parts
// of a check run even if an earlier one failed, so the log shows every problem.
// The access token stays in memory: it is never printed or put in an argument.
//

import {execFile} from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {PS_COMMAND, PS_FALLBACK_COMMAND, isToolboxPs, parsePs} from
  '../../lib/units/device/plugins/util/leftovers.js'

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

interface Expected {
  // adbd speaks the shell_v2 protocol, which is what carries exit codes. Older
  // ones announce no features at all, and the client always reports 0.
  shellV2: boolean
  // `adb root` restarts adbd as root and STF switches it back on release. Older
  // emulator images run adbd as root from boot, which nobody asked for and STF
  // leaves alone.
  rootOnRequest: boolean
}

function expectedOn(sdk: number): Expected {
  return {shellV2: sdk >= 24, rootOnRequest: sdk >= 24}
}

interface Result {
  code: number | null
  stdout: string
  stderr: string
}

function run(command: string, args: string[], timeout = 30000) {
  return new Promise<Result>(function(resolve) {
    execFile(command, args, {timeout, maxBuffer: 16 * 1024 * 1024}, function(err, stdout, stderr) {
      // A string code (ENOENT) or none (killed at the timeout) is no exit code.
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0
      resolve({
        code
      , stdout: stdout.replace(/\r/g, '')
      , stderr: stderr + (code === null ? ' [' + err!.message.split('\n')[0] + ']' : '')
      })
    })
  })
}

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
    await sleep(500)
  }
}

// adbd on Android 7 and 8 sometimes ends a shell without its exit code, so
// setup and probes go by a marker in the output instead.
async function shell(serial: string, command: string) {
  let last: Result | null = null
  for (let attempt = 0; attempt < 5; attempt++) {
    last = await run('adb', ['-s', serial, 'shell', command + '\necho stf-ci-done'])
    const end = last.stdout.lastIndexOf('stf-ci-done')
    if (end !== -1) {
      return last.stdout.slice(0, end).trim()
    }
    await sleep(500)
  }
  throw new Error('adb shell on ' + serial + ' did not finish: ' + command + ': ' + last!.stderr)
}

class Check {
  key: string
  problems: string[] = []

  constructor(key: string) {
    this.key = key
  }

  expect(ok: boolean, what: string) {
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
async function createApi(baseUrl: string) {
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

  return async function api(method: string, route: string, body?: unknown) {
    const response = await fetch(baseUrl + '/api/v1' + route, {
      method
    , headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'}
    , ...(body ? {body: JSON.stringify(body)} : {})
      // A release may take up to 65 s, it waits for the cleanup.
    , signal: AbortSignal.timeout(70000)
    })
    const json = await response.json().catch(() => ({})) as Record<string, unknown>
    return {status: response.status, json}
  }
}

type Api = Awaited<ReturnType<typeof createApi>>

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

async function main() {
  const [serial, baseUrl, output] = process.argv.slice(2)
  if (!serial || !baseUrl || !output) {
    console.error('usage: session-checks.mts <serial> <stf url> <output.json>')
    process.exit(2)
  }
  const started = Date.now()
  const remoteAdb = new Check('remote_adb')
  const cleanup = new Check('session_cleanup')
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-session-'))
  const devicePath = '/user/devices/' + encodeURIComponent(serial)
  let remote: string | null = null

  try {
    // The release at the end of the Playwright suite restarts adbd.
    const sdk = await until(serial + ' to answer', 60, async function() {
      const prop = await run('adb', ['-s', serial, 'shell', 'getprop ro.build.version.sdk'], 10000)
      return Number(prop.stdout) || null
    })
    const expected = expectedOn(sdk)
    console.log('API ' + sdk + ' expects ' + JSON.stringify(expected))
    const api = await createApi(baseUrl)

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
        cleanup.expect(process.env.ADB_ROOT_REQUESTED === '1',
          'the first session ran on an adbd switched to root')
        const uid = await until('adbd to leave root after the first release', 60, async function() {
          const id = await run('adb', ['-s', serial, 'shell', 'id'])
          return /^uid=2000\b/.test(id.stdout) ? id.stdout : null
        })
        cleanup.expect(true, 'the release switched adbd back from root: ' + uid.split(' ')[0])
      }
      const requested = await shell(serial, 'getprop service.adb.root')
      cleanup.expect(requested !== '1', 'service.adb.root is not set: "' + requested + '"')
      root = /^uid=0\b/.test(await shell(serial, 'id'))
    })

    // The worker restarts with adbd and sets the device up from scratch, so the first
    // answers can be a refusal, for as long as the first start may take. After a
    // timeout (504) the device can still become ours, and then STF refuses every
    // further claim.
    await until('STF to hand the device over', STF_WAIT, async function() {
      const claim = await api('POST', '/user/devices', {serial})
      return claim.status === 200 || await owned() ? true : null
    })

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
  ;[remoteAdb, cleanup].forEach(function(check) {
    checks[check.key] = check.value()
    check.problems.forEach(function(problem) {
      console.log('::error::' + check.key + ': ' + problem.replace(/\s+/g, ' '))
    })
  })
  fs.writeFileSync(output, JSON.stringify({checks}, null, 2))
  console.log(JSON.stringify(checks) + ' in ' + Math.round((Date.now() - started) / 1000) + ' s')
}

main()
