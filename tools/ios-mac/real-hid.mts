import {spawn, spawnSync, type ChildProcessWithoutNullStreams} from 'node:child_process'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {builtOnce} from './built.mts'

const root = path.dirname(fileURLToPath(import.meta.url))
const script = path.join(root, 'coredevice_hid.py')
const requirement = 'pymobiledevice3==11.32.0'

export function ensurePython() {
  const python = 'bin/python'
  const folder = builtOnce('python', requirement, output => {
    process.stdout.write(`Installing ${requirement} for iPhones. This happens once and can take a minute.\n`)
    const created = spawnSync('python3', ['-m', 'venv', output], {encoding: 'utf8'})
    if (created.status !== 0) {
      throw new Error(created.stderr || 'Unable to create the iOS CoreDevice Python environment')
    }
    const pip = spawnSync(path.join(output, python), ['-m', 'pip', 'install', requirement]
    , {encoding: 'utf8'})
    if (pip.status !== 0) {
      throw new Error(pip.stderr || 'Unable to install pymobiledevice3 for iPhone control')
    }
  }, python)
  return path.join(folder, python)
}

class RealHidBridge {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private pending: Array<{resolve: (reply: string) => void, reject: (error: Error) => void}> = []
  private chain: Promise<unknown> = Promise.resolve()
  private udid = ''
  private session = 0
  private ready: Promise<void> | null = null
  private started = false
  private startWaiters: Array<{resolve: () => void, reject: (error: Error) => void}> = []

  start(udid: string) {
    this.session++
    this.udid = udid
    return this.run({op: 'ping'})
  }

  // Resolves to what the helper adds to its "ok", if anything
  run(command: Record<string, unknown>) {
    const session = this.session
    const next = this.chain.then(() => {
      if (!this.udid || session !== this.session) {
        throw new Error('CoreDevice HID is not running')
      }
      return this.send(command)
    })
    this.chain = next.catch(() => undefined)
    return next
  }

  stop(signal: NodeJS.Signals = 'SIGTERM') {
    this.udid = ''
    const proc = this.proc
    this.disconnect(new Error('CoreDevice HID is not running'))
    proc?.kill(signal)
  }

  private disconnect(error: Error) {
    this.proc = null
    this.ready = null
    this.started = false
    for (const waiter of this.startWaiters.splice(0)) {
      waiter.reject(error)
    }
    for (const waiter of this.pending.splice(0)) {
      waiter.reject(error)
    }
  }

  launch() {
    return spawn(ensurePython(), [script, this.udid], {stdio: ['pipe', 'pipe', 'pipe']})
  }

  private ensure() {
    if (this.proc && !this.proc.killed) {
      return this.proc
    }
    this.started = false
    this.buffer = ''
    const proc = this.launch()
    proc.stderr.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk)
    })
    proc.stdout.setEncoding('utf8')
    let timedOut = false
    this.ready = new Promise((resolve, reject) => {
      // Kill a helper that does not start rather than keep it: its exit rejects this start, and
      // the next command spawns a fresh one.
      const timer = setTimeout(() => {
        timedOut = true
        proc.kill('SIGKILL')
      }, 45000)
      this.startWaiters.push({
        resolve: () => {
          clearTimeout(timer)
          resolve()
        }
      , reject: error => {
          clearTimeout(timer)
          reject(error)
        }
      })
    })
    proc.stdout.on('data', (chunk: string) => {
      if (this.proc !== proc) {
        return
      }
      this.buffer += chunk
      let newline = this.buffer.indexOf('\n')
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim()
        this.buffer = this.buffer.slice(newline + 1)
        if (!this.started) {
          this.started = line === 'ready'
          const waiters = this.startWaiters.splice(0)
          for (const waiter of waiters) {
            if (this.started) {
              waiter.resolve()
            }
            else {
              waiter.reject(new Error(line.replace(/^error\s*/, '') || 'CoreDevice HID failed to start'))
            }
          }
        }
        else {
          const waiter = this.pending.shift()
          if (waiter) {
            if (/^ok( |$)/.test(line)) {
              waiter.resolve(line.slice(3))
            }
            else {
              waiter.reject(new Error(line.replace(/^error\s*/, '') || 'iPhone input failed'))
            }
          }
        }
        newline = this.buffer.indexOf('\n')
      }
    })
    proc.on('exit', () => {
      if (this.proc === proc) {
        this.disconnect(new Error(timedOut ? 'Timed out starting CoreDevice HID for the iPhone' :
          'CoreDevice HID helper exited'))
      }
    })
    this.proc = proc
    return proc
  }

  private async send(command: Record<string, unknown>) {
    const proc = this.ensure()
    await this.ready
    if (this.proc !== proc) {
      throw new Error('CoreDevice HID helper is not running')
    }
    return new Promise<string>((resolve, reject) => {
      this.pending.push({resolve, reject})
      proc.stdin.write(JSON.stringify(command) + '\n', error => {
        if (error && this.proc === proc) {
          this.pending.pop()
          reject(error)
        }
      })
    })
  }
}

export const realHid = new RealHidBridge()
