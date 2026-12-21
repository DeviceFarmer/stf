import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import plugin from '../../lib/units/device/plugins/cleanup.js'
import {SCRCPY_SERVER_DEST} from '../../lib/units/device/resources/scrcpy.js'
import {PS_COMMAND} from '../../lib/units/device/plugins/util/leftovers.js'

interface Proc {pid: number, ppid: number, user: string, name: string}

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
  , psGate: null as Promise<void> | null
  }

  const unquote = (arg: string) => arg.slice(1, -1).replace(/'\\''/g, "'")
  const run = async(cmd: string): Promise<string> => {
    if (cmd === PS_COMMAND) {
      device.psCalls++
      const listed = device.procs.slice()
      await device.psGate
      return ['PID PPID USER NAME']
        .concat(listed.map((p) => `${p.pid} ${p.ppid} ${p.user} ${p.name}`))
        .join('\n') + '\n'
    }
    const kill = /^kill ([\d ]+) 2>/.exec(cmd)
    if (kill) {
      const pids = kill[1]!.split(' ').map(Number)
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

async function until(condition: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (condition()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`timed out waiting for ${what}`)
}

async function start() {
  const {device, adb} = fakeDevice()
  const group = new EventEmitter()
  await plugin.invoke({
    serial: 'fixture'
  , cleanup: true
  , cleanupFolder: []
  , cleanupDisableBluetooth: false
  , cleanupBluetoothBonds: false
  }, adb, {pkg: 'jp.co.cyberagent.stf'}, group, {})
  return {device, group}
}

async function join(device: ReturnType<typeof fakeDevice>['device'], group: EventEmitter) {
  const reads = device.readdirCalls
  group.emit('join', {email: 'user@example.test'})
  await until(() => device.readdirCalls > reads, 'the join baseline')
}

describe('device cleanup plugin', () => {
  it('kills what a session left running and removes its new files', async() => {
    const {device, group} = await start()
    await join(device, group)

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

    group.emit('leave', {email: 'user@example.test'})
    await until(() => !device.packages.includes('com.example.installed'), 'cleanup')

    assert.deepEqual(device.procs.map((p) => p.pid), [1, 518, 600, 702, 703])
    assert.deepEqual(Array.from(device.files).sort(), [
      `${TMP}/minitouch`
    , SCRCPY_SERVER_DEST
    ])
  })

  it('leaves the next owner alone when they join during cleanup', async() => {
    const {device, group} = await start()
    await join(device, group)

    device.procs.push({pid: 700, ppid: 1, user: 'shell', name: 'sleep'})
    device.files.add(`${TMP}/old`)
    device.packages.push('com.example.old')

    let open!: () => void
    device.psGate = new Promise<void>((resolve) => {
      open = resolve
    })
    const psCalls = device.psCalls
    group.emit('leave', {email: 'user@example.test'})
    await until(() => device.psCalls > psCalls, 'the leftover process listing')

    // The next owner arrives while the first cleanup step still runs.
    const reads = device.readdirCalls
    group.emit('join', {email: 'next@example.test'})
    device.files.add(`${TMP}/new`)
    device.psGate = null
    open()

    await until(() => device.readdirCalls > reads, 'the next owner baseline')
    await until(() => !device.packages.includes('com.example.old'), 'the first cleanup')
    assert.ok(!device.procs.some((p) => p.pid === 700), 'the listed leftover is killed')
    assert.ok(device.files.has(`${TMP}/new`), "the next owner's file stays")
    assert.ok(device.files.has(`${TMP}/old`), 'the file step is skipped for a stale session')

    device.packages.push('com.example.next')
    group.emit('leave', {email: 'next@example.test'})
    await until(() => !device.packages.includes('com.example.next'), 'the second cleanup')
    assert.ok(!device.files.has(`${TMP}/new`))
    assert.ok(device.files.has(`${TMP}/old`), 'part of the second baseline')
  })
})
