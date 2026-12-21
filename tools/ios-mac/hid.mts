import {spawn, spawnSync, type ChildProcessWithoutNullStreams} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const source = path.join(root, 'native/sim-hid.swift')
const helper = path.join(root, 'native/sim-hid')

function ensureHelper() {
  if (fs.existsSync(helper) && fs.statSync(helper).mtimeMs >= fs.statSync(source).mtimeMs) {
    return helper
  }
  // Link to a file of our own and rename it into place, so runtimes that start together never
  // run or overwrite each other's half-written binary.
  const output = `${helper}.${process.pid}.tmp`
  const result = spawnSync('swiftc', [
    '-O', source, '-o', output, '-framework', 'Foundation', '-framework', 'IOKit'
  ], {
    encoding: 'utf8'
  })
  if (result.status !== 0) {
    fs.rmSync(output, {force: true})
    throw new Error(result.stderr || 'Unable to compile simulator HID helper')
  }
  fs.chmodSync(output, 0o755)
  fs.renameSync(output, helper)
  return helper
}

class HidBridge {
  private proc: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private pending: Array<{resolve: () => void, reject: (error: Error) => void}> = []
  private chain = Promise.resolve()

  run(args: string[]) {
    const next = this.chain.then(() => this.send(args))
    this.chain = next.catch(() => undefined)
    return next
  }

  // Stops the helper once queued commands finish; the next command starts a fresh one.
  reset() {
    const next = this.chain.then(async() => {
      const proc = this.proc
      if (proc) {
        const exited = new Promise(resolve => proc.once('exit', resolve))
        proc.kill()
        await exited
      }
    })
    this.chain = next.catch(() => undefined)
    return next
  }

  private ensure() {
    if (this.proc && !this.proc.killed) {
      return this.proc
    }
    const proc = spawn(ensureHelper(), ['serve'], {stdio: ['pipe', 'pipe', 'pipe']})
    proc.stderr.resume()
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk
      let newline = this.buffer.indexOf('\n')
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline).trim()
        this.buffer = this.buffer.slice(newline + 1)
        const waiter = this.pending.shift()
        if (waiter) {
          if (line === 'ok') {
            waiter.resolve()
          }
          else {
            waiter.reject(new Error(line.replace(/^error\s*/, '') || 'Simulator input failed'))
          }
        }
        newline = this.buffer.indexOf('\n')
      }
    })
    proc.on('exit', () => {
      const waiters = this.pending.splice(0)
      for (const waiter of waiters) {
        waiter.reject(new Error('Simulator HID helper exited'))
      }
      if (this.proc === proc) {
        this.proc = null
      }
    })
    this.proc = proc
    return proc
  }

  private send(args: string[]) {
    const proc = this.ensure()
    return new Promise<void>((resolve, reject) => {
      this.pending.push({resolve, reject})
      proc.stdin.write(args.join(' ') + '\n', error => {
        if (error) {
          this.pending.pop()
          reject(error)
        }
      })
    })
  }
}

export const hid = new HidBridge()
