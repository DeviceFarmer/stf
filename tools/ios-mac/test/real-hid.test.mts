import assert from 'node:assert/strict'
import type {ChildProcessWithoutNullStreams} from 'node:child_process'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {it, type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {realHid} from '../real-hid.mts'
import {MacIosRuntime} from '../runtime.mts'

function helper(reply: (op: string) => string | undefined) {
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const signals: NodeJS.Signals[] = []
  stdin.on('data', (chunk: Buffer) => {
    const line = reply(JSON.parse(chunk.toString()).op)
    if (line) {
      stdout.write(line + '\n')
    }
  })
  const proc = Object.assign(new EventEmitter(), {
    stdin, stdout, stderr: new PassThrough(), kill: (signal: NodeJS.Signals) => signals.push(signal)
  }) as unknown as ChildProcessWithoutNullStreams
  function launch() {
    queueMicrotask(() => stdout.write('ready\n'))
    return proc
  }
  return {proc, signals, launch}
}

function fixture(t: TestContext, reply: (op: string) => string | undefined) {
  const runtime = new MacIosRuntime('test-device', 'real')
  const hid = helper(reply)
  t.mock.method(realHid, 'launch', hid.launch)
  t.after(() => runtime.close())
  Object.assign(runtime, {
    readInfo: async() => ({})
  , readLockState: async() => false
  , screenshot: async() => Buffer.alloc(24)
  })
  return {runtime, hid}
}

for (const stalled of ['ping', 'battery', 'display']) {
  it('stops a helper that answers ready but stalls on ' + stalled, async t => {
    t.mock.timers.enable({apis: ['setTimeout']})
    const {runtime, hid} = fixture(t, op => op === stalled ? undefined : 'ok {}')
    if (stalled === 'display') {
      // A screenshot can finish while the display request is still in the queue.
      runtime.screenshot = async() => {
        void realHid.run({op: 'display'}).catch(() => undefined)
        return Buffer.alloc(24)
      }
    }
    const failed = assert.rejects(runtime.prepare(), /Timed out preparing CoreDevice HID/)
    await setImmediate()
    t.mock.timers.tick(60000)
    await failed
    assert.equal(runtime.state, 'unavailable')
    assert.deepEqual(hid.signals, ['SIGKILL'])
  })
}

it('allows missing battery telemetry when input still works', async t => {
  const {runtime} = fixture(t, op => op === 'battery' ? 'error not available' : 'ok')
  await runtime.prepare()
  assert.equal(runtime.state, 'ready')
  assert.equal(runtime.battery, null)
})

it('checks input after a successful screenshot before declaring the device ready', async t => {
  let screenshot = false
  const {runtime, hid} = fixture(t, op => {
    if (op === 'battery') {
      return 'error not available'
    }
    return screenshot ? 'error input disconnected' : 'ok'
  })
  runtime.screenshot = async() => {
    screenshot = true
    return Buffer.alloc(24)
  }
  await assert.rejects(runtime.prepare(), /input disconnected/)
  assert.equal(runtime.state, 'unavailable')
  assert.deepEqual(hid.signals, ['SIGTERM'])
})

it('discards queued commands and late replies from a stopped helper', async t => {
  const old = helper(op => op === 'ping' ? 'ok' : undefined)
  const fresh = helper(() => undefined)
  t.mock.method(realHid, 'launch', fresh.launch).mock.mockImplementationOnce(old.launch)
  t.after(() => realHid.stop())
  await realHid.start('test-device')
  const pending = assert.rejects(realHid.run({op: 'display'}), /not running/)
  const queued = assert.rejects(realHid.run({op: 'button'}), /not running/)
  await setImmediate()
  realHid.stop()
  const late = assert.rejects(realHid.run({op: 'display'}), /not running/)
  const restarted = realHid.start('test-device')
  await Promise.all([pending, queued, late])
  await setImmediate()
  old.proc.stdout.push('error stale response\n')
  old.proc.emit('exit')
  fresh.proc.stdout.push('ok\n')
  await restarted
})
