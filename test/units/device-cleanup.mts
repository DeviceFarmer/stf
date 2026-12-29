import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import type {RunningInstall} from '../../lib/types/device-plugins.js'
import type {SessionRecord} from '../../lib/units/device/plugins/util/session-record.js'
import sinon from 'sinon'
import lifecycle from '../../lib/util/lifecycle.js'
import plugin, {cleanupTimings} from '../../lib/units/device/plugins/cleanup.js'
import {SCRCPY_SERVER_DEST} from '../../lib/units/device/resources/scrcpy.js'
import {
  ADB_ROOT_COMMAND
, PS_COMMAND
, PS_LABEL_COMMAND
, UNROOT_COMMAND
} from '../../lib/units/device/plugins/util/leftovers.js'

interface Proc {pid: number, ppid: number, user: string, name: string, label?: string}

const TMP = '/data/local/tmp'

function fakeDevice() {
  const device = {
    procs: [
      {pid: 1, ppid: 0, user: 'root', name: 'init'}
    , {pid: 518, ppid: 1, user: 'shell', name: 'adbd'}
    , {pid: 600, ppid: 518, user: 'shell', name: 'stf.agent'}
    ] as Proc[]
  , files: new Set([`${TMP}/minitouch`])
  , packages: ['com.android.settings']
  , psCalls: 0
  , readdirCalls: 0
  , psOutput: null as string | null
  , readdirGate: null as Promise<void> | null
    // An adb call that never gets an answer
  , stuck: null as 'ps' | 'readdir' | 'getPackages' | 'reverse' | null
  , events: [] as string[]
    // Processes that ignore SIGHUP, or null if that cannot be told
  , ignoring: [] as number[] | null
    // service.adb.root and the uid of adb shells
  , adbRoot: {prop: '', uid: 2000}
  }

  const answered = (call: typeof device.stuck) =>
    device.stuck === call ? new Promise<never>(() => {}) : Promise.resolve()
  const unquote = (arg: string) => arg.slice(1, -1).replace(/'\\''/g, "'")
  const run = async(cmd: string): Promise<string> => {
    if (cmd === PS_COMMAND) {
      await answered('ps')
      device.psCalls++
      device.events.push('ps')
      if (device.psOutput !== null) {
        return device.psOutput
      }
      return ['PID PPID USER NAME']
        .concat(device.procs.map((p) => `${p.pid} ${p.ppid} ${p.user} ${p.name}`))
        .join('\n') + '\n'
    }
    if (cmd === PS_LABEL_COMMAND) {
      device.events.push('ps -o LABEL')
      return ['PID PPID USER LABEL NAME']
        .concat(device.procs.map((p) =>
          `${p.pid} ${p.ppid} ${p.user} ${p.label ?? 'u:r:shell:s0'} ${p.name}`))
        .join('\n') + '\n'
    }
    if (cmd === ADB_ROOT_COMMAND) {
      return `${device.adbRoot.prop}\n${device.adbRoot.uid}\n`
    }
    if (cmd === UNROOT_COMMAND) {
      device.events.push('unroot')
      device.adbRoot = {prop: '0', uid: 2000}
      return ''
    }
    const ignored = /^for p in ([\d ]+); do .*SigIgn/.exec(cmd)
    if (ignored) {
      if (device.ignoring === null) {
        throw new Error('device offline')
      }
      return ignored[1]!.split(' ').map((pid) =>
        `${pid} 000000200000000${Number(device.ignoring!.includes(Number(pid)))}\n`).join('')
    }
    const kill = /^kill ([\d ]+) 2>/.exec(cmd)
    if (kill) {
      const pids = kill[1]!.split(' ').map(Number)
      device.events.push(`kill ${pids.join(' ')}`)
      device.procs = device.procs.filter((p) => !pids.includes(p.pid))
      return ''
    }
    const du = /^du -h ('.*')$/.exec(cmd)
    if (du) {
      return `4.0K\t${unquote(du[1]!)}\n`
    }
    const rm = /^rm -rf ('.*')$/.exec(cmd)
    if (rm) {
      device.files.delete(unquote(rm[1]!))
      return ''
    }
    throw new Error(`unexpected command ${cmd}`)
  }

  const adb = {
    shell: (_serial: string, cmd: string) =>
      run(cmd).then((out) => Readable.from([Buffer.from(out)]))
  , util: {
      readAll: async(stream: Readable) => {
        const chunks: Buffer[] = []
        for await (const chunk of stream) {
          chunks.push(chunk as Buffer)
        }
        return Buffer.concat(chunks)
      }
    }
  , readdir: async(_serial: string, folder: string) => {
      assert.equal(folder, TMP)
      device.readdirCalls++
      await answered('readdir')
      await device.readdirGate
      return Array.from(device.files, (file) => ({name: file.slice(TMP.length + 1)}))
    }
  , openLocal: async(_serial: string, service: string) => {
      await answered('reverse')
      if (service === 'reverse:list-forward') {
        const list = '0033host-1 tcp:1 tcp:5\nhost-1 localabstract:a b tcp:6\n'
        return Readable.from([Buffer.from(list)])
      }
      device.events.push(service)
      return Readable.from([Buffer.from('OKAY')])
    }
  , getPackages: async() => {
      await answered('getPackages')
      return device.packages.slice()
    }
  , uninstall: async(_serial: string, pkg: string) => {
      device.packages = device.packages.filter((p) => p !== pkg)
      return true
    }
  }
  return {device, adb}
}

type Device = ReturnType<typeof fakeDevice>['device']

// The group plugin's hooks, run the way it runs them: in order, and awaited.
function fakeGroup() {
  type Join = {owner: {email: string}, restored: boolean}
  const beforeJoin: Array<(signal: unknown, manual: boolean, join: Join) => PromiseLike<void>> = []
  const beforeLeave: Array<(owner: unknown, signal: AbortSignal) => PromiseLike<void>> = []
  // The group plugin emits leave once the release went out.
  return Object.assign(new EventEmitter(), {
    beforeJoin: (handler: typeof beforeJoin[number]) => beforeJoin.push(handler)
  , get: () => Promise.reject(new Error('No group'))
  , beforeLeave: (handler: (owner: unknown, signal: AbortSignal) => PromiseLike<void>) =>
      beforeLeave.push(handler)
  , join: async() => {
      for (const handler of beforeJoin) {
        await handler(null, true, {owner: {email: 'user@example.test'}, restored: false})
      }
    }
  , leave: async function(this: EventEmitter) {
      for (const handler of beforeLeave) {
        await handler({email: 'user@example.test'}, new AbortController().signal)
      }
      this.emit('leave', {email: 'user@example.test'})
    }
  })
}

function fakeGate() {
  return {
    state: 'open', record: null as SessionRecord | null, device: 'fixture', bootId: '1'
  , rootByDefault: false, announced: Promise.resolve()
  , save(record: SessionRecord | null) {
      this.record = record
    }
  }
}

const router = {on: () => {}}

async function start(
  onStop: (device: Device) => unknown = () => {}, stuck: Device['stuck'] = null
) {
  const {device, adb} = fakeDevice()
  device.stuck = stuck
  const group = fakeGroup()
  const gate = fakeGate()
  const connect = {
    stop: () => Promise.resolve().then(() => {
      device.events.push('bridge stopped')
      return onStop(device)
    })
  }
  await plugin.invoke({
    serial: 'fixture'
  , cleanup: true
  , cleanupFolder: []
  , cleanupDisableBluetooth: false
  , cleanupBluetoothBonds: false
  }, adb, {pkg: 'jp.co.cyberagent.stf'}, group, {setClipboard: async() => {}}, connect
  , {running: () => []}, gate, router, {send: () => {}})
  return {device, group, gate}
}

describe('device cleanup steps', () => {
  const defaults = {...cleanupTimings}
  beforeEach(() => {
    cleanupTimings.orphanSettleMs = 0
    cleanupTimings.unrootWaitMs = 20
  })
  afterEach(() => {
    Object.assign(cleanupTimings, defaults)
  })

  async function startAll(overrides: Record<string, unknown> = {}) {
    const {device, adb} = fakeDevice()
    const group = fakeGroup()
    const removed: string[] = []
    const folders: string[] = []
    const install = {running: (): RunningInstall[] => [], isRequested: (_pkg: string) => false}
    const service = {
      cleanBluetoothBonds: async() => {
        device.events.push('bonds removed')
      }
    , setClipboard: async(text: string) => {
        device.events.push(`clipboard "${text}"`)
      }
    , disableBluetooth: async(signal: AbortSignal) => {
        assert.equal(signal.aborted, false)
        device.events.push('bluetooth false')
      }
    , ...overrides
    }
    const loaded = await plugin.invoke({
      serial: 'fixture'
    , cleanup: true
    , cleanupFolder: ['/sdcard/a', '/sdcard/b']
    , cleanupDisableBluetooth: true
    , cleanupBluetoothBonds: true
    }, {
      ...adb
    , readdir: async(serial: string, folder: string) => {
        if (folder === TMP) {
          return adb.readdir(serial, folder)
        }
        folders.push(`${folder} begins`)
        await new Promise((resolve) => setTimeout(resolve, 2))
        folders.push(`${folder} ends`)
        return ['.', '..', 'x', 'y'].map((name) => ({name}))
      }
    , shell: async(serial: string, cmd: string) => {
        if (cmd.startsWith('rm -rf')) {
          removed.push(cmd.slice(7))
        }
        return adb.shell(serial, cmd)
      }
    , uninstall: async(serial: string, pkg: string) => {
        if (pkg === 'com.stubborn') {
          throw new Error('DELETE_FAILED_INTERNAL_ERROR')
        }
        return adb.uninstall(serial, pkg)
      }
    }, {pkg: 'jp.co.cyberagent.stf'}, group, service, {stop: async() => {}}, install
    , fakeGate(), router, {send: () => {}})
    return {device, group, removed, folders, loaded, install}
  }

  it('does every step, one folder after the other', async() => {
    const {device, group, removed, folders, loaded} = await startAll()
    assert.equal(typeof loaded.cleanFolders, 'function')
    await group.join()
    device.packages.push('com.left', 'com.stubborn', 'com.behind')
    await group.leave()
    assert.ok(!device.packages.includes('com.left'))
    assert.ok(!device.packages.includes('com.behind'))
    assert.deepEqual(removed, [
      "'/sdcard/a/x'", "'/sdcard/a/y'", "'/sdcard/b/x'", "'/sdcard/b/y'"
    ])
    assert.deepEqual(folders, [
      '/sdcard/a begins', '/sdcard/a ends', '/sdcard/b begins', '/sdcard/b ends'
    ])
    assert.deepEqual(device.events.filter((event) => /b(onds|luetooth|oard)/.test(event)), [
      'clipboard ""', 'bonds removed', 'bluetooth false'
    ])
  })

  it('removes reverse forwards, once the connection of the user has ended', async() => {
    const {device, group} = await start()
    const removal = [
      'reverse:forward:keep:tcp:5;tcp:5', 'reverse:killforward:tcp:1'
    , 'reverse:killforward:keep:tcp:5'
    , 'reverse:forward:keep:tcp:6;tcp:6', 'reverse:killforward:localabstract:a b'
    , 'reverse:killforward:keep:tcp:6'
    ]
    const reverses = () => device.events.filter((event) => event.startsWith('reverse:'))
    assert.deepEqual(reverses(), removal, 'when the worker starts')
    await group.join()
    device.events.length = 0
    await group.leave()
    assert.deepEqual(reverses(), removal)
    assert.ok(device.events.indexOf(removal[0]!) > device.events.indexOf('bridge stopped'))
  })

  it('goes on when the device does not remove reverse forwards', async() => {
    cleanupTimings.reversesMs = 5
    const {device, group} = await start()
    await group.join()
    device.stuck = 'reverse'
    device.packages.push('com.left')
    await group.leave()
    assert.ok(!device.packages.includes('com.left'))
  })

  it('goes on after a step that fails or throws', async() => {
    const {device, group, removed} = await startAll({
      cleanBluetoothBonds: () => Promise.reject(new Error('no Bluetooth'))
    , disableBluetooth: () => {
        throw new Error('not connected')
      }
    })
    await group.join()
    device.packages.push('com.left')
    await group.leave()
    assert.ok(!device.packages.includes('com.left'))
    assert.equal(removed.length, 4)
  })

  it('starts no further step once it runs out of time', async() => {
    const {device, group} = await startAll({
      cleanBluetoothBonds: async() => {
        device.events.push('bonds removed')
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
    })
    await group.join()
    cleanupTimings.timeoutMs = 20
    await group.leave()
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.ok(device.events.includes('bonds removed'))
    assert.ok(!device.events.includes('bluetooth false'))
  })

  describe('with an install still running', () => {
    async function release(over: Partial<RunningInstall> = {}, waitMs = 1000) {
      const context = await startAll()
      cleanupTimings.installWaitMs = waitMs
      let settle!: (installed: boolean) => void
      const running: RunningInstall = {
        pkg: 'com.late'
      , settled: new Promise<boolean>((resolve) => {
          settle = resolve
        })
      , ...over
      }
      await context.group.join()
      context.install.running = () => [running]
      const land = async() => {
        context.device.packages.push(running.pkg)
        settle(true)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      return {...context, land, settle}
    }

    it('waits for it, and removes the app', async() => {
      const {device, group, land} = await release()
      let released = false
      const leaving = group.leave().then(() => {
        released = true
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(released, false)
      await land()
      await leaving
      assert.deepEqual(device.packages, ['com.android.settings'])
    })

    it('goes on after a while, and removes the app once it is there', async() => {
      const {device, group, land} = await release({}, 5)
      await group.leave()
      assert.ok(device.events.includes('bluetooth false'))
      await land()
      assert.deepEqual(device.packages, ['com.android.settings'])
    })

    it('removes the app when the whole cleanup runs out of time', async() => {
      const {device, group, land} = await release()
      cleanupTimings.timeoutMs = 20
      await group.leave()
      await land()
      assert.deepEqual(device.packages, ['com.android.settings'])
    })

    it('removes the app when an earlier step uses up the time', async() => {
      const {device, group, land} = await release()
      cleanupTimings.orphanSettleMs = 40
      cleanupTimings.timeoutMs = 20
      await group.leave()
      await land()
      assert.deepEqual(device.packages, ['com.android.settings'])
    })

    it('keeps an app that was there before the session', async() => {
      const {device, group, land} = await release({pkg: 'com.android.settings'}, 5)
      await group.leave()
      await land()
      assert.ok(device.packages.includes('com.android.settings'))
    })

    it('leaves the app to a next owner who asked for it too', async() => {
      const {device, group, land, install} = await release({}, 5)
      await group.leave()
      install.isRequested = (pkg) => pkg === 'com.late'
      await land()
      assert.ok(device.packages.includes('com.late'))
    })

    it('uninstalls nothing when the install fails late', async() => {
      const {device, group, settle} = await release({}, 5)
      await group.leave()
      device.packages.push('com.late')
      settle(false)
      await new Promise((resolve) => setTimeout(resolve, 5))
      assert.ok(device.packages.includes('com.late'))
    })

    it('waits for the same install only once', async() => {
      const {group} = await release({}, 40)
      await group.leave()
      await group.join()
      const from = Date.now()
      await group.leave()
      assert.ok(Date.now() - from < 35)
    })
  })
})

describe('device cleanup plugin', () => {
  const defaults = {...cleanupTimings}
  beforeEach(() => {
    cleanupTimings.orphanSettleMs = 0
    cleanupTimings.unrootWaitMs = 20
  })
  afterEach(() => {
    Object.assign(cleanupTimings, defaults)
  })

  it('kills what a session left running and removes its new files', async() => {
    const {device, group} = await start()
    await group.join()

    device.procs.push(
      {pid: 700, ppid: 1, user: 'shell', name: 'app_process'}
    , {pid: 701, ppid: 700, user: 'shell', name: 'sh'}
    , {pid: 702, ppid: 518, user: 'shell', name: 'minicap'}
    , {pid: 703, ppid: 1, user: 'root', name: 'vold'}
    )
    device.files.add(`${TMP}/mobilecli.dex`)
    device.files.add(`${TMP}/it's $(here)`)
    device.files.add(SCRCPY_SERVER_DEST)
    device.packages.push('com.example.installed')

    await group.leave()

    assert.deepEqual(device.procs.map((p) => p.pid), [1, 518, 600, 702, 703])
    assert.deepEqual(Array.from(device.files).sort(), [
      `${TMP}/minitouch`
    , SCRCPY_SERVER_DEST
    ])
    assert.ok(!device.packages.includes('com.example.installed'))
  })

  it('kills commands that ignore the end of their connection', async() => {
    const {device, group} = await start()
    const left = [
      {pid: 700, ppid: 518, user: 'shell', name: 'sh'}
    , {pid: 701, ppid: 700, user: 'shell', name: 'sleep'}
    , {pid: 702, ppid: 518, user: 'shell', name: 'minicap'}
    , {pid: 703, ppid: 1, user: 'shell', name: 'sleep'}
    ]
    await group.join()
    device.procs.push(...left)
    device.ignoring = [700]
    await group.leave()
    assert.deepEqual(device.procs.map((p) => p.pid), [1, 518, 600, 702])

    // Orphans are killed even if it is unknown what the others ignore
    await group.join()
    device.procs.push(...left.filter(({pid}) => pid !== 702))
    device.ignoring = null
    await group.leave()
    assert.deepEqual(device.procs.map((p) => p.pid), [1, 518, 600, 702, 700, 701])
  })

  it('ends Remote ADB before looking for leftovers', async() => {
    // A background job of a shell that is still open at release becomes an
    // orphan only when the bridge closes and adbd ends that shell.
    const {device, group} = await start((dev) => {
      dev.procs = dev.procs
        .filter((p) => p.pid !== 800)
        .map((p) => p.pid === 801 ? {...p, ppid: 1} : p)
    })
    await group.join()
    device.procs.push(
      {pid: 800, ppid: 518, user: 'shell', name: 'sh'}
    , {pid: 801, ppid: 800, user: 'shell', name: 'sleep'}
    )
    device.events.length = 0

    await group.leave()

    assert.deepEqual(device.events.slice(0, 3), ['bridge stopped', 'ps', 'kill 801'])
    assert.ok(!device.procs.some((p) => p.pid === 801))
  })

  it('kills nothing when the baseline could not be listed', async() => {
    const {device, group} = await start()
    // toybox ps that lists nothing: plain ps would give a partial baseline
    device.psOutput = '  PID  PPID USER         NAME\n'
    await group.join()
    device.psOutput = null
    device.procs.push({pid: 900, ppid: 1, user: 'shell', name: 'sleep'})

    await group.leave()

    assert.ok(device.procs.some((p) => p.pid === 900))
    assert.ok(!device.events.some((event) => event.startsWith('kill')))
  })

  it('cleans up after each owner in turn', async() => {
    const {device, group} = await start()
    await group.join()
    device.procs.push({pid: 950, ppid: 1, user: 'shell', name: 'sleep'})
    await group.leave()
    await group.join()
    device.procs.push({pid: 951, ppid: 1, user: 'shell', name: 'sleep'})
    await group.leave()
    assert.ok(!device.procs.some((p) => p.pid === 950 || p.pid === 951))
  })

  it('stops cleaning once it runs out of time', async() => {
    const {device, group} = await start()
    await group.join()
    device.files.add(`${TMP}/old`)
    device.packages.push('com.example.old')

    let open!: () => void
    device.readdirGate = new Promise<void>((resolve) => {
      open = resolve
    })
    cleanupTimings.timeoutMs = 20
    await group.leave()

    // The listing that hung comes back after the device was released.
    device.readdirGate = null
    open()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(device.files.has(`${TMP}/old`), 'nothing is removed after the time is up')
    assert.ok(device.packages.includes('com.example.old'), 'and no later step runs')
  })

  it('kills root leftovers and switches adbd back after a session that ran adb root', async() => {
    const {device, group, gate} = await start()
    device.adbRoot = {prop: '1', uid: 0}
    device.procs = [
      {pid: 1, ppid: 0, user: 'root', name: 'init', label: 'u:r:init:s0'}
    , {pid: 191, ppid: 1, user: 'root', name: 'vold', label: 'u:r:vold:s0'}
    , {pid: 518, ppid: 1, user: 'root', name: 'adbd', label: 'u:r:su:s0'}
    , {pid: 600, ppid: 518, user: 'root', name: 'stf.agent', label: 'u:r:su:s0'}
    ]
    await group.join()
    device.procs.push(
      {pid: 700, ppid: 1, user: 'root', name: 'sh', label: 'u:r:su:s0'}
    , {pid: 701, ppid: 700, user: 'root', name: 'tcpdump', label: 'u:r:su:s0'}
      // restarted by init during the session
    , {pid: 702, ppid: 1, user: 'root', name: 'vold', label: 'u:r:vold:s0'}
    )
    device.events.length = 0

    group.prependListener('leave', () => device.events.push('released'))
    await group.leave()

    assert.deepEqual(device.procs.map((p) => p.pid), [1, 191, 518, 600, 702])
    // adbd restarts, ending this device worker, only once the device is released
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(device.events.filter((event) => !event.startsWith('reverse:')).slice(-3)
    , ['kill 700 701', 'released', 'unroot'])
    assert.equal(gate.state, 'closed')
    assert.equal(gate.record?.cleaned, true)
  })

  ;(['ps', 'readdir', 'getPackages'] as const).forEach((call) => {
    it(`does not start when ${call} gets no answer`, async() => {
      cleanupTimings.baselineMs = 20
      await assert.rejects(start(() => {}, call), {name: 'TimeoutError'})
    })
  })

  it('refuses a join and ends the worker when the device does not answer', async() => {
    const {device, group, gate} = await start()
    const fatal = sinon.stub(lifecycle, 'fatal')
    try {
      Object.assign(cleanupTimings, {baselineMs: 20, refusalMs: 20})
      device.stuck = 'ps'
      await assert.rejects(group.join(), {name: 'TimeoutError'})
      // Nobody else gets in until then
      assert.equal(gate.state, 'closed')
      assert.equal(gate.record, null)
      assert.equal(fatal.callCount, 0)
      await new Promise((resolve) => setTimeout(resolve, 40))
      assert.equal(fatal.callCount, 1)
    }
    finally {
      fatal.restore()
    }
  })

  it('waits for the shells of Remote ADB to end before looking for leftovers', async() => {
    const {device, group} = await start((dev) => {
      // As adbd does, a little after the bridge closed
      setTimeout(() => {
        dev.procs = dev.procs.map((p) => p.pid === 801 ? {...p, ppid: 1} : p)
      }, 10)
    })
    cleanupTimings.orphanSettleMs = 40
    await group.join()
    device.procs.push(
      {pid: 800, ppid: 518, user: 'shell', name: 'sh'}
    , {pid: 801, ppid: 800, user: 'shell', name: 'sleep'}
    )
    await group.leave()
    assert.ok(!device.procs.some((p) => p.pid === 801))
  })

  it('checks again when it ran out of time before it knew about root', async() => {
    // The time runs out while the bridge is being closed
    const {device, group, gate} =
      await start(() => new Promise((resolve) => setTimeout(resolve, 30)))
    device.adbRoot = {prop: '1', uid: 0}
    await group.join()
    cleanupTimings.timeoutMs = 10
    await group.leave()
    assert.equal(gate.state, 'closed')
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(device.events.filter((event) => event === 'unroot').length, 1)
  })

  it('leaves adbd alone when it runs as root by default', async() => {
    const {device, group} = await start()
    device.adbRoot = {prop: '', uid: 0}
    await group.join()
    await group.leave()
    assert.ok(!device.events.includes('unroot'))
  })
})
