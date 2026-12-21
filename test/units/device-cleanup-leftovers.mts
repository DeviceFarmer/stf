import assert from 'node:assert/strict'
import {
  killCommand
, parsePs
, selectLeftoverProcesses
, selectNewEntries
, shellQuote
} from '../../lib/units/device/plugins/util/leftovers.js'

// toybox ps on an Android 16 emulator while STF owns it, after a session left
// `sh -c "sleep 301 & sleep 302" &` and `nohup sleep 303 &` behind.
const toyboxPs = [
  '  PID  PPID USER         NAME'
, '    1     0 root         init'
, '  457     1 root         zygote64'
, '  518     1 shell        adbd'
, ' 2560   457 shell        com.android.shell'
, ' 3488   518 shell        stf.agent'
, ' 3587   518 shell        minitouch'
, ' 3600   518 shell        minirev'
, ' 3610   518 shell        app_process'
, ' 3669     1 shell        sh'
, ' 3670  3669 shell        sleep'
, ' 3671  3669 shell        sleep'
, ' 3674     1 shell        sleep'
, ' 3690   518 shell        ps'
, ' 3700     1 root         some daemon'
, ''
].join('\n')

// toolbox ps (Android 7 and older): rows carry a state column the header lacks.
const toolboxPs = [
  'USER     PID   PPID  VSIZE  RSS     WCHAN    PC        NAME'
, 'root      1     0     8904   740   SyS_epoll_ 00000000 S /init'
, 'shell     210   1     12000  900   poll_sched 00000000 S /sbin/adbd'
, 'shell     900   210   9000   800   futex_wait 00000000 S minitouch'
, 'shell     950   1     9000   800   hrtimer_na 00000000 S sleep'
].join('\n')

const pidsOf = (procs: {pid: number}[]) => procs.map((proc) => proc.pid).sort((a, b) => a - b)

describe('device cleanup leftovers', () => {
  describe('parsePs', () => {
    it('reads toybox ps -o output, keeping spaces in NAME', () => {
      const procs = parsePs(toyboxPs)
      assert.deepEqual(procs[2], {pid: 518, ppid: 1, user: 'shell', name: 'adbd'})
      assert.deepEqual(procs.at(-1), {pid: 3700, ppid: 1, user: 'root', name: 'some daemon'})
      assert.equal(procs.length, 14)
    })

    it('reads toolbox ps output by position', () => {
      assert.deepEqual(parsePs(toolboxPs), [
        {pid: 1, ppid: 0, user: 'root', name: '/init'}
      , {pid: 210, ppid: 1, user: 'shell', name: '/sbin/adbd'}
      , {pid: 900, ppid: 210, user: 'shell', name: 'minitouch'}
      , {pid: 950, ppid: 1, user: 'shell', name: 'sleep'}
      ])
    })

    it('returns nothing for output it does not recognise', () => {
      assert.deepEqual(parsePs(''), [])
      assert.deepEqual(parsePs('bad pid\n'), [])
      assert.deepEqual(parsePs('ps: unknown option -A\n'), [])
    })
  })

  describe('selectLeftoverProcesses', () => {
    const baseline = new Set([1, 457, 518, 2560, 3488, 3587, 3600])

    it('selects new shell orphans and everything below them', () => {
      assert.deepEqual(
        pidsOf(selectLeftoverProcesses(parsePs(toyboxPs), baseline))
      , [3669, 3670, 3671, 3674]
      )
    })

    it('keeps adbd, children of adbd, other users and what ran at baseline', () => {
      const selected = pidsOf(selectLeftoverProcesses(parsePs(toyboxPs), baseline))
      // adbd, STF's agent/minitouch/minirev/scrcpy and the ps itself, a root
      // daemon, an app process
      for (const pid of [518, 3488, 3587, 3600, 3610, 3690, 3700, 2560]) {
        assert.ok(!selected.includes(pid), `${pid} must be kept`)
      }
      const withOrphanAtBaseline = new Set([...baseline, 3674])
      assert.deepEqual(
        pidsOf(selectLeftoverProcesses(parsePs(toyboxPs), withOrphanAtBaseline))
      , [3669, 3670, 3671]
      )
    })

    it('keeps adbd under its full path on toolbox', () => {
      assert.deepEqual(
        pidsOf(selectLeftoverProcesses(parsePs(toolboxPs), new Set([1, 900])))
      , [950]
      )
    })

    it('does not follow a process tree into another user', () => {
      const procs = [
        {pid: 10, ppid: 1, user: 'shell', name: 'sh'}
      , {pid: 11, ppid: 10, user: 'root', name: 'su'}
      , {pid: 12, ppid: 11, user: 'root', name: 'sh'}
      ]
      assert.deepEqual(pidsOf(selectLeftoverProcesses(procs, new Set())), [10])
    })
  })

  it('builds a TERM then KILL command', () => {
    assert.equal(
      killCommand([3669, 3674])
    , 'kill 3669 3674 2>/dev/null; sleep 1; kill -9 3669 3674 2>/dev/null; true'
    )
  })

  it('selects new entries except STF files', () => {
    assert.deepEqual(
      selectNewEntries(
        new Set(['/data/local/tmp/minitouch', '/data/local/tmp/old'])
      , [
          '/data/local/tmp/minitouch'
        , '/data/local/tmp/old'
        , '/data/local/tmp/mobilecli.jar'
        , '/data/local/tmp/stf-scrcpy-server.jar'
        ]
      , ['/data/local/tmp/stf-scrcpy-server.jar']
      )
    , ['/data/local/tmp/mobilecli.jar']
    )
  })

  it('quotes file names for the shell', () => {
    assert.equal(shellQuote('/data/local/tmp/$(reboot)'), "'/data/local/tmp/$(reboot)'")
    assert.equal(shellQuote("/data/local/tmp/a'b"), "'/data/local/tmp/a'\\''b'")
  })
})
