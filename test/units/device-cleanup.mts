import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import Bluebird from 'bluebird'
import {Readable} from 'node:stream'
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
  , events: [] as string[]
    // service.adb.root and the uid of adb shells
  , adbRoot: {prop: '', uid: 2000}
  }

  const unquote = (arg: string) => arg.slice(1, -1).replace(/'\\''/g, "'")
  const run = async(cmd: string): Promise<string> => {
    if (cmd === PS_COMMAND) {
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
      return ''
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
      await device.readdirGate
      return Array.from(device.files, (file) => ({name: file.slice(TMP.length + 1)}))
    }
  , getPackages: async() => device.packages.slice()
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
  const beforeJoin: Array<() => PromiseLike<void>> = []
  const beforeLeave: Array<(owner: unknown, signal: AbortSignal) => PromiseLike<void>> = []
  // The group plugin emits leave once the release went out.
  return Object.assign(new EventEmitter(), {
    beforeJoin: (handler: () => PromiseLike<void>) => beforeJoin.push(handler)
  , beforeLeave: (handler: (owner: unknown, signal: AbortSignal) => PromiseLike<void>) =>
      beforeLeave.push(handler)
  , join: async() => {
      for (const handler of beforeJoin) {
        await handler()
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

async function start(onStop: (device: Device) => void = () => {}) {
  const {device, adb} = fakeDevice()
  const group = fakeGroup()
  const connect = {
    stop: () => Bluebird.try(() => {
      device.events.push('bridge stopped')
      onStop(device)
    })
  }
  await plugin.invoke({
    serial: 'fixture'
  , cleanup: true
  , cleanupFolder: []
  , cleanupDisableBluetooth: false
  , cleanupBluetoothBonds: false
  }, adb, {pkg: 'jp.co.cyberagent.stf'}, group, {}, connect)
  return {device, group}
}

describe('device cleanup plugin', () => {
  const defaults = {...cleanupTimings}
  beforeEach(() => {
    cleanupTimings.orphanSettleMs = 0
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
    const {device, group} = await start()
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
    assert.deepEqual(device.events.slice(-3), ['kill 700 701', 'released', 'unroot'])
    await assert.rejects(group.join(), /switching back from root/)
  })

  it('leaves adbd alone when it runs as root by default', async() => {
    const {device, group} = await start()
    device.adbRoot = {prop: '', uid: 0}
    await group.join()
    await group.leave()
    assert.ok(!device.events.includes('unroot'))
  })
})
