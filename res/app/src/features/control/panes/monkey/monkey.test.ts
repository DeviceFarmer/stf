import {describe, expect, it, vi} from 'vitest'
import {
  parseCounters, parseForeground, parseMonkeyStatus, parsePackages, parseResume, resumeCommand, samplesCsv,
  startCommand, statusCommand, stopCommand, toSample, validateOptions, type MonkeyOptions
} from './monkey'

const options: MonkeyOptions = {packageName: 'com.android.chrome', events: 500, throttle: 300, seed: null, ignoreErrors: false}

const counters = (cpuTotal: number, cpuProcess: number, frames: number) => `cpu  ${cpuTotal - 100} 50 50 0 0 0 0 0 0 0
@proc 3683 (.android chrome) S 113 117 0 0 -1 1077952832 0 0 0 0 ${cpuProcess - 20} 20 0 0 20 0 50
        TOTAL   191432   111376    48960     1936   379056    59662    43621    11952
           TOTAL PSS:   191432            TOTAL RSS:   379056       TOTAL SWAP PSS:     1936
Total frames rendered: ${frames}
Janky frames: 6 (7.59%)
`

describe('monkey options', () => {
  it('rejects package names that could break out of the shell command', () => {
    expect(validateOptions(options)).toBeNull()
    expect(validateOptions({...options, packageName: 'com.app; reboot'})).toMatch(/package name/)
    expect(validateOptions({...options, packageName: '$(id)'})).toMatch(/package name/)
    expect(validateOptions({...options, events: 0})).toMatch(/Events/)
    expect(validateOptions({...options, throttle: -1})).toMatch(/Throttle/)
  })

  it('starts monkey detached, with only the chosen flags', () => {
    const command = startCommand({...options, seed: 42, ignoreErrors: true})
    expect(command).toContain('dumpsys gfxinfo com.android.chrome reset')
    expect(command).toContain('nohup monkey -p com.android.chrome --throttle 300 -s 42 --pct-syskeys 0 ' +
      '--ignore-crashes --ignore-timeouts --ignore-security-exceptions -v 500 < /dev/null > ' +
      '/data/local/tmp/stf-monkey.log 2>&1 & echo started')
    expect(command).not.toContain('&;')
    expect(command.indexOf('trap \'\' HUP')).toBeLessThan(command.indexOf('nohup'))
    expect(startCommand(options)).not.toMatch(/-s |--ignore/)
  })

  it('refuses to start where it could not report or stop the run', () => {
    const command = startCommand(options)
    expect(command.startsWith('for tool in pgrep pkill pidof; do command -v $tool >/dev/null || ' +
      '{ echo "$tool is missing on this Android version"; exit 1; }; done; ')).toBe(true)
    expect(command).toContain('true > /data/local/tmp/stf-monkey.log || exit 1')
    expect(command.indexOf('|| exit 1;')).toBeLessThan(command.indexOf('echo started'))
  })

  it('reports monkey before the dumpsys calls that can block, and one app pid', () => {
    const command = statusCommand('com.app', true)
    expect(command.indexOf('@monkey')).toBeLessThan(command.indexOf('dumpsys'))
    expect(command).toContain('pidof -s com.app')
    expect(statusCommand('com.app', false)).not.toContain('@monkey')
  })

  it('never names the monkey process in a way pgrep and pkill would match on their own shell', () => {
    const commands = [startCommand(options), stopCommand, resumeCommand, statusCommand('com.app', true)]
    for (const command of commands) {
      expect(command.replaceAll('[c]om.android.commands.monkey', '')).not.toContain('com.android.commands.monkey')
    }
    expect(stopCommand).toContain('pkill -f \'[c]om.android.commands.monkey\'')
  })
})

describe('performance samples', () => {
  it('reads CPU counters, PSS and frame stats', () => {
    expect(parseCounters(counters(1000, 200, 79))).toEqual({
      cpuTotal: 1000, cpuProcess: 200, memoryKb: 191432, frames: 79, jankyPercent: 7.59
    })
  })

  it('turns two polls into CPU share and frame rate', () => {
    const first = parseCounters(counters(1000, 200, 79))
    const second = parseCounters(counters(1400, 300, 139))
    const sample = toSample({counters: first, time: 0}, second, 3000)
    expect(sample.cpu).toBeCloseTo(25)
    expect(sample.fps).toBeCloseTo(20)
    expect(sample.memoryMb).toBeCloseTo(186.95, 1)
    expect(toSample(null, first, 0)).toMatchObject({cpu: null, fps: null})
  })

  it('leaves out an app that is not running', () => {
    expect(parseCounters('cpu  1 2 3\nNo process found for: com.app\n')).toEqual({
      cpuTotal: 6, cpuProcess: null, memoryKb: null, frames: null, jankyPercent: null
    })
  })

  it('exports samples as CSV', () => {
    expect(samplesCsv([{time: 0, cpu: 12.345, memoryMb: 100, fps: null, jankyPercent: 1.5}]))
      .toBe('time,cpu_percent,memory_pss_mb,frames_per_second,janky_frames_percent\n' +
        '1970-01-01T00:00:00.000Z,12.3,100.0,,1.50\n')
  })
})

describe('monkey status', () => {
  it('follows a run in progress', () => {
    expect(parseMonkeyStatus('@monkey 4167\n@sent     // Sending event #200\n:Monkey: seed=42 count=300\n'))
      .toMatchObject({running: true, sent: 200, seed: 42, result: 'running', issues: []})
  })

  it('passes a run that finished cleanly', () => {
    expect(parseMonkeyStatus('@monkey \n@sent     // Sending event #200\nEvents injected: 300\n// Monkey finished\n'))
      .toMatchObject({running: false, sent: 300, result: 'passed'})
  })

  it('reports a crash with its details', () => {
    const status = parseMonkeyStatus(`@monkey
// CRASH: com.example.app (pid 4321)
// Short Msg: java.lang.NullPointerException
// Long Msg: java.lang.NullPointerException: boom
//   at com.example.app.Main.onClick(Main.java:42)
** Monkey aborted due to error.
Events injected: 57
`)
    expect(status.result).toBe('crashed')
    expect(status.sent).toBe(57)
    expect(status.issues).toEqual([
      '// CRASH: com.example.app (pid 4321)\n// Short Msg: java.lang.NullPointerException\n' +
      '// Long Msg: java.lang.NullPointerException: boom\n//   at com.example.app.Main.onClick(Main.java:42)'
    ])
  })

  it('tells an ANR and a stopped run apart', () => {
    expect(parseMonkeyStatus('@monkey\n// NOT RESPONDING: com.example.app (pid 1)\n').result).toBe('anr')
    expect(parseMonkeyStatus('@monkey\n@sent     // Sending event #100\n').result).toBe('stopped')
  })
})

describe('device lookups', () => {
  it('lists third-party packages', () => {
    expect(parsePackages('package:com.b.app\npackage:com.a.app\n\n')).toEqual(['com.a.app', 'com.b.app'])
  })

  it('finds the app and activity on screen', () => {
    expect(parseForeground('    topResumedActivity=ActivityRecord{128095493 u0 ' +
      'com.android.chrome/com.google.android.apps.chrome.Main t30}'))
      .toEqual({packageName: 'com.android.chrome', activity: 'com.google.android.apps.chrome.Main'})
    expect(parseForeground('  mResumedActivity: ActivityRecord{1 u0 com.example/.ui.MainActivity t5}'))
      .toEqual({packageName: 'com.example', activity: 'com.example.ui.MainActivity'})
    expect(parseForeground('')).toBeNull()
  })

  it('picks up a run left on the device, timed by the device clock', () => {
    vi.useFakeTimers({now: 1766300000000})
    try {
      // The device runs an hour ahead of the browser and the run started 90 s ago on its clock.
      expect(parseResume('@monkey 4167\n@now 1766303690\ncom.android.chrome 500 1766303600\n'))
        .toEqual({running: true, packageName: 'com.android.chrome', events: 500, startedAt: 1766300000000 - 90000})
      expect(parseResume('@monkey \n@now 1766300000\ncom.android.chrome 500 1766300100\n'))
        .toEqual({running: false, packageName: 'com.android.chrome', events: 500, startedAt: 1766300000000})
      expect(parseResume('@monkey \n')).toBeNull()
      expect(parseResume('@monkey 4167\ncom.android.chrome 500 1766300000\n')).toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })
})
