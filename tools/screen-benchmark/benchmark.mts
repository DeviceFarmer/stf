// Measures the STF screen stream as a browser user sees it: time to first
// frame, tap latency, frame intervals while scrolling, bandwidth and CPU.
// See README.md for the metric definitions.

import {createRequire} from 'node:module'
import {writeFileSync, existsSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {createInterface} from 'node:readline/promises'

import {delayWebSockets} from './latency.mts'
import {assertCodec, lumaDiff, parseThrottle, summarize} from './stats.mts'
import type {NetworkConditions, Summary} from './stats.mts'

// Reuse the Playwright install of the end-to-end suite instead of a second one.
const require = createRequire(new URL('../../test/playwright/package.json', import.meta.url))
const {chromium} = require('@playwright/test') as typeof import('@playwright/test')
type Page = import('@playwright/test').Page
type CDPSession = import('@playwright/test').CDPSession

const SCREEN = '.device-screen'
const CANVAS = '.device-screen canvas.screen'
const BACK = '[device-control-key="back"]'
const HOME = '[device-control-key="home"]'
const FRAME_W = 96
const FRAME_H = 160
const NOISE_FACTOR = 2

const {values: args} = parseArgs({
  options: {
    url: {type: 'string'}
  , serial: {type: 'string'}
  , 'storage-state': {type: 'string'}
  , mode: {type: 'string', default: 'auto'}
  , runs: {type: 'string', default: '3'}
  , out: {type: 'string'}
  , browser: {type: 'string', default: 'chrome'}
  , threshold: {type: 'string', default: '1'}
  , taps: {type: 'string', default: '12'}
  , warmups: {type: 'string', default: '2'}
  , swipes: {type: 'string', default: '6'}
  , login: {type: 'boolean', default: false}
  , 'mock-login': {type: 'boolean', default: false}
  , throttle: {type: 'string'}
  }
})

function fail(message: string): never {
  console.error(message)
  process.exit(2)
}

if (!args.url) {
  fail('--url <stf origin> is required')
}
const origin = args.url.replace(/\/+$/, '')
const storageState = args['storage-state']
const mode = args.mode!
if (!['auto', 'jpeg', 'h264'].includes(mode)) {
  fail('--mode must be auto, jpeg or h264')
}
if (!['chrome', 'chromium'].includes(args.browser!)) {
  fail('--browser must be chrome or chromium')
}
let throttle: NetworkConditions | null = null
if (args.throttle) {
  try {
    throttle = parseThrottle(args.throttle)
  }
  catch (e) {
    fail((e as Error).message)
  }
}

function launch(headless: boolean) {
  return chromium.launch({
    headless
  , ...(args.browser === 'chrome' ? {channel: 'chrome'} : {})
  })
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// Saves a storage state so later runs skip the login. The WAN farm needs a
// real login, so --login waits for a person; --mock-login is for stf local.
async function saveLogin() {
  if (!storageState) {
    fail('--storage-state <file> is required with --login')
  }
  const browser = await launch(args['mock-login'])
  const context = await browser.newContext({baseURL: origin, ignoreHTTPSErrors: true})
  const page = await context.newPage()
  if (args['mock-login']) {
    await page.goto('/auth/mock/')
    await page.fill('input[name="username"]', 'screen_benchmark')
    await page.fill('input[name="email"]', 'screen_benchmark@benchmark.local')
    await page.click('button[type="submit"]')
    await page.waitForURL(/#\/devices/, {timeout: 90000})
  }
  else {
    await page.goto('/')
    const rl = createInterface({input: process.stdin, output: process.stdout})
    await rl.question('Log in in the browser window, then press Enter here... ')
    rl.close()
  }
  await context.storageState({path: storageState})
  await browser.close()
  console.log('saved ' + storageState)
}

// Runs in the page. Samples the screen canvas on every animation frame into a
// small luma buffer and logs mouse events on the same clock, so latency can be
// worked out offline without round trips to Node.
const PAGE_SCRIPT = `(() => {
  const W = ${FRAME_W}, H = ${FRAME_H}
  const bench = window.__bench = {events: [], frames: [], running: false}
  for (const type of ['mousedown', 'mouseup', 'mousemove']) {
    window.addEventListener(type, e => {
      if (bench.running) bench.events.push([type, e.timeStamp])
    }, true)
  }
  const scratch = new OffscreenCanvas(W, H)
  const ctx = scratch.getContext('2d', {willReadFrequently: true})
  ctx.imageSmoothingQuality = 'high'
  function sample() {
    const canvas = document.querySelector(${JSON.stringify(CANVAS)})
    if (!canvas) return null
    ctx.clearRect(0, 0, W, H)
    ctx.drawImage(canvas, 0, 0, W, H)
    return ctx.getImageData(0, 0, W, H).data
  }
  bench.blank = () => {
    const rgba = sample()
    if (!rgba) return true
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] !== 0) return false
    }
    return true
  }
  bench.start = () => {
    bench.events = []
    bench.frames = []
    bench.running = true
    const loop = now => {
      if (!bench.running) return
      const rgba = sample()
      if (rgba) {
        const luma = new Uint8Array(W * H)
        for (let i = 0, j = 0; i < rgba.length; i += 4, j++) {
          luma[j] = (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000
        }
        bench.frames.push([now, luma])
      }
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  }
  bench.stop = () => {
    bench.running = false
    const all = new Uint8Array(bench.frames.length * W * H)
    bench.frames.forEach((f, i) => all.set(f[1], i * W * H))
    let binary = ''
    for (let i = 0; i < all.length; i += 8192) {
      binary += String.fromCharCode.apply(null, all.subarray(i, i + 8192))
    }
    return {events: bench.events, times: bench.frames.map(f => f[0]), luma: btoa(binary)}
  }
})()`

interface Recording {
  events: [string, number][]
  times: number[]
  frames: Uint8ClampedArray[]
}

async function record(page: Page, body: () => Promise<void>): Promise<Recording> {
  await page.evaluate(() => (window as any).__bench.start())
  await sleep(400)
  await body()
  const raw = await page.evaluate(() => (window as any).__bench.stop())
  const bytes = Buffer.from(raw.luma, 'base64')
  const size = FRAME_W * FRAME_H
  return {
    events: raw.events
  , times: raw.times
  , frames: raw.times.map((_: number, i: number) =>
      new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + i * size, size))
  }
}

function eventTime(rec: Recording, type: string, which: 'first' | 'last'): number | null {
  const times = rec.events.filter(e => e[0] === type).map(e => e[1])
  if (!times.length) {
    return null
  }
  return which === 'first' ? times[0]! : times[times.length - 1]!
}

// Largest frame-to-frame luma difference before the gesture, so that decoder
// noise on a static screen does not count as a screen change.
function noiseBefore(rec: Recording, until: number): number {
  let noise = 0
  for (let i = 1; i < rec.times.length && rec.times[i]! < until; i++) {
    noise = Math.max(noise, lumaDiff(rec.frames[i - 1]!, rec.frames[i]!))
  }
  return noise
}

function firstChangeAfter(rec: Recording, at: number, threshold: number): number | null {
  let base = -1
  for (let i = 0; i < rec.times.length && rec.times[i]! <= at; i++) {
    base = i
  }
  if (base < 0) {
    return null
  }
  for (let i = base + 1; i < rec.times.length; i++) {
    if (lumaDiff(rec.frames[base]!, rec.frames[i]!) > threshold) {
      return rec.times[i]! - at
    }
  }
  return null
}

// Times of canvas updates: frames that differ from the previous animation frame.
function changeTimes(rec: Recording, from: number, threshold: number): number[] {
  const times: number[] = []
  for (let i = 1; i < rec.times.length; i++) {
    if (rec.times[i]! >= from && lumaDiff(rec.frames[i - 1]!, rec.frames[i]!) > threshold) {
      times.push(rec.times[i]!)
    }
  }
  return times
}

// Intervals inside the first burst of changes. A gap this long means the
// motion stopped, which is where the deliberate hold begins.
const MOTION_GAP_MS = 300

function motionIntervals(times: number[]): number[] {
  const intervals: number[] = []
  for (let i = 1; i < times.length; i++) {
    const gap = times[i]! - times[i - 1]!
    if (gap >= MOTION_GAP_MS) {
      break
    }
    intervals.push(gap)
  }
  return intervals
}

class Meter {
  private bytes = 0
  private sockets = new Map<string, string>()
  private cdp: CDPSession
  constructor(cdp: CDPSession) {
    this.cdp = cdp
  }

  async start() {
    await this.cdp.send('Network.enable')
    if (throttle) {
      await this.cdp.send('Network.emulateNetworkConditions', throttle)
    }
    await this.cdp.send('Performance.enable')
    this.cdp.on('Network.webSocketCreated', e => {
      // Socket.IO carries control traffic. The screen has its own socket.
      if (!/socket\.io/.test(e.url)) {
        this.sockets.set(e.requestId, e.url.split('?')[0]!)
      }
    })
    this.cdp.on('Network.webSocketFrameReceived', e => {
      if (this.sockets.has(e.requestId)) {
        const data = e.response.payloadData
        this.bytes += e.response.opcode === 2 ? Math.floor(data.length * 3 / 4) : data.length
      }
    })
  }

  screenSockets() {
    return [...this.sockets.values()]
  }

  async cpu(): Promise<number> {
    const {metrics} = await this.cdp.send('Performance.getMetrics')
    return metrics.find(m => m.name === 'TaskDuration')?.value ?? 0
  }

  async mark() {
    return {bytes: this.bytes, cpu: await this.cpu(), at: performance.now()}
  }
}

type Mark = Awaited<ReturnType<Meter['mark']>>

function rate(from: Mark, to: Mark) {
  const seconds = (to.at - from.at) / 1000
  return {seconds, bytes: to.bytes - from.bytes, cpu: to.cpu - from.cpu}
}

interface Window {seconds: number, bytes: number, cpu: number}

function pooled(windows: Window[]) {
  const seconds = windows.reduce((a, w) => a + w.seconds, 0)
  const bytes = windows.reduce((a, w) => a + w.bytes, 0)
  const cpu = windows.reduce((a, w) => a + w.cpu, 0)
  return {
    seconds: round(seconds)
  , bytesPerSec: seconds ? Math.round(bytes / seconds) : 0
  , cpuSecPerSec: seconds ? round(cpu / seconds, 3) : 0
  }
}

function round(value: number, digits = 1) {
  const f = 10 ** digits
  return Math.round(value * f) / f
}

async function box(page: Page) {
  const b = await page.locator(CANVAS).boundingBox()
  if (!b) {
    throw new Error('screen canvas has no box, screen is not rendered')
  }
  return b
}

async function tap(page: Page, fx: number, fy: number) {
  const b = await box(page)
  await page.mouse.move(b.x + fx * b.width, b.y + fy * b.height)
  await page.mouse.down()
  await sleep(80)
  await page.mouse.up()
}

async function swipe(page: Page, from: [number, number], to: [number, number]) {
  const b = await box(page)
  const x0 = b.x + from[0] * b.width
  const y0 = b.y + from[1] * b.height
  const x1 = b.x + to[0] * b.width
  const y1 = b.y + to[1] * b.height
  await page.mouse.move(x0, y0)
  await page.mouse.down()
  for (let step = 1; step <= 20; step++) {
    await page.mouse.move(x0 + (x1 - x0) * step / 20, y0 + (y1 - y0) * step / 20)
    await sleep(20)
  }
  await sleep(500)
  await page.mouse.up()
}

async function firstFrame(page: Page, started: number) {
  let nudged = false
  const deadline = started + 120000
  let nextNudge = started + 5000
  // minicap skips unchanged frames, so a static launcher may never send one.
  while (await page.evaluate(() => (window as any).__bench.blank())) {
    if (Date.now() > deadline) {
      throw new Error('the screen canvas never received a frame')
    }
    if (Date.now() >= nextNudge) {
      nextNudge = Date.now() + 10000
      nudged = true
      await page.click(HOME)
    }
    await sleep(15)
  }
  return {ms: Date.now() - started, nudged}
}

async function oneRun(page: Page, meter: Meter, n: number) {
  const threshold = Number(args.threshold)
  const started = Date.now()
  await page.goto('/#/control/' + args.serial)
  await page.waitForSelector(CANVAS, {state: 'attached', timeout: 90000})
  const first = await firstFrame(page, started)

  const attr = await page.getAttribute(SCREEN, 'data-screen-codec')
  assertCodec(mode, attr)
  const codec = attr ?? 'jpeg'
  console.error(`run ${n}: codec ${codec}, first frame ${first.ms} ms`)
  await sleep(2000)

  await page.evaluate(() => (window as any).__bench.start())
  const idleFrom = await meter.mark()
  await sleep(10000)
  const idle = rate(idleFrom, await meter.mark())
  await page.evaluate(() => (window as any).__bench.stop())

  const latencies: number[] = []
  let misses = 0
  const total = Number(args.warmups) + Number(args.taps)
  for (let i = 0; i < total; i++) {
    let latency: number | null = null
    await record(page, async () => {
      await tap(page, 0.5, 0.45)
      await sleep(1200)
    }).then(rec => {
      const up = eventTime(rec, 'mouseup', 'last')
      const down = eventTime(rec, 'mousedown', 'first')
      if (up === null || down === null) {
        return
      }
      const noise = noiseBefore(rec, down)
      latency = firstChangeAfter(rec, up, Math.max(threshold, noise * NOISE_FACTOR))
    })
    if (i >= Number(args.warmups)) {
      if (latency === null) {
        misses++
      }
      else {
        latencies.push(round(latency))
      }
    }
    await page.click(BACK)
    await sleep(1200)
  }

  const firstChange: number[] = []
  const intervals: number[] = []
  const windows: Window[] = []
  for (let i = 0; i < Number(args.swipes); i++) {
    const up = i % 2 === 0
    let from: Mark | null = null
    let to: Mark | null = null
    const rec = await record(page, async () => {
      from = await meter.mark()
      await swipe(page, [0.5, up ? 0.75 : 0.3], [0.5, up ? 0.3 : 0.75])
      await sleep(600)
      to = await meter.mark()
    })
    windows.push(rate(from!, to!))
    const down = eventTime(rec, 'mousedown', 'first')!
    const noise = noiseBefore(rec, down)
    const thr = Math.max(threshold, noise * NOISE_FACTOR)
    const change = firstChangeAfter(rec, down, thr)
    if (change !== null) {
      firstChange.push(round(change))
    }
    intervals.push(...motionIntervals(changeTimes(rec, down, thr)).map(v => round(v)))
    await sleep(1200)
  }

  return {
    run: n
  , codec
  , firstFrameMs: first.ms
  , nudged: first.nudged
  , idle: {
      seconds: round(idle.seconds)
    , bytesPerSec: Math.round(idle.bytes / idle.seconds)
    , cpuSecPerSec: round(idle.cpu / idle.seconds, 3)
    }
  , tapLatencyMs: latencies
  , tapMisses: misses
  , swipeFirstChangeMs: firstChange
  , swipeIntervalsMs: intervals
  , swipe: pooled(windows)
  }
}

type RunResult = Awaited<ReturnType<typeof oneRun>>

function pool<T>(runs: RunResult[], pick: (r: RunResult) => T[]): T[] {
  return runs.flatMap(pick)
}

function ms(s: Summary) {
  return s.count ? `${s.median} / ${s.p95} / ${s.max}` : 'n/a'
}

async function benchmark() {
  if (!args.serial) {
    fail('--serial is required')
  }
  if (!storageState || !existsSync(storageState)) {
    fail('--storage-state <file> is required; create it with --login')
  }
  const browser = await launch(true)
  try {
    const context = await browser.newContext({
      baseURL: origin
    , storageState
    , viewport: {width: 1600, height: 1000}
    , ignoreHTTPSErrors: true
    })
    if (mode !== 'auto') {
      await context.addInitScript(
        `localStorage.setItem('stf.screenCodec', ${JSON.stringify(mode)})`
      )
    }
    await context.addInitScript(PAGE_SCRIPT)
    if (throttle) {
      await context.addInitScript(
        `(${delayWebSockets.toString()})(window, ${throttle.latency / 2})`
      )
    }

    const runs: RunResult[] = []
    let decoder: unknown = null
    const sockets = new Set<string>()
    for (let n = 1; n <= Number(args.runs); n++) {
      const page = await context.newPage()
      const cdp = await context.newCDPSession(page)
      const meter = new Meter(cdp)
      await meter.start()
      try {
        runs.push(await oneRun(page, meter, n))
        decoder ??= await page.evaluate(async () => {
          try {
            return await (window as any).VideoDecoder.isConfigSupported({codec: 'avc1.42E01E'})
          }
          catch (e) {
            return {supported: false, error: String(e)}
          }
        })
        meter.screenSockets().forEach(s => sockets.add(s))
      }
      finally {
        await page.close()
      }
    }

    const codec = runs[0]!.codec
    const tap = summarize(pool(runs, r => r.tapLatencyMs))
    const swipeFirst = summarize(pool(runs, r => r.swipeFirstChangeMs))
    const swipeIntervals = summarize(pool(runs, r => r.swipeIntervalsMs))
    const first = summarize(runs.map(r => r.firstFrameMs))
    const idleBytes = Math.round(runs.reduce((a, r) => a + r.idle.bytesPerSec, 0) / runs.length)
    const swipeBytes = Math.round(runs.reduce((a, r) => a + r.swipe.bytesPerSec, 0) / runs.length)
    const swipeCpu = round(runs.reduce((a, r) => a + r.swipe.cpuSecPerSec, 0) / runs.length, 3)
    const idleCpu = round(runs.reduce((a, r) => a + r.idle.cpuSecPerSec, 0) / runs.length, 3)

    const result = {
      tool: 'screen-benchmark'
    , date: new Date().toISOString()
    , url: origin
    , serial: args.serial
    , mode
    , codec
    , throttle: args.throttle ?? null
    , browser: {name: args.browser, version: browser.version(), h264Decoder: decoder}
    , screenSockets: [...sockets]
    , aggregate: {
        firstFrameMs: first
      , tapLatencyMs: tap
      , tapMisses: runs.reduce((a, r) => a + r.tapMisses, 0)
      , swipeFirstChangeMs: swipeFirst
      , swipeIntervalsMs: swipeIntervals
      , idleBytesPerSec: idleBytes
      , swipeBytesPerSec: swipeBytes
      , idleCpuSecPerSec: idleCpu
      , swipeCpuSecPerSec: swipeCpu
      }
    , runs
    }

    console.error('H.264 decoder in this browser: ' + JSON.stringify(decoder))
    const json = JSON.stringify(result, null, 2)
    if (args.out) {
      writeFileSync(args.out, json + '\n')
    }
    else {
      console.log(json)
    }
    console.log('\n| codec | first frame ms (median) | tap ms (median / p95 / max) | ' +
      'swipe first change ms (median) | swipe frame interval ms (median / p95 / max) | ' +
      'idle B/s | swipe B/s | swipe CPU |')
    console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
    console.log(`| ${codec} | ${first.median} | ${ms(tap)} | ${swipeFirst.median} | ` +
      `${ms(swipeIntervals)} | ${idleBytes} | ${swipeBytes} | ${swipeCpu} |`)
  }
  finally {
    await browser.close()
  }
}

try {
  if (args.login) {
    await saveLogin()
  }
  else {
    await benchmark()
  }
}
catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
