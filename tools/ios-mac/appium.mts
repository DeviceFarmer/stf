import {execFile, execFileSync, spawn, type ChildProcess} from 'node:child_process'
import net from 'node:net'

const appiumBin = process.env.STF_IOS_APPIUM || 'appium'
const serverStartMs = 60000
// The first session builds WebDriverAgent for the simulator, which takes minutes.
const sessionStartMs = 240000
const sourceMs = 60000

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

function simulatorWindowOpen() {
  return new Promise<boolean>(resolve => {
    execFile('pgrep', ['-f', 'Simulator.app/Contents/MacOS/'], error => resolve(!error))
  })
}

function appiumMessage(body: unknown) {
  const value = (body as {value?: {message?: unknown}} | null)?.value
  return typeof value?.message === 'string' ? value.message : JSON.stringify(body)
}

// Reads the page source of a simulator through a private Appium XCUITest session.
export class AppiumSource {
  private proc: ChildProcess | null = null
  private url: string | null = null
  private session: string | null = null
  private pending: Promise<string> | null = null
  private wdaPort: number | null = null
  private readonly udid: string

  constructor(udid: string) {
    this.udid = udid
  }

  source() {
    this.pending ??= this.read().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  // Synchronous because the runtime exits right after; an orphaned Appium or WebDriverAgent
  // runner would keep its port.
  close() {
    this.proc?.kill('SIGTERM')
    this.proc = null
    this.url = null
    this.session = null
    try {
      execFileSync('pkill', ['-f', `xcodebuild.*WebDriverAgent.*id=${this.udid}`])
    }
    catch {
      // No runner was left.
    }
  }

  private async read() {
    const url = await this.server()
    for (let attempt = 0; ; attempt++) {
      this.session ??= await this.startSession(url)
      const response = await fetch(`${url}/session/${this.session}/source`, {
        signal: AbortSignal.timeout(sourceMs)
      })
      const body = await response.json().catch(() => null) as {value?: unknown} | null
      if (response.ok && typeof body?.value === 'string') {
        return body.value
      }
      // WebDriverAgent restarts end the session; one fresh session is worth a try.
      this.session = null
      if (attempt > 0) {
        process.stderr.write(`Appium source failed: ${appiumMessage(body)}\n`)
        throw new Error('IOS_SOURCE_UNAVAILABLE')
      }
    }
  }

  private async server() {
    if (this.url && this.proc && this.proc.exitCode === null) {
      return this.url
    }
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const proc = spawn(appiumBin, ['--address', '127.0.0.1', '--port', String(port), '--log-level', 'error']
      , {stdio: ['ignore', 'ignore', 'inherit']})
    let failure: string | null = null
    proc.once('error', error => {
      failure = (error as NodeJS.ErrnoException).code === 'ENOENT' ?
        'IOS_APPIUM_NOT_INSTALLED' : 'IOS_APPIUM_FAILED'
    })
    proc.once('exit', () => {
      failure ??= 'IOS_APPIUM_FAILED'
      if (this.proc === proc) {
        this.proc = null
        this.url = null
        this.session = null
      }
    })
    const deadline = Date.now() + serverStartMs
    while (!failure && Date.now() < deadline) {
      const ready = await fetch(`${url}/status`, {signal: AbortSignal.timeout(2000)})
        .then(response => response.ok, () => false)
      if (ready) {
        this.proc = proc
        this.url = url
        return url
      }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    proc.kill('SIGTERM')
    throw new Error(failure || 'IOS_APPIUM_FAILED')
  }

  private async startSession(url: string) {
    // XCUITest restarts a booted simulator whose window state disagrees with isHeadless; matching
    // it keeps the phone STF is streaming running and leaves the Simulator window alone.
    const isHeadless = !await simulatorWindowOpen()
    // Every simulator would otherwise claim WebDriverAgent's default port 8100.
    this.wdaPort ??= await freePort()
    const response = await fetch(`${url}/session`, {
      method: 'POST'
    , headers: {'Content-Type': 'application/json'}
    , body: JSON.stringify({capabilities: {alwaysMatch: {
        platformName: 'iOS'
      , 'appium:automationName': 'XCUITest'
      , 'appium:udid': this.udid
      , 'appium:noReset': true
      , 'appium:isHeadless': isHeadless
      , 'appium:wdaLocalPort': this.wdaPort
      , 'appium:newCommandTimeout': 0
      , 'appium:wdaLaunchTimeout': sessionStartMs - 30000
      }}})
    , signal: AbortSignal.timeout(sessionStartMs)
    })
    const body = await response.json().catch(() => null) as {value?: {sessionId?: unknown}} | null
    if (!response.ok || typeof body?.value?.sessionId !== 'string') {
      process.stderr.write(`Appium session failed: ${appiumMessage(body)}\n`)
      throw new Error('IOS_APPIUM_SESSION_FAILED')
    }
    return body.value.sessionId
  }
}
