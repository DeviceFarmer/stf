import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {EventEmitter} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import sinon from 'sinon'
import type {SessionGate} from '../../lib/types/device-plugins.js'
import cleanupPlugin, {cleanupTimings} from '../../lib/units/device/plugins/cleanup.js'
import gatePlugin from '../../lib/units/device/plugins/session-gate.js'
import {
  ADB_ROOT_COMMAND, PS_COMMAND, PS_LABEL_COMMAND, UNROOT_COMMAND
} from '../../lib/units/device/plugins/util/leftovers.js'
import {
  DEVICE_STATE_COMMAND
, READ_SESSION_COMMAND
, REMOVE_SESSION_COMMAND
, REPLACE_SESSION_COMMAND
, parseSession
, sessionPath
, type SessionMessage
, type SessionRecord
} from '../../lib/units/device/plugins/util/session-record.js'
import {READ_SETTINGS_COMMAND} from '../../lib/units/device/plugins/util/device-settings.js'
import lifecycle from '../../lib/util/lifecycle.js'
import wire from '../../lib/wire/index.js'

const TMP = '/data/local/tmp'
const BOOT = '9bf2f774-2b10-4c3c-8410-97fddcba9ef4'
const NEXT_BOOT = 'ebb4cf75-8abf-4cef-9d96-d5345fe4514d'
const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i++) {
    await wait(5)
  }
  assert.ok(condition())
}

// A session that was cut off, on a device it left an app, a file and a process on
function setup() {
  const device = {
    boot: BOOT, name: 'fixture', prop: '', uid: 2000, unrootWorks: true, readable: true
  , silent: false
  , packages: ['com.android.settings', 'com.left']
  , files: [`${TMP}/minitouch`, `${TMP}/left`]
  , pids: [518, 700]
  , proxy: 'null', proxyWorks: true, size: ''
  , reverses: ['tcp:1']
  , events: [] as string[]
    // The copy of the session
  , copy: null as string | null
  , pushed: null as string | null
  }
  const provider = {
    record: {
      device: 'fixture\nserial', bootId: BOOT, owner: 'a@example.test'
    , packages: ['com.android.settings'], pids: [518], tmpEntries: [`${TMP}/minitouch`]
    , rootByDefault: false, cleaned: false, unroots: 0, unavailable: false
    , restorableUntil: null, settings: null
    } as SessionRecord | null
  }
  const run = (cmd: string) => {
    if (cmd === DEVICE_STATE_COMMAND) {
      return `${device.name}\nserial\nboot:${device.boot}\n`
    }
    if (cmd === READ_SESSION_COMMAND) {
      return `${device.copy ?? ''}\n--\n`
    }
    if (cmd === REPLACE_SESSION_COMMAND) {
      Object.assign(device, {copy: device.pushed, pushed: null})
      return 'ok\n'
    }
    if (cmd === REMOVE_SESSION_COMMAND) {
      Object.assign(device, {copy: null, pushed: null})
      return 'ok\n'
    }
    if (cmd === ADB_ROOT_COMMAND) {
      if (!device.readable) {
        throw new Error('no answer')
      }
      return device.silent ? '' : `${device.prop}\n${device.uid}\n`
    }
    if (cmd === UNROOT_COMMAND) {
      device.events.push('unroot')
      if (device.unrootWorks) {
        Object.assign(device, {prop: '0', uid: 2000})
      }
      return ''
    }
    if (cmd === PS_COMMAND || cmd === PS_LABEL_COMMAND) {
      const label = cmd === PS_LABEL_COMMAND
      return [label ? 'PID PPID USER LABEL NAME' : 'PID PPID USER NAME', ...device.pids.map((pid) =>
        `${pid} 1 shell ${label ? 'u:r:shell:s0 ' : ''}${pid === 518 ? 'adbd' : 'sh'}`)].join('\n')
    }
    if (cmd === READ_SETTINGS_COMMAND) {
      return `http_proxy=${device.proxy}\nPhysical size: 1080x2400\n` +
        (device.size && `Override size: ${device.size}\n`)
    }
    if (cmd === 'wm size reset') {
      device.size = ''
    }
    if (cmd.startsWith('settings put global http_proxy ') && device.proxyWorks) {
      device.proxy = cmd.split("'")[1]!
    }
    if (cmd.startsWith('kill ')) {
      device.pids = device.pids.filter((pid) => !cmd.includes(String(pid)))
    }
    if (cmd.startsWith('rm -rf')) {
      device.files = device.files.filter((file) => !cmd.includes(file))
    }
    return ''
  }
  const adb = {
    shell: async(_serial: string, cmd: string) => Readable.from([Buffer.from(run(cmd))])
  , util: {readAll: async(stream: Readable) => Buffer.concat(await stream.toArray())}
  , push: async(_serial: string, content: Readable, target: string) => {
      assert.equal(target, `${sessionPath}.tmp`)
      const transfer = Object.assign(new EventEmitter(), {cancel: () => {}})
      assert.equal(content.readableObjectMode, false)
      const chunks = await content.toArray()
      setTimeout(() => {
        if (context.pushFails) {
          transfer.emit('error', new Error('No space left on device'))
          return
        }
        device.pushed = Buffer.concat(chunks).toString()
        transfer.emit('end')
      }, 5)
      return transfer
    }
  , openLocal: async(_serial: string, service: string) => {
      device.reverses = device.reverses.filter((remote) =>
        service !== `reverse:killforward:${remote}`)
      return Readable.from([Buffer.from(service === 'reverse:list-forward' ?
        device.reverses.map((remote) => `0016host-1 ${remote} tcp:5\n`).join('') : 'OKAY')])
    }
  , readdir: async() => device.files.map((file) => ({name: file.slice(TMP.length + 1)}))
  , getPackages: async() => device.packages.slice()
  , uninstall: async(_serial: string, pkg: string) => {
      await context.beforeUninstall()
      device.packages = device.packages.filter((other) => other !== pkg)
      return true
    }
  }

  // Loads the plugins the way a new worker does
  async function connect(
    beforeCleanup: (gate: SessionGate) => void = () => {}, cleanupRestoreSettings = false
  ) {
    const options = {
      serial: 'fixture', cleanup: true, cleanupFolder: [], screenReset: true
    , cleanupDisableBluetooth: false, cleanupBluetoothBonds: false, cleanupRestoreSettings
    }
    const gate = await gatePlugin.invoke(options, adb) as SessionGate
    beforeCleanup(gate)
    const beforeJoin: Array<(...args: unknown[]) => Promise<void>> = []
    const beforeLeave: Array<(owner: unknown, signal: AbortSignal) => Promise<void>> = []
    const statuses: number[] = []
    const router = new EventEmitter()
    const group = Object.assign(new EventEmitter(), {
      beforeJoin: (handler: typeof beforeJoin[number]) => beforeJoin.push(handler)
    , beforeLeave: (handler: typeof beforeLeave[number]) => beforeLeave.push(handler)
    , get: () => Promise.reject(new Error('No group'))
    , restoreRotation: async() => {
        device.events.push('rotation')
      }
    , join: async(email: string, restored = false) => {
        if (!gate.admit(email, restored)) {
          return false
        }
        try {
          for (const handler of beforeJoin) {
            await handler(null, true, {owner: {email}, restored})
          }
        }
        catch (err) {
          gate.settle(false)
          throw err
        }
        gate.settle(true)
        group.emit('join', {email})
        return true
      }
    , leave: async() => {
        for (const handler of beforeLeave) {
          await handler({}, new AbortController().signal)
        }
        group.emit('leave', {})
      }
    })
    await cleanupPlugin.invoke(options, adb, {pkg: 'stf'}, group
    , {pressKey: (key: string) => device.events.push(key), setClipboard: async() => {}
      , getRingerMode: () => Promise.reject(new Error('No answer'))}
    , {stop: async() => {}}, {running: () => []}, gate, router, {
        send: ([, message]: [unknown, Buffer]) => {
          const envelope = wire.Envelope.decode(message)
          assert.equal(envelope.type, wire.DeviceStatusMessage.$code)
          statuses.push(wire.DeviceStatusMessage.decode(envelope.message).status)
        }
      })
    gate.announce()
    return {gate, group, statuses, router}
  }
  const context = {
    adb, device, provider, connect, beforeUninstall: () => Promise.resolve(), pushFails: false
  }
  return context
}

describe('a session that was cut off', () => {
  const defaults = {...cleanupTimings}
  const send = process.send
  let context: ReturnType<typeof setup>

  beforeEach(() => {
    Object.assign(cleanupTimings, {
      orphanSettleMs: 0, restoreSettleMs: 5, restoreWaitMs: 40, probeWaitMs: 20
    , unrootWaitMs: 10, holdCheckMs: 10
    })
    context = setup()
    process.send = (message: SessionMessage) => {
      if (message.type === 'get session') {
        const record = structuredClone(context.provider.record)
        setImmediate(() => process.emit('message', {type: 'session', record}, undefined))
      }
      else if (message.type === 'set session') {
        context.provider.record = structuredClone(message.record)
      }
      return true
    }
  })
  afterEach(() => {
    Object.assign(cleanupTimings, defaults)
    if (send) {
      process.send = send
    }
    else {
      delete process.send
    }
  })

  function assertClean() {
    assert.deepEqual(context.device.packages, ['com.android.settings'])
    assert.deepEqual(context.device.files, [`${TMP}/minitouch`])
  }

  it('is cleaned up before somebody else gets the device', async() => {
    const {gate, group, statuses} = await context.connect()
    assert.equal(await group.join('b@example.test'), false)
    assert.equal(await group.join('b@example.test', true), false, 'not the owner')
    await until(() => gate.state === 'open')
    assertClean()
    assert.deepEqual(context.device.pids, [518])
    assert.deepEqual(context.device.events, ['home', 'rotation'])
    assert.deepEqual(statuses, [wire.DeviceStatus.CONNECTING, wire.DeviceStatus.ONLINE])
    assert.equal(context.provider.record, null)
    assert.equal(await group.join('b@example.test'), true)
    assert.equal(context.provider.record!.owner, 'b@example.test')
  })

  it('gets the settings from before it put back, also when it was given back', async() => {
    for (const restored of [false, true]) {
      const next = setup()
      context = next
      next.provider.record!.settings = {proxy: ':0'}
      next.device.proxy = '1.2.3.4:80'
      const {gate, group} = await next.connect(() => {}, true)
      if (restored) {
        assert.equal(await group.join('a@example.test', true), true)
        assert.equal(next.device.proxy, '1.2.3.4:80')
        await group.leave()
      }
      await until(() => gate.state === 'open' && !gate.record)
      assert.equal(next.device.proxy, ':0')
    }
  })

  it('starts the worker again when its screen size was put back after the start', async() => {
    const fatal = sinon.stub(lifecycle, 'fatal')
    cleanupTimings.refusalMs = 5
    try {
      for (const restored of [false, true]) {
        const next = setup()
        context = next
        fatal.resetHistory()
        next.provider.record!.settings = {size: 'reset'}
        next.device.size = '720x1280'
        // Of two tries only the first finds another size
        let tries = 0
        next.adb.getPackages = async() => {
          return !restored && !tries++ ? [] : next.device.packages.slice()
        }
        const {gate, group} = await next.connect(() => {}, true)
        if (restored) {
          assert.equal(await group.join('a@example.test', true), true)
          await group.leave()
        }
        await until(() => fatal.called)
        assert.equal(gate.state, 'closed')
        assert.equal(next.device.size, '')
        assert.equal(next.provider.record!.cleaned, true)
        const worker = await next.connect(() => {}, true)
        await until(() => worker.gate.state === 'open')
        assert.equal(next.provider.record, null)
        // It started with the right size, whatever its sessions do
        await worker.group.join('b@example.test')
        next.device.size = '720x1280'
        await worker.group.leave()
        await wait(20)
        assert.equal(next.device.size, '')
        assert.equal(fatal.callCount, 1)
      }
    }
    finally {
      fatal.restore()
    }
  })

  it('does not take a setting that could not be put back for the one of the device', async() => {
    context.provider.record = null
    const {gate, group} = await context.connect(() => {}, true)
    await group.join('a@example.test')
    // With root left, so that the next worker takes over
    Object.assign(context.device, {
      proxy: '1.2.3.4:80', proxyWorks: false, prop: '1', uid: 0, unrootWorks: false
    })
    await group.leave()
    await until(() => Boolean(context.provider.record?.cleaned))
    const left = structuredClone(context.provider.record as SessionRecord | null)
    assert.deepEqual(left!.settings, {proxy: ':0'})
    Object.assign(context.device, {prop: '0', uid: 2000})
    // The first worker still runs here, and must not clear the record of the next one
    await until(() => gate.state === 'open')
    context.provider.record = left
    const next = await context.connect(() => {}, true)
    await until(() => next.gate.state === 'open')
    await next.group.join('b@example.test')
    assert.equal(context.provider.record!.settings!.proxy, ':0')
    context.device.proxyWorks = true
    await next.group.leave()
    assert.equal(context.device.proxy, ':0')
  })

  it('saves the settings for the cleanup only with --cleanup-restore-settings', async() => {
    for (const option of [true, false]) {
      const next = setup()
      context = next
      next.provider.record = null
      next.device.proxy = '192.0.2.1:3128'
      const {group} = await next.connect(() => {}, option)
      await group.join('a@example.test')
      const settings = option ? {proxy: '192.0.2.1:3128', size: 'reset'} : null
      assert.deepEqual(next.provider.record!.settings, settings)
      assert.deepEqual(parseSession(`${next.device.copy}\n--\n`)!.settings, settings)
      next.device.proxy = '1.2.3.4:80'
      await group.leave()
      assert.equal(next.device.proxy, option ? '192.0.2.1:3128' : '1.2.3.4:80')
    }
  })

  it('goes on when it is given back, and is cleaned up at its end', async() => {
    const {group, statuses} = await context.connect()
    assert.equal(await group.join('a@example.test', true), true)
    await wait(80)
    assert.ok(context.device.packages.includes('com.left'))
    assert.deepEqual(context.device.events, [])
    assert.deepEqual(context.device.reverses, [], 'they lead to the worker that is gone')
    assert.deepEqual(statuses, [])
    await group.leave()
    assertClean()
    assert.deepEqual(context.device.pids, [518])
    assert.equal(context.provider.record, null)
  })

  it('goes on when it is given back before the cleanup plugin is loaded', async() => {
    const {gate, group, statuses} = await context.connect((early) => {
      assert.equal(early.admit('b@example.test', false), false)
      assert.equal(early.admit('a@example.test', true), true)
      early.settle(true)
    })
    await wait(80)
    assert.equal(gate.state, 'open')
    assert.deepEqual(statuses, [])
    assert.ok(context.device.packages.includes('com.left'))
    await group.leave()
    assertClean()
  })

  it('is not given back after its release began', async() => {
    const first = await context.connect()
    await first.group.join('a@example.test', true)
    let finish = () => {}
    let started = false
    context.beforeUninstall = () => {
      started = true
      return new Promise((resolve) => {
        finish = resolve
      })
    }
    const release = first.group.leave()
    await until(() => started)

    context.beforeUninstall = () => Promise.resolve()
    const {gate, group} = await context.connect()
    assert.equal(await group.join('a@example.test', true), false)
    await until(() => gate.state === 'open')
    assertClean()
    finish()
    await release
  })

  it('is not given back when it was cut off for too long', async() => {
    context.provider.record!.restorableUntil = Date.now() - 1
    const {gate, group} = await context.connect()
    assert.equal(await group.join('a@example.test', true), false)
    await until(() => gate.state === 'open')
    assertClean()
  })

  it('can be cut off again after it was given back', async() => {
    context.provider.record!.restorableUntil = Date.now() + 60000
    const {group} = await context.connect()
    assert.equal(await group.join('a@example.test', true), true)
    assert.equal(context.provider.record!.restorableUntil, null)
  })

  it('is reported as available again when it is given back late', async() => {
    const {group, statuses} = await context.connect()
    await until(() => statuses.length === 1)
    assert.equal(await group.join('a@example.test', true), true)
    assert.deepEqual(statuses, [wire.DeviceStatus.CONNECTING, wire.DeviceStatus.ONLINE])
  })

  it('is not reported as available while it is cleaned up after it could not be given back',
    async() => {
      const {gate, group, statuses} = await context.connect()
      await until(() => statuses.length === 1)
      group.beforeJoin(() => Promise.reject(new Error('Not now')))
      await assert.rejects(group.join('a@example.test', true))
      await until(() => gate.state === 'open' && statuses.length === 4)
      const {CONNECTING, ONLINE} = wire.DeviceStatus
      assert.deepEqual(statuses, [CONNECTING, ONLINE, CONNECTING, ONLINE])
    })

  async function reportedByNextWorker(restored: boolean) {
    Object.assign(context.provider.record!, {unavailable: true, cleaned: !restored})
    const {gate, statuses} = await context.connect((early) => {
      if (restored) {
        early.admit('a@example.test', true)
        early.settle(true)
      }
    })
    await until(() => gate.state === 'open' && statuses.length > 0)
    return statuses
  }

  it('is reported as available again by the next worker', async() => {
    assert.deepEqual(await reportedByNextWorker(false), [wire.DeviceStatus.ONLINE])
  })

  it('is reported as available again when the next worker gives it back', async() => {
    assert.deepEqual(await reportedByNextWorker(true), [wire.DeviceStatus.ONLINE])
  })

  it('takes new processes as the baseline after a reboot', async() => {
    Object.assign(context.device, {boot: NEXT_BOOT, pids: [518, 700]})
    const {group} = await context.connect()
    assert.deepEqual(context.provider.record!.pids, [518, 700])
    assert.equal(context.provider.record!.bootId, NEXT_BOOT)
    await group.join('a@example.test', true)
    context.device.pids.push(900)
    await group.leave()
    assert.deepEqual(context.device.pids, [518, 700])
    assertClean()
  })

  it('is forgotten when another device has the serial', async() => {
    context.device.name = 'other'
    const {gate} = await context.connect()
    assert.equal(gate.state, 'open')
    assert.equal(context.provider.record, null)
    assert.ok(context.device.packages.includes('com.left'))
  })

  it('loses root, also when service.adb.root was changed', async() => {
    Object.assign(context.device, {prop: '0', uid: 0})
    const {gate} = await context.connect()
    await until(() => gate.state === 'open')
    assertClean()
    assert.deepEqual(context.device.events, ['home', 'rotation', 'unroot'])
  })

  it('is not given back or cleaned up again by the worker after that', async() => {
    Object.assign(context.device, {prop: '1', uid: 0, unrootWorks: false})
    const first = await context.connect()
    await until(() => context.device.events.includes('unroot'))
    // adbd restarted
    Object.assign(context.device, {prop: '0', uid: 2000})
    context.device.events.length = 0
    const {gate, group} = await context.connect((early) => {
      assert.equal(early.admit('a@example.test', true), false)
    })
    await until(() => gate.state === 'open' && first.gate.state === 'open')
    assert.deepEqual(context.device.events, [])
    assert.equal(await group.join('b@example.test'), true)
  })

  it('holds the device back while adbd stays root', async() => {
    Object.assign(context.device, {prop: '1', uid: 0, unrootWorks: false})
    const {gate, group, statuses} = await context.connect()
    await wait(300)
    assert.equal(context.device.events.filter((event) => event === 'unroot').length, 3)
    assert.equal(gate.state, 'closed')
    assert.equal(await group.join('b@example.test'), false)
    assert.ok(statuses.every((status) => status === wire.DeviceStatus.CONNECTING))
    assert.equal(context.provider.record!.unroots, 3)
    assert.equal(context.provider.record!.unavailable, true)
    Object.assign(context.device, {prop: '', uid: 2000})
    await until(() => gate.state === 'open')
    assert.equal(statuses.at(-1), wire.DeviceStatus.ONLINE)
  })

  it('does not take an empty answer for a device without root', async() => {
    Object.assign(context.device, {prop: '1', uid: 0, unrootWorks: false})
    const {gate} = await context.connect()
    context.device.silent = true
    await wait(150)
    assert.equal(gate.state, 'closed')
    context.device.silent = false
    Object.assign(context.device, {prop: '', uid: 2000})
    await until(() => gate.state === 'open')
  })

  it('holds the device back while it is unknown whether adbd is root', async() => {
    const {gate} = await context.connect()
    context.device.readable = false
    await wait(100)
    assert.equal(gate.state, 'closed')
    context.device.readable = true
    await until(() => gate.state === 'open')
  })

  it('leaves root behind, but nothing is known about it', async() => {
    context.provider.record = null
    Object.assign(context.device, {prop: '1', uid: 0})
    const {gate, group} = await context.connect()
    assert.equal(await group.join('b@example.test'), false)
    await until(() => gate.state === 'open')
    assert.deepEqual(context.device.events, ['unroot'])
    assert.ok(context.device.packages.includes('com.left'))
  })

  it('is cleaned up again if that takes too long', async() => {
    cleanupTimings.timeoutMs = 100
    let attempts = 0
    context.beforeUninstall = () => ++attempts === 1 ? new Promise(() => {}) : Promise.resolve()
    const {gate} = await context.connect()
    await until(() => gate.state === 'open')
    assert.equal(attempts, 2)
    assertClean()
  })

  it('leaves the rest of an incomplete release to the next worker', async() => {
    context.provider.record = null
    context.device.packages = ['com.android.settings']
    context.device.files = [`${TMP}/minitouch`]
    const {gate, group} = await context.connect()
    await group.join('b@example.test')
    context.device.packages.push('com.left')
    cleanupTimings.timeoutMs = 100
    context.beforeUninstall = () => new Promise(() => {})
    await group.leave()
    assert.equal(gate.state, 'open')
    assert.equal(context.provider.record!.owner, 'b@example.test')

    context.beforeUninstall = () => Promise.resolve()
    const next = await context.connect()
    await until(() => next.gate.state === 'open')
    assertClean()
  })

  it('leaves the rest to the next worker when the device goes away during a release', async() => {
    context.provider.record = null
    context.device.packages = ['com.android.settings']
    const {gate, group} = await context.connect()
    await group.join('b@example.test')
    context.device.packages.push('com.left')
    context.beforeUninstall = () => {
      context.device.readable = false
      return Promise.reject(new Error('device offline'))
    }
    await group.leave()
    assert.equal(context.provider.record!.cleaned, false)

    // The same if it answers again before the worker ends
    context.device.readable = true
    await wait(30)
    assert.equal(gate.state, 'open')
    assert.equal(context.provider.record!.cleaned, false)
  })

  it('does not start when the device does not answer', async() => {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    try {
      const starting = assert.rejects(gatePlugin.invoke({serial: 'fixture', cleanup: true}, {
        shell: () => new Promise(() => {}), util: {readAll: () => {}}
      }), {name: 'TimeoutError'})
      await new Promise((resolve) => setImmediate(resolve))
      await clock.tickAsync(10000)
      await starting
    }
    finally {
      clock.restore()
    }
  })

  it('waits for the probe before it counts down', async() => {
    cleanupTimings.probeWaitMs = 100
    const {gate, router} = await context.connect()
    await wait(60)
    assert.equal(gate.state, 'waiting')
    router.emit(wire.ProbeMessage as unknown as string)
    await until(() => gate.state === 'open')
  })

  describe('together with its provider', () => {
    it('is not reported as available before it is cleaned up', async() => {
      await crash()
      const {gate, statuses} = await context.connect()
      assert.deepEqual(statuses, [wire.DeviceStatus.CONNECTING])
      await until(() => gate.state === 'open')
      assert.equal(statuses.at(-1), wire.DeviceStatus.ONLINE)
    })

    it('still loses root that was left after its cleanup', async() => {
      await crash()
      context.device.copy = JSON.stringify({...JSON.parse(context.device.copy!), cleaned: true})
      Object.assign(context.device, {prop: '0', uid: 0})
      const {gate, group} = await context.connect()
      assert.equal(await group.join('a@example.test', true), false)
      await until(() => gate.state === 'open')
      assert.deepEqual(context.device.events, ['unroot'])
      await until(() => context.device.copy === null)
    })

    it('is cleaned up if the provider only knows another device with that serial', async() => {
      await crash()
      context.provider.record = {
        ...parseSession(`${context.device.copy}\n--\n`)!, device: 'other', owner: 'c@example.test'
      }
      const {gate} = await context.connect()
      assert.equal(gate.record!.owner, 'a@example.test')
      await until(() => gate.state === 'open')
      assertClean()
    })

    // A session of a@example.test that left an app and a file, and nobody but the device knows it
    async function crash() {
      context.provider.record = null
      Object.assign(context.device, {
        packages: ['com.android.settings'], files: [`${TMP}/minitouch`], pids: [518]
      })
      const {group} = await context.connect()
      await group.join('a@example.test')
      context.device.packages.push('com.left')
      context.device.files.push(`${TMP}/left`)
      context.device.pids.push(700)
      context.provider.record = null
    }

    it('is cleaned up before somebody else gets the device', async() => {
      await crash()
      const {gate, group} = await context.connect()
      assert.equal(context.provider.record!.owner, 'a@example.test', 'the provider knows it again')
      assert.equal(await group.join('b@example.test'), false)
      await until(() => gate.state === 'open')
      assertClean()
      assert.deepEqual(context.device.pids, [518])
      await until(() => context.device.copy === null)
      assert.equal(await group.join('b@example.test'), true)
    })

    it('goes on when it is given back, and is cleaned up at its end', async() => {
      await crash()
      const {group} = await context.connect()
      assert.equal(await group.join('a@example.test', true), true)
      await wait(80)
      assert.ok(context.device.packages.includes('com.left'))
      await group.leave()
      assertClean()
    })

    it('is not given back after its release began', async() => {
      await crash()
      const {gate, group} = await context.connect()
      await group.join('a@example.test', true)
      context.beforeUninstall = () => new Promise(() => {})
      group.leave()
      await until(() => context.device.copy!.includes('"restorableUntil":0'))
      context.provider.record = null
      context.beforeUninstall = () => Promise.resolve()
      const next = await context.connect()
      assert.equal(await next.group.join('a@example.test', true), false)
      await until(() => next.gate.state === 'open')
      assertClean()
      assert.equal(gate.state, 'open')
    })

    it('stays if its copy is damaged, and the next one is cleaned up again', async() => {
      await crash()
      context.device.copy = context.device.copy!.slice(0, -20)
      const {gate, group} = await context.connect()
      assert.equal(gate.state, 'open')
      assert.ok(context.device.packages.includes('com.left'))
      await group.join('b@example.test')
      assert.equal(parseSession(`${context.device.copy}\n--\n`)!.owner, 'b@example.test')
    })

    it('is not cleaned up with --no-cleanup, nor when the cleanup is on again', async() => {
      await crash()
      await gatePlugin.invoke({serial: 'fixture', cleanup: false}, context.adb)
      assert.equal(context.device.copy, null)
      const {gate} = await context.connect()
      assert.equal(gate.state, 'open')
      assert.ok(context.device.packages.includes('com.left'))
    })

    it('does not replace what the provider knows', async() => {
      await crash()
      context.provider.record = {
        ...parseSession(`${context.device.copy}\n--\n`)!, owner: 'c@example.test'
      }
      const {gate} = await context.connect()
      assert.equal(gate.record!.owner, 'c@example.test')
      await until(() => gate.state === 'open')
    })
  })

  it('has its copy on the device before it begins, and none after its end', async() => {
    context.provider.record = null
    const {group} = await context.connect()
    await group.join('b@example.test')
    assert.equal(parseSession(`${context.device.copy}\n--\n`)!.owner, 'b@example.test')
    // The next one must not lose its copy to the removal of this one
    await group.leave()
    await group.join('c@example.test')
    await wait(30)
    assert.equal(parseSession(`${context.device.copy}\n--\n`)!.owner, 'c@example.test')
    await group.leave()
    await until(() => context.device.copy === null)
  })

  it('begins without a copy if that cannot be written', async() => {
    context.provider.record = null
    context.pushFails = true
    const {group} = await context.connect()
    assert.equal(await group.join('b@example.test'), true)
    assert.equal(context.device.copy, null)
    assert.equal(context.provider.record!.owner, 'b@example.test')
  })

  // It starts dozens of processes, which can take seconds on a busy machine
  it('has a copy that a user cannot turn into something else for good', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-session-'))
    const file = path.join(dir, 'session')
    const sh = (cmd: string) => execFileSync('sh', ['-c', cmd.replaceAll(sessionPath, file)]
    , {encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore']})
    try {
      assert.equal(parseSession(sh(READ_SESSION_COMMAND)), null)
      fs.mkdirSync(file)
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(context.provider.record))
      assert.equal(sh(REPLACE_SESSION_COMMAND), 'ok\n')
      assert.equal(fs.statSync(file).mode & 0o777, 0o600)
      assert.deepEqual(parseSession(sh(READ_SESSION_COMMAND)), context.provider.record)
      for (const cmd of ['mkdir', 'mkfifo', 'ln -s /dev/zero', 'ln -s /nowhere']) {
        assert.equal(sh(REMOVE_SESSION_COMMAND), 'ok\n')
        sh(`${cmd} ${sessionPath}`)
        assert.throws(() => parseSession(sh(READ_SESSION_COMMAND)), /damaged/, cmd)
      }
      assert.equal(sh(REMOVE_SESSION_COMMAND), 'ok\n')
      assert.deepEqual(fs.readdirSync(dir), [])
    }
    finally {
      fs.rmSync(dir, {recursive: true, force: true})
    }
  }).timeout(60000)

  it('has a copy that is only used when it is complete', () => {
    const record = context.provider.record!
    const parse = (value: object) => parseSession(`${JSON.stringify(value)}\r\n--\r\n`)
    assert.deepEqual(parse({...record, unroots: 2, unavailable: true}), record)
    assert.equal(parseSession('\r\n--\r\n'), null)
    assert.throws(() => parseSession(JSON.stringify(record)), /Unable to read/)
    for (const broken of [
      {packages: []}, {packages: [1]}, {packages: null}, {pids: ['1']}, {tmpEntries: 'a'}
    , {owner: null}, {restorableUntil: 'later'}, {rootByDefault: undefined}
    , {cleaned: undefined}
    ]) {
      assert.throws(() => parse({...record, ...broken}), /damaged/, JSON.stringify(broken))
    }
  })
})
