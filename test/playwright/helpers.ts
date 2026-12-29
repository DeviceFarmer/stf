//
// Shared helpers for the Playwright suite.
//
// Selectors here come from the STF sources, not from guesses:
//   login form      res/app/src/features/auth/SignInForm.tsx
//   device tiles    res/app/src/features/device-list/DeviceIconsView.tsx
//   control page    res/app/src/features/control/device-control/DeviceControlPanel.tsx
//   screen widget   res/app/src/features/control/screen/DeviceScreen.tsx
//

import {execFileSync, spawn} from 'child_process'
import type {ChildProcess} from 'child_process'
import fs from 'fs'
import path from 'path'
import {expect} from '@playwright/test'
import type {JSHandle, Page, TestInfo} from '@playwright/test'

import {run, shell} from '../../.github/scripts/adb-shell.mts'
import * as h264Log from './h264-log.mts'

export interface Capture {
  text(): string
  stop(): Promise<string>
}

export interface Recorder {
  log(): string
  stop(localPath: string): Promise<string | null>
}

export interface AxisMax {
  x: number
  y: number
}

export type AxisRanges = Record<string, AxisMax>

export interface TouchPositions {
  device: string | null
  x: number[]
  y: number[]
}

export interface AppState {
  run: string
  back: number
  scroll: number
  text: string
}

export interface Fractions {
  device: string
  max: AxisMax
  x: number[]
  y: number[]
}

// dbapi.checkUserBeforeLogin rejects a known email that arrives with a
// different name, so this pair has to stay stable across runs.
const USER_NAME = process.env.STF_USERNAME || 'ci_user'
const USER_EMAIL = process.env.STF_EMAIL || 'ci_user@ci.local'
// The other accounts of session-checks.mts.
const OTHER_USER = {name: 'ci_other_user', email: 'ci_other_user@ci.local'}
const ADMIN = {
  name: process.env.STF_ADMIN_NAME || 'administrator'
, email: process.env.STF_ADMIN_EMAIL || 'administrator@fakedomain.com'
}

const SEL = {
  loginForm: 'form[name="signin"]'
, loginName: 'input[name="username"]'
, loginEmail: 'input[name="email"]'
, loginSubmit: 'button[type="submit"]'
, loginError: '.alert.alert-danger'

, deviceList: '.stf-device-list'
, deviceTiles: 'ul.devices-icon-view > li:not(.filter-out)'
, deviceSearch: 'input[name="deviceFilter"]'
, deviceName: 'div.device-name'
  // In the icon view the Use button is display:none
  // (res/app/device-list/icons/device-list-icons.css), because the whole tile
  // is the link. So state-available is a marker to assert on, never to click.
, availableMarker: 'button.device-status.state-available'

, screen: '.device-screen'
, canvas: '.device-screen canvas.screen'
, screenError: '.device-screen .screen-error'
, screenStatus: '.device-screen .screen-stream-status'
, nativeToggle: '.stf-nav-web-native-button label:has-text("Native")'
, stopUsing: '.stf-vnc-right-buttons button.btn-danger-outline'
, shellInput: '.stf-shell input.shell-input'
  // The empty state is a second pre.shell-results, so exclude it or the
  // locator resolves to two elements and strict mode rejects it.
, shellResults: '.stf-shell pre.shell-results:not(.shell-results-empty)'
, version: '.stf-menu .version-text'
, installFile: '.stf-upload input[type="file"]'
, installStatus: '.stf-upload .upload-status'
, screenshotImage: '.stf-screenshots img.screenshot-image'
, logRows: '.stf-logcat-table [data-priority]'
}

// Not the package of session-checks.mts: every build has its own signing key, so
// an app that stayed would break the install there.
const APP = 'com.devicefarmer.stf.ciapp'

async function login(page: Page, user = {name: USER_NAME, email: USER_EMAIL}) {
  await page.goto('/auth/mock/')
  await page.waitForSelector(SEL.loginSubmit)
  await page.fill(SEL.loginName, user.name)
  await page.fill(SEL.loginEmail, user.email)
  await page.click(SEL.loginSubmit)
  await page.waitForURL(/#\/devices/, {timeout: 90000})
  await page.waitForSelector(SEL.deviceList)
}

// A release may take up to 65 s, it waits for the cleanup.
const RELEASE_TIMEOUT = 70000

// The API takes changes made with a browser session only with this header.
async function xsrfHeaders(page: Page): Promise<Record<string, string>> {
  const xsrf = (await page.context().cookies()).find(cookie => cookie.name === 'XSRF-TOKEN')
  return xsrf ? {'X-XSRF-TOKEN': decodeURIComponent(xsrf.value)} : {}
}

// Also while the provider's worker is still starting on the device, or cleaning it.
async function waitUntilFree(page: Page, serial: string) {
  await expect.poll(async function() {
    // A device the provider has not registered yet answers 404 without a device.
    const current = (await (await page.request.get('/api/v1/devices/' +
      encodeURIComponent(serial) + '?fields=present,ready,status,owner')).json()).device
    return current?.present === true && current.ready === true && current.status === 3 &&
      current.owner === null
  }, {message: 'the device is ready and free', timeout: 180000, intervals: [1000]}).toBe(true)
}

// The device list is fed by the provider over websocket, so a freshly booted
// emulator can take a while to show up.
async function waitForDeviceTile(page: Page, timeout?: number) {
  await page.locator(SEL.deviceTiles).first().waitFor({
    state: 'visible'
  , timeout: timeout || 180000
  })
}

async function collectConsoleErrors(page: Page) {
  const errors: string[] = []
  page.on('console', function(msg) {
    if (msg.type() === 'error') {
      errors.push(msg.text())
    }
  })
  page.on('pageerror', function(err) {
    errors.push(String(err && err.message))
  })
  return errors
}

// Ask the device itself whether raw input events arrived. This is the only
// honest check that a browser gesture became a real touch: STF drives minitouch
// on the device, and minitouch writes to a uinput device that getevent sees.
function captureInputEvents(serial?: string, seconds?: number): Capture {
  const args = serial ? ['-s', serial] : []
  // A pty makes getevent's stdout line buffered. Without one it is a pipe, so
  // event lines sit in a 4K buffer and are lost when the capture is killed,
  // which reads as "no touch reached the device". Two -t are required here:
  // with one adb answers "Remote PTY will not be allocated because stdin is
  // not a terminal. Use multiple -t options to force remote PTY allocation."
  const child = spawn(
    'adb'
  , args.concat(['shell', '-t', '-t', 'getevent', '-l'])
  , {stdio: ['ignore', 'pipe', 'pipe']}
  )

  let out = ''
  child.stdout.on('data', function(chunk) {
    out += chunk.toString()
  })
  child.stderr.on('data', function(chunk) {
    out += chunk.toString()
  })

  return {
    text: function() {
      return out
    }
  , stop: function() {
      return new Promise<string>(function(resolve) {
        const finish = function() {
          resolve(out)
        }
        child.on('close', finish)
        try {
          child.kill('SIGKILL')
        }
        catch (e) {
          finish()
        }
        setTimeout(finish, (seconds || 5) * 1000)
      })
    }
  }
}

// Attach what getevent actually saw, so a green touch verdict can be checked
// rather than taken on trust.
// `header` carries what the capture cannot say about itself: which device node
// the events came from, that node's axis ranges, and where the gesture actually
// landed once scaled. Without it a capture of a deterministic gesture is
// byte-identical across legs and binds to none of them.
async function attachCapture(testInfo: TestInfo, name: string, capture: Capture, header?: string) {
  const text = capture.text()
  await testInfo.attach(name, {
    body: (header ? header + '\n\n' : '') +
      (text.slice(0, 200000) || '(getevent produced nothing)')
  , contentType: 'text/plain'
  })
}

// One line per axis: "y 0.7501 0.6995 ... 0.2499 (of max 32767)".
function describeGesture(positions: TouchPositions, fractions: Fractions | null, aimed: string) {
  const round = function(v: number) {
    return Math.round(v * 10000) / 10000
  }
  const lines = ['aimed at: ' + aimed]
  lines.push('device:   ' + (positions.device || 'none'))
  if (!fractions) {
    lines.push(positions.x.length || positions.y.length ?
      'axis ranges unknown, positions are raw: x=' +
        positions.x.join(',') + ' y=' + positions.y.join(',') :
      'no absolute positions were captured')
    return lines.join('\n')
  }
  lines.push('axis max: x=' + fractions.max.x + ' y=' + fractions.max.y)
  ;(['x', 'y'] as const).forEach(function(axis) {
    if (fractions[axis].length) {
      lines.push(axis + ' landed: ' + fractions[axis].map(round).join(' '))
    }
  })
  return lines.join('\n')
}

function adb(args: string[], rest: string[]) {
  return new Promise<number | null>(function(resolve) {
    const child = spawn('adb', args.concat(rest), {stdio: 'ignore'})
    child.on('close', function(code) {
      resolve(code)
    })
    child.on('error', function() {
      resolve(-1)
    })
  })
}

function deviceProp(serial: string, name: string) {
  return execFileSync(
    'adb', ['-s', serial, 'shell', 'getprop ' + name], {timeout: 30000}
  ).toString().trim()
}

// See h264-log.mts.
function acceptH264Failure(serial: string, log: string) {
  return h264Log.acceptH264Failure(
    Number(deviceProp(serial, 'ro.build.version.sdk'))
  , deviceProp(serial, 'ro.product.cpu.abi')
  , log
  )
}

function h264Undecided(serial: string, log: string) {
  return h264Log.h264Undecided(
    Number(deviceProp(serial, 'ro.build.version.sdk'))
  , deviceProp(serial, 'ro.product.cpu.abi')
  , log
  )
}

// Unlike a gesture on the launcher, this changes the picture on every Android
// version. The exit code does not matter, the canvas shows whether it worked.
function openSettings(serial: string) {
  return adb(['-s', serial], ['shell', 'am start -a android.settings.SETTINGS'])
}

// Down and up of a key are two messages. Those sent within a few milliseconds can
// overtake each other in the two processors of stf local, and the device then
// ignores the key. So hold a key and pause between characters, as people do.
const KEY_DELAY = 100

async function pressDeviceKey(page: Page, key: string) {
  await page.click('[device-control-key="' + key + '"]', {delay: KEY_DELAY})
}

// Keeps the newest screen socket of the page, for closeScreenSocket. Call it
// before the page is opened.
async function trackScreenSocket(page: Page) {
  await page.addInitScript(function() {
    const scope = window as typeof window & {stfScreenSocket?: WebSocket}
    scope.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (!String(url).includes('/socket.io/')) {
          scope.stfScreenSocket = this
        }
      }
    }
  })
}

async function closeScreenSocket(page: Page) {
  await page.evaluate(function() {
    (window as typeof window & {stfScreenSocket?: WebSocket}).stfScreenSocket!.close()
  })
}

// minicap sends a frame only when the picture changes, so a still launcher can
// leave the canvas empty. Recent apps and back home makes it change.
async function nudgeScreen(page: Page, pause = 500) {
  await pressDeviceKey(page, 'app_switch')
  await page.waitForTimeout(pause)
  await pressDeviceKey(page, 'home')
}

// What the browser shows of the device now, for changedSince. Lost at a page reload.
function takePicture(page: Page): Promise<JSHandle<ImageData>> {
  return page.locator(SEL.canvas).evaluateHandle(function(el: HTMLCanvasElement) {
    const copy = new OffscreenCanvas(el.width, el.height).getContext('2d')!
    copy.drawImage(el, 0, 0)
    return copy.getImageData(0, 0, el.width, el.height)
  })
}

// The share of pixels, 0 to 1, that look different from an earlier picture. The launcher
// and Settings differ in more than 3/4 on every version, while the parts in which Settings
// draws itself, a clock or a cursor change less than 1/4.
async function changedSince(page: Page, before: JSHandle<ImageData>) {
  const now = await takePicture(page)
  const share = await now.evaluate(function(now, before) {
    if (now.width !== before.width || now.height !== before.height) {
      return 1
    }
    let changed = 0
    for (let i = 0; i < now.data.length; i += 4) {
      if ([0, 1, 2].some(c => Math.abs(now.data[i + c]! - before.data[i + c]!) > 32)) {
        changed++
      }
    }
    return changed * 4 / now.data.length
  }, before)
  await now.dispose()
  return share
}

// Until nothing moved for two seconds, apart from things like a clock or a cursor. A screen
// that never rests is no failure.
async function waitForStillScreen(page: Page) {
  const deadline = Date.now() + 15000
  let changed = 1
  while (changed > 0.01 && Date.now() < deadline) {
    const before = await takePicture(page)
    await page.waitForTimeout(2000)
    changed = await changedSince(page, before)
    await before.dispose()
  }
}

// pidof exits non-zero once nothing matches, and also when the image has no
// pidof at all, which is the same "stop waiting" answer.
async function gone(args: string[], timeout: number) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await adb(args, ['shell', 'pidof screenrecord']) !== 0) {
      return
    }
    await new Promise<void>(function(resolve) {
      setTimeout(resolve, 250)
    })
  }
}

function closed(child: ChildProcess, timeout: number) {
  return new Promise<void>(function(resolve) {
    if (child.exitCode !== null || child.signalCode) {
      resolve()
      return
    }
    const done = function() {
      resolve()
    }
    child.on('close', done)
    setTimeout(done, timeout)
  })
}

// Record the device screen itself while a gesture runs, so a touch failure can
// be watched instead of only read in getevent. Best effort: screenrecord needs
// an encoder the emulator does not always have, and a missing recording must
// never fail a test.
function recordDeviceScreen(serial?: string, seconds?: number): Recorder {
  const args = serial ? ['-s', serial] : []
  const remote = '/data/local/tmp/stf-ci-' + Date.now() + '.mp4'
  const child = spawn(
    'adb'
  , args.concat([
      'shell', 'screenrecord', '--bit-rate', '2000000'
    , '--time-limit', String(seconds || 60), remote
    ])
  , {stdio: ['ignore', 'pipe', 'pipe']}
  )

  let out = ''
  child.stdout.on('data', function(chunk) {
    out += chunk.toString()
  })
  child.stderr.on('data', function(chunk) {
    out += chunk.toString()
  })

  return {
    log: function() {
      return out
    }
  , stop: async function(localPath: string) {
      if (child.exitCode === null && !child.signalCode) {
        // screenrecord only writes the mp4 header when it gets SIGINT, and
        // killing the local adb client does not signal the process on the
        // device, so it has to be signalled there.
        await adb(args, [
          'shell', 'pkill -INT screenrecord || killall -INT screenrecord'
        ])
        await closed(child, 15000)
        // The adb client can return before screenrecord has written the moov
        // atom, and a file pulled at that point has no duration. Wait for the
        // process to actually be gone.
        await gone(args, 5000)
      }
      await adb(args, ['pull', remote, localPath])
      await adb(args, ['shell', 'rm', '-f', remote])

      try {
        if (fs.statSync(localPath).size > 0) {
          return localPath
        }
      }
      catch (e) {
        // Nothing was pulled.
      }
      return null
    }
  }
}

// Attach a recording to the Playwright report if there is one. Returns the
// path, or null when the device could not record.
async function saveRecording(recorder: Recorder, testInfo: TestInfo, name: string) {
  let file: string | null = null
  try {
    file = await recorder.stop(testInfo.outputPath(name + '.mp4'))
  }
  catch (e) {
    file = null
  }

  if (file) {
    await testInfo.attach(name, {path: file, contentType: 'video/mp4'})
  }
  else {
    console.log('no device recording for ' + name + ': ' + recorder.log())
  }
  return file
}

function hasTouchEvents(log: string) {
  return /ABS_MT_POSITION_X|ABS_MT_TRACKING_ID|BTN_TOUCH|ABS_X/.test(log)
}

// One entry per input device that reports absolute positions:
//   {'/dev/input/event1': {x: 32767, y: 32767}}
// The `ABS (0003):` prefix only appears on the first axis of the block, the rest
// are bare codes, so match the code and the max independently of the prefix.
// 0035 is ABS_MT_POSITION_X, 0036 is ABS_MT_POSITION_Y, 0000/0001 are ABS_X/Y.
function parseAxisRanges(text: string) {
  const ranges: AxisRanges = {}
  let device: string | null = null

  text.split(/\r?\n/).forEach(function(line) {
    const add = line.match(/^add device\s+\d+:\s*(\S+)/)
    if (add) {
      device = add[1]!
      return
    }
    if (!device) {
      return
    }
    const axis = line.match(
      /^\s*(?:ABS \(0003\):\s*)?([0-9a-fA-F]{4})\s*:.*\bmax\s+(-?\d+)/
    )
    if (!axis) {
      return
    }
    const code = axis[1]!.toLowerCase()
    const max = parseInt(axis[2]!, 10)
    if (!(max > 0)) {
      return
    }
    let key: 'x' | 'y' | null = null
    if (code === '0035' || code === '0000') {
      key = 'x'
    }
    else if (code === '0036' || code === '0001') {
      key = 'y'
    }
    if (!key) {
      return
    }
    ranges[device] = ranges[device] || ({} as AxisMax)
    // A device that reports both ABS_X and ABS_MT_POSITION_X keeps the MT one,
    // because that is the axis minitouch drives.
    if (typeof ranges[device]![key] === 'undefined' || code === '0035' || code === '0036') {
      ranges[device]![key] = max
    }
  })

  return ranges
}

// `getevent -l` prints event values but never the axis ranges, so the captured
// positions mean nothing on their own: 16383 is the middle of a 0..32767
// touchscreen and the far right of a 0..16383 one. Ask the device for its ranges
// once so a capture can be scaled back into the 0..1 the gesture was aimed at.
function touchAxisRanges(serial?: string) {
  const args = serial ? ['-s', serial] : []
  return new Promise<AxisRanges>(function(resolve) {
    const child = spawn('adb', args.concat(['shell', 'getevent', '-p']), {
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let out = ''
    child.stdout.on('data', function(chunk) {
      out += chunk.toString()
    })
    child.stderr.on('data', function(chunk) {
      out += chunk.toString()
    })
    child.on('error', function() {
      resolve({})
    })
    child.on('close', function() {
      resolve(parseAxisRanges(out))
    })
  })
}

// Pull the ordered positions out of a `getevent -l` capture. Values are hex.
// Returns the device that reported the most positions plus its samples, since a
// capture covers every input device on the box (keyboard, mouse, rotary).
function parseTouchPositions(log: string): TouchPositions {
  const byDevice: Record<string, {x: number[], y: number[]}> = {}

  log.split(/\r?\n/).forEach(function(line) {
    const m = line.match(
      /^(\S+):\s+EV_ABS\s+(ABS_MT_POSITION_X|ABS_MT_POSITION_Y|ABS_X|ABS_Y)\s+([0-9a-fA-F]+)/
    )
    if (!m) {
      return
    }
    const device = m[1]!
    const axis = /_X$/.test(m[2]!) ? 'x' : 'y'
    byDevice[device] = byDevice[device] || {x: [], y: []}
    byDevice[device]![axis].push(parseInt(m[3]!, 16))
  })

  const devices = Object.keys(byDevice)
  if (!devices.length) {
    return {device: null, x: [], y: []}
  }
  const best = devices.sort(function(a, b) {
    const count = function(d: string) {
      return byDevice[d]!.x.length + byDevice[d]!.y.length
    }
    return count(b) - count(a)
  })[0]!

  return {device: best, x: byDevice[best]!.x, y: byDevice[best]!.y}
}

// Scale captured positions into 0..1 using the axis ranges, so they can be
// compared against the fractions the gesture was aimed at. Returns null when the
// ranges for that device are unknown, which the caller reports rather than
// silently treating as a pass.
function toFractions(positions: TouchPositions, ranges: AxisRanges): Fractions | null {
  if (!positions.device) {
    return null
  }
  const axes = ranges[positions.device]
  if (!axes || !(axes.x > 0) || !(axes.y > 0)) {
    return null
  }
  return {
    device: positions.device
  , max: axes
  , x: positions.x.map(function(v) {
      return v / axes.x
    })
  , y: positions.y.map(function(v) {
      return v / axes.y
    })
  }
}

// getevent needs read access to /dev/input. On a Play Store image adbd cannot
// run as root, and a permission error there says nothing about whether the
// touch itself worked, so name it rather than reporting broken touch.
function isPermissionProblem(log: string) {
  return /Permission denied|not permitted|Operation not permitted/i.test(log)
}

// If adb never gave us a pty the capture is unreliable, which says nothing
// about whether the touch itself worked.
function isCaptureBroken(log: string) {
  return /PTY will not be allocated/i.test(log)
}

async function openPane(page: Page, name: string) {
  await page.getByRole('tab', {name, exact: true}).click()
}

async function buildApp(apk: string) {
  const script = path.resolve(__dirname, '../../.github/scripts/build-test-apk.sh')
  const build = await run('bash', [script, APP, apk], 120000)
  if (build.code !== 0) {
    throw new Error('cannot build the test APK: ' + build.stderr)
  }
}

// What the app of build-test-apk.sh logged last, null if it never ran.
async function appState(serial: string): Promise<AppState | null> {
  const log = await shell(serial, 'logcat -d -v raw -s stf-ci-app:I')
  const states = log.matchAll(/^run=(\d+) back=(\d+) scroll=(-?\d+) text=\[(.*)\]$/gm)
  const last = Array.from(states).pop()
  return last ? {
    run: last[1]!, back: Number(last[2]), scroll: Number(last[3]), text: last[4]!
  } : null
}

// device-screen is letterboxed around the real image, so aim at the canvas box
// and dispatch on the element that actually listens (canvas has
// pointer-events: none by design).
async function tapDeviceScreen(page: Page, fx?: number, fy?: number) {
  const box = await page.locator(SEL.canvas).boundingBox()
  if (!box) {
    throw new Error('device screen canvas has no box, screen is not rendered')
  }
  const x = box.x + (typeof fx === 'undefined' ? 0.5 : fx) * box.width
  const y = box.y + (typeof fy === 'undefined' ? 0.5 : fy) * box.height

  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.waitForTimeout(150)
  await page.mouse.up()
  return {x: x, y: y, box: box}
}

// Positive scrolls down, as in the browser.
async function wheelDeviceScreen(page: Page, fx: number, fy: number, deltaY: number) {
  const box = await page.locator(SEL.canvas).boundingBox()
  if (!box) {
    throw new Error('device screen canvas has no box, screen is not rendered')
  }
  await page.mouse.move(box.x + fx * box.width, box.y + fy * box.height)
  await page.mouse.wheel(0, deltaY)
}

async function swipeDeviceScreen(page: Page, from: [number, number], to: [number, number]) {
  const box = await page.locator(SEL.canvas).boundingBox()
  if (!box) {
    throw new Error('device screen canvas has no box, screen is not rendered')
  }
  const point = function(f: [number, number]): [number, number] {
    return [box.x + f[0] * box.width, box.y + f[1] * box.height]
  }
  const start = point(from)
  const end = point(to)

  await page.mouse.move(start[0], start[1])
  await page.mouse.down()
  for (let step = 1; step <= 10; step++) {
    await page.mouse.move(
      start[0] + (end[0] - start[0]) * step / 10
    , start[1] + (end[1] - start[1]) * step / 10
    )
    await page.waitForTimeout(30)
  }
  await page.mouse.up()
}

export {
  SEL
, APP
, run
, shell
, KEY_DELAY
, pressDeviceKey
, openPane
, buildApp
, appState
, wheelDeviceScreen
, USER_NAME
, USER_EMAIL
, OTHER_USER
, ADMIN
, login
, xsrfHeaders
, waitUntilFree
, RELEASE_TIMEOUT
, waitForDeviceTile
, collectConsoleErrors
, captureInputEvents
, attachCapture
, recordDeviceScreen
, saveRecording
, hasTouchEvents
, isPermissionProblem
, isCaptureBroken
, touchAxisRanges
, parseAxisRanges
, describeGesture
, parseTouchPositions
, toFractions
, tapDeviceScreen
, swipeDeviceScreen
, acceptH264Failure
, h264Undecided
, openSettings
, nudgeScreen
, takePicture
, changedSince
, waitForStillScreen
, trackScreenSocket
, closeScreenSocket
}
