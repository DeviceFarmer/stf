import assert from 'node:assert/strict'
import {
  connectionStateCommand
, isToolboxPs
, killCommand
, parseAdbRoot
, parseDisconnected
, parseIgnoringHangup
, parsePs
, selectLeftoverProcesses
, selectNewCommands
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

// toybox ps with labels on an Android 12 emulator after `adb root`, with
// `nohup sh -c "sleep 811 & sleep 812" &` left behind.
const rootPs = [
  '  PID  PPID USER         LABEL                          NAME                       '
, '    1     0 root         u:r:init:s0                    init'
, '  191     1 root         u:r:vold:s0                    vold'
, '  345     1 root         u:r:zygote:s0                  zygote64'
, ' 1975     1 root         u:r:su:s0                      adbd'
, ' 2001  1975 root         u:r:su:s0                      minitouch'
, ' 1989     1 root         u:r:su:s0                      sh'
, ' 1990  1989 root         u:r:su:s0                      sleep'
, ' 1991  1989 root         u:r:su:s0                      sleep'
, ' 1995     1 shell        u:r:shell:s0                   sleep'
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

    it('reads the SELinux label when listed', () => {
      const procs = parsePs(rootPs)
      assert.deepEqual(procs[3], {
        pid: 1975, ppid: 1, user: 'root', name: 'adbd', label: 'u:r:su:s0'
      })
      assert.equal(procs.length, 9)
      assert.ok(!('label' in parsePs(toyboxPs)[0]!))
    })

    it('returns nothing for output it does not recognise', () => {
      assert.deepEqual(parsePs(''), [])
      assert.deepEqual(parsePs('bad pid\n'), [])
      assert.deepEqual(parsePs('ps: unknown option -A\n'), [])
    })
  })

  describe('isToolboxPs', () => {
    it('falls back to plain ps only for toolbox', () => {
      // toolbox ignores -A -o and prints just its header
      assert.ok(isToolboxPs(toolboxPs.split('\n')[0] + '\n'))
      // the toolbox of Android 7 takes -A for a pid
      assert.ok(isToolboxPs("bad pid '-A'\n"))
      assert.ok(isToolboxPs("bad pid '-A'\r\n"))
      // toybox lists only the caller's processes without -A: never a fallback
      assert.ok(!isToolboxPs('  PID  PPID USER         NAME\n'))
      assert.ok(!isToolboxPs(''))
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

  describe('commands that outlive their connection', () => {
    const procs = parsePs(toyboxPs).concat(
      // sh -c "trap '' HUP; sleep 304"
      {pid: 3680, ppid: 518, user: 'shell', name: 'sh'}
    , {pid: 3681, ppid: 3680, user: 'shell', name: 'sleep'}
    )
    const baseline = new Set([1, 457, 518, 2560, 3488])

    it('are looked for among what adbd started since the baseline', () => {
      assert.deepEqual(selectNewCommands(procs, baseline), [3587, 3600, 3610, 3690, 3680, 3681])
      assert.deepEqual(
        selectNewCommands([...procs].reverse(), new Set([...baseline, 3587, 3600, 3610, 3690]))
      , [3681, 3680])
      assert.deepEqual(selectNewCommands(parsePs(toolboxPs), new Set([210])), [900])
    })

    it('are the ones that ignore signal 1', () => {
      assert.match(connectionStateCommand([3587, 3680]), /^for p in 3587 3680; do /)
      assert.deepEqual(parseIgnoringHangup(
        '3587 0000002000000000\n3600 0000000000001000\r\n' +
        '3680 0000002000000001\n3690 000000000000000f\r\n'
      ), new Set([3680, 3690]))
      assert.deepEqual(parseIgnoringHangup(''), new Set())
    })

    // Of toybox, toolbox prints just the last part of the path
    const io = (pid: number, ...targets: string[]) => [`io ${pid}`, ...targets.map((target, fd) =>
      `lrwx------ 1 shell shell 64 2026-12-24 16:25 /proc/${pid}/fd/${fd} -> ${target}`)]
    const unix = [
      'Num       RefCount Protocol Flags    Type St Inode Path'
    , '0000000000000000: 00000002 00000000 00010000 0005 01 12351 /dev/socket/logdr'
    , '0000000000000000: 00000003 00000000 00000000 0001 03 40001'
    , '0000000000000000: 00000002 00000000 00000000 0001 03 49322'
    // A datagram socket in use has no more references than this
    , '0000000000000000: 00000002 00000000 00000000 0002 03 49330'
    , '0000000000000000: 00000002 00000000 00000000 0001 03 49324'
    ]

    it('are the ones whose connection is closed', () => {
      assert.match(connectionStateCommand([3587, 3680]), /^for p in 3587 3680; do /)
      const closed = '/dev/pts/3 (deleted)'
      const disconnected = (...lines: string[]) =>
        [...parseDisconnected([...lines, ...unix].join('\r\n'))]
      assert.deepEqual(disconnected(
        ...io(1, closed, closed, closed), ...io(2, '/dev/pts/3', '/dev/pts/3', '/dev/pts/3')
      , ...io(3, 'socket:[49322]', 'socket:[49322]', 'socket:[49324]')
      , ...io(4, 'socket:[40001]', 'socket:[40001]', 'socket:[40001]')
      , ...io(5, '/dev/null', closed, '/data/local/tmp/log')
      , 'io 6', 'l-wx------ shell    shell   2026-12-24 16:25 1 -> /dev/pts/7 (deleted)'
      ), [1, 3, 5, 6])
    })

    it('are not the ones that may still have a connection', () => {
      const closed = '/dev/pts/3 (deleted)'
      const output = [
        ...io(1, closed, '/dev/pts/4', closed), ...io(2, closed, 'socket:[40001]')
        // Not listed, not a connection, listening, or nothing to tell from
      , ...io(3, 'socket:[7]'), ...io(4, 'socket:[12351]'), ...io(5, '/dev/null', '/dev/null')
      , ...io(6), ...io(8, closed, 'socket:[49330]')
      ]
      assert.deepEqual(parseDisconnected([...output, ...unix].join('\n')), new Set())
      // Without the list of sockets
      assert.deepEqual(parseDisconnected(io(7, 'socket:[49322]').join('\n')), new Set())
    })

    it('are selected with what runs below them, unless they ran at baseline', () => {
      const ignoring = new Set([3680])
      const select = (ran: Set<number>) => pidsOf(
        selectLeftoverProcesses(procs, ran, false, ignoring))
      assert.deepEqual(select(baseline), [3669, 3670, 3671, 3674, 3680, 3681])
      assert.deepEqual(select(new Set([...baseline, 3680])), [3669, 3670, 3671, 3674])
      // A shell that waits for the one that ignores it ends by itself
      assert.deepEqual(pidsOf(selectLeftoverProcesses(procs, baseline, false, new Set([3681])))
      , [3669, 3670, 3671, 3674, 3681])
    })
  })

  describe('selectLeftoverProcesses for a root adbd', () => {
    const baseline = new Set([1, 191, 345, 1975, 2001])

    it('also selects root orphans from adb shells and what runs below them', () => {
      assert.deepEqual(
        pidsOf(selectLeftoverProcesses(parsePs(rootPs), baseline, true))
      , [1989, 1990, 1991, 1995]
      )
    })

    it('keeps root services, adbd and root orphans when adbd is not root', () => {
      const services = parsePs(rootPs).map((proc) => ({...proc}))
      // a service init restarted during the session: new, root, parent init
      services.push({pid: 2100, ppid: 1, user: 'root', name: 'vold', label: 'u:r:vold:s0'})
      const selected = pidsOf(selectLeftoverProcesses(services, baseline, true))
      assert.ok(!selected.includes(2100))
      assert.ok(!selected.includes(1975))
      assert.deepEqual(pidsOf(selectLeftoverProcesses(services, baseline)), [1995])
    })
  })

  it('reads whether adbd was switched to root', () => {
    assert.deepEqual(parseAdbRoot('1\n0\n'), {requested: true, root: true})
    assert.deepEqual(parseAdbRoot('\n0\n'), {requested: false, root: true})
    assert.deepEqual(parseAdbRoot('0\r\n2000\r\n'), {requested: false, root: false})
    assert.throws(() => parseAdbRoot(''), /No answer/)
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
