import {gettext} from '@/core/i18n'

export const monkeyLog = '/data/local/tmp/stf-monkey.log'
export const monkeyMeta = '/data/local/tmp/stf-monkey.meta'
// Matches monkey both while it starts as app_process and after it renames itself. The brackets keep
// pgrep and pkill from matching the shell running them, so no command may name the process plainly.
const monkeyMatch = '\'[c]om.android.commands.monkey\''
const findMonkey = `$(pgrep -f ${monkeyMatch} | head -1)`
const killMonkey = `pkill -f ${monkeyMatch}`

export interface MonkeyOptions {
  packageName: string
  events: number
  throttle: number
  seed: number | null
  ignoreErrors: boolean
}

export type MonkeyResult = 'running' | 'passed' | 'crashed' | 'anr' | 'aborted' | 'stopped'

export interface MonkeyStatus {
  running: boolean
  sent: number
  injected: number | null
  seed: number | null
  result: MonkeyResult
  issues: string[]
}

export interface PerfCounters {
  cpuTotal: number | null
  cpuProcess: number | null
  memoryKb: number | null
  frames: number | null
  jankyPercent: number | null
}

export interface PerfSample {
  time: number
  cpu: number | null
  memoryMb: number | null
  fps: number | null
  jankyPercent: number | null
}

export interface ForegroundApp {
  packageName: string
  activity: string
}

const packagePattern = /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)*$/

/** Package names are interpolated into shell commands, so anything else is rejected. */
export function isPackageName(value: string) {
  return packagePattern.test(value)
}

export function validateOptions(options: MonkeyOptions): string | null {
  if (!isPackageName(options.packageName)) {
    return gettext('Enter a valid package name, such as com.example.app.')
  }
  if (!Number.isInteger(options.events) || options.events < 1 || options.events > 1000000) {
    return gettext('Events must be a whole number from 1 to 1,000,000.')
  }
  if (!Number.isInteger(options.throttle) || options.throttle < 0 || options.throttle > 10000) {
    return gettext('Throttle must be from 0 to 10,000 ms.')
  }
  if (options.seed !== null && !Number.isSafeInteger(options.seed)) {
    return gettext('Seed must be a whole number.')
  }
  return null
}

/**
 * Starts monkey detached from the shell session and resets the app's frame stats so they cover this
 * run only. STF's shell runs on a terminal whose hangup can kill monkey before nohup takes effect,
 * so the hangup is ignored first and every child inherits that. System keys are off because monkey
 * aborts at once on devices without physical keys, and the log must be writable before "started"
 * is printed, so a run that never began can't look like a pass.
 */
export function startCommand(options: MonkeyOptions) {
  const args = [
    `-p ${options.packageName}`
    , `--throttle ${options.throttle}`
    , options.seed === null ? '' : `-s ${options.seed}`
    , '--pct-syskeys 0'
    , options.ignoreErrors ? '--ignore-crashes --ignore-timeouts --ignore-security-exceptions' : ''
    , '-v'
    , String(options.events)
  ].filter(Boolean).join(' ')
  return [
    'for tool in pgrep pkill pidof; do command -v $tool >/dev/null || ' +
      '{ echo "$tool is missing on this Android version"; exit 1; }; done'
    , killMonkey
    , `rm -f ${monkeyLog}`
    , `true > ${monkeyLog} || exit 1`
    , 'trap \'\' HUP'
    , `dumpsys gfxinfo ${options.packageName} reset >/dev/null 2>&1`
    , `echo "${options.packageName} ${options.events} $(date +%s)" > ${monkeyMeta}`
    , `nohup monkey ${args} < /dev/null > ${monkeyLog} 2>&1 & echo started`
  ].join('; ')
}

export const stopCommand = `${killMonkey}; echo stopped`

/**
 * Reports a run already on the device, so a reloaded page can pick it up again. The device's clock
 * may differ from the browser's, so its current time comes along to work out the elapsed time.
 */
export const resumeCommand = `echo "@monkey ${findMonkey}"; echo "@now $(date +%s)"; cat ${monkeyMeta} 2>/dev/null`

export const packagesCommand = 'pm list packages -3'

export const foregroundCommand =
  'dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity"'

/**
 * One round trip per poll: monkey progress plus the counters behind the performance numbers. STF
 * cuts a shell command off after 10 s, and dumpsys can block on a frozen app, so monkey's status
 * comes first.
 */
export function statusCommand(packageName: string, withMonkey: boolean) {
  const lines = withMonkey ? [
    `echo "@monkey ${findMonkey}"`
    , `echo "@sent $(grep "Sending event #" ${monkeyLog} | tail -1)"`
    , `grep -m1 "^:Monkey: seed=" ${monkeyLog}`
    , `grep -E "^Events injected:|^// Monkey finished|^\\*\\* |aborted" ${monkeyLog} | tail -5`
    , `grep -A 8 -E "^// (CRASH|NOT RESPONDING)" ${monkeyLog} | head -60`
  ] : []
  lines.push(
    `pid=$(pidof -s ${packageName})`
    , 'head -1 /proc/stat'
    , '[ -n "$pid" ] && echo "@proc $(cat /proc/$pid/stat)"'
    , `dumpsys meminfo ${packageName} | grep -m1 -E "TOTAL PSS:|^ *TOTAL "`
    , `dumpsys gfxinfo ${packageName} | grep -E "^(Total frames rendered|Janky frames):"`
  )
  return lines.join('; ')
}

function lastNumber(text: string, pattern: RegExp): number | null {
  const match = text.match(pattern)
  return match ? Number(match[1]) : null
}

export function parseCounters(output: string): PerfCounters {
  const cpuLine = output.match(/^cpu\s+([\d\s]+)$/m)
  const cpuTotal = cpuLine ?
    cpuLine[1]!.trim().split(/\s+/).reduce((sum, value) => sum + Number(value), 0) :
    null

  let cpuProcess: number | null = null
  const proc = output.match(/^@proc (.*)$/m)?.[1]
  if (proc) {
    // The process name in parentheses may contain spaces, so count fields after it.
    const fields = proc.slice(proc.lastIndexOf(')') + 2).split(' ')
    const utime = Number(fields[11])
    const stime = Number(fields[12])
    cpuProcess = Number.isFinite(utime + stime) ? utime + stime : null
  }

  const memoryKb = lastNumber(output, /TOTAL PSS:\s+(\d+)/) ?? lastNumber(output, /^\s*TOTAL\s+(\d+)/m)

  return {
    cpuTotal
    , cpuProcess
    , memoryKb
    , frames: lastNumber(output, /^Total frames rendered:\s*(\d+)/m)
    , jankyPercent: lastNumber(output, /^Janky frames:\s*\d+\s*\(([\d.]+)%\)/m)
  }
}

/** CPU is the app's share of every core over the poll interval, like Android Studio shows it. */
export function toSample(previous: {counters: PerfCounters, time: number} | null, counters: PerfCounters, time: number):
PerfSample {
  let cpu: number | null = null
  let fps: number | null = null
  if (previous) {
    const prev = previous.counters
    if (prev.cpuTotal !== null && counters.cpuTotal !== null && prev.cpuProcess !== null &&
        counters.cpuProcess !== null && counters.cpuTotal > prev.cpuTotal && counters.cpuProcess >= prev.cpuProcess) {
      cpu = Math.min(100, (counters.cpuProcess - prev.cpuProcess) / (counters.cpuTotal - prev.cpuTotal) * 100)
    }
    const seconds = (time - previous.time) / 1000
    if (prev.frames !== null && counters.frames !== null && counters.frames >= prev.frames && seconds > 0) {
      fps = (counters.frames - prev.frames) / seconds
    }
  }
  return {
    time
    , cpu
    , memoryMb: counters.memoryKb === null ? null : counters.memoryKb / 1024
    , fps
    , jankyPercent: counters.jankyPercent
  }
}

export function parseMonkeyStatus(output: string): MonkeyStatus {
  const running = /^@monkey \d+/m.test(output)
  const sent = lastNumber(output, /Sending event #(\d+)/) ?? 0
  const injected = lastNumber(output, /^Events injected:\s*(\d+)/m)
  const seed = lastNumber(output, /^:Monkey: seed=(-?\d+)/m)
  const crashed = /^\/\/ CRASH:/m.test(output)
  const anr = /^\/\/ NOT RESPONDING:/m.test(output)

  const issues: string[] = []
  let current: string[] | null = null
  for (const line of output.split('\n')) {
    if (/^\/\/ (CRASH|NOT RESPONDING):/.test(line)) {
      current = [line]
      issues.push('')
    }
    else if (current && line.startsWith('//')) {
      current.push(line)
    }
    else {
      current = null
    }
    if (current) {
      issues[issues.length - 1] = current.join('\n')
    }
  }

  let result: MonkeyResult = 'running'
  if (!running) {
    if (crashed) {
      result = 'crashed'
    }
    else if (anr) {
      result = 'anr'
    }
    else if (/^\/\/ Monkey finished/m.test(output)) {
      result = 'passed'
    }
    else if (/aborted|^\*\* /m.test(output)) {
      result = 'aborted'
    }
    else {
      result = 'stopped'
    }
  }
  return {running, sent: injected ?? sent, injected, seed, result, issues: [...new Set(issues)]}
}

export interface FoundRun {
  running: boolean
  packageName: string
  events: number
  startedAt: number
}

export function parseResume(output: string): FoundRun | null {
  const running = /^@monkey \d+/m.test(output)
  const meta = output.match(/^([\w.]+) (\d+) (\d+)$/m)
  const deviceNow = lastNumber(output, /^@now (\d+)/m)
  if (!meta || deviceNow === null || !isPackageName(meta[1]!)) {
    return null
  }
  const elapsed = Math.max(0, deviceNow - Number(meta[3])) * 1000
  return {running, packageName: meta[1]!, events: Number(meta[2]), startedAt: Date.now() - elapsed}
}

export function parsePackages(output: string): string[] {
  return output.split('\n')
    .map(line => line.trim().replace(/^package:/, ''))
    .filter(isPackageName)
    .sort()
}

export function parseForeground(output: string): ForegroundApp | null {
  const match = output.match(/ ([\w.]+)\/([\w.$]+)/)
  if (!match) {
    return null
  }
  const packageName = match[1]!
  const activity = match[2]!.startsWith('.') ? packageName + match[2] : match[2]!
  return {packageName, activity}
}

export function samplesCsv(samples: PerfSample[]) {
  const cell = (value: number | null, digits: number) => value === null ? '' : value.toFixed(digits)
  return ['time,cpu_percent,memory_pss_mb,frames_per_second,janky_frames_percent']
    .concat(samples.map(sample => [
      new Date(sample.time).toISOString()
      , cell(sample.cpu, 1)
      , cell(sample.memoryMb, 1)
      , cell(sample.fps, 1)
      , cell(sample.jankyPercent, 2)
    ].join(',')))
    .join('\n') + '\n'
}
