// What a user leaves running or lying around on a device after a session, and
// how to recognise it without touching what STF itself runs.
//
// adb shell processes normally die with their connection. A command started in
// the background (`adb shell 'cmd &'`) outlives it: once its shell exits, it is
// reparented to init. STF's own processes (agent, minicap, minitouch, minirev,
// scrcpy, logcat) stay children of adbd for as long as STF holds their
// connection, so "uid shell, parent init, not adbd, not there at join" is what a
// session left behind.

export interface DeviceProcess {
  pid: number
  ppid: number
  user: string
  name: string
}

// toybox ps (Android 8 and later) needs -A to list other processes than the
// caller's own. Older toolbox ps lists everything and does not know -A or -o,
// so its output is parsed by position instead.
export const PS_COMMAND = 'ps -A -o PID,PPID,USER,NAME 2>/dev/null'
export const PS_FALLBACK_COMMAND = 'ps 2>/dev/null'

const SHELL_USER = 'shell'
const KEEP_NAMES = ['adbd']

function toInt(value?: string): number {
  return value && /^\d+$/.test(value) ? Number(value) : NaN
}

export function parsePs(output: string): DeviceProcess[] {
  var lines = output.split(/\r?\n/).filter(function(line) {
    return line.trim() !== ''
  })
  var header = lines.shift()?.trim().split(/\s+/)
  if (!header) {
    return []
  }

  var columns: {pid: number, ppid: number, user: number}, nameFromLast: boolean
  if (header[0] === 'PID') {
    // ps -A -o PID,PPID,USER,NAME: NAME is last and may contain spaces.
    columns = {pid: 0, ppid: 1, user: 2}
    nameFromLast = false
  }
  else if (header[0] === 'USER' && header[1] === 'PID' && header[2] === 'PPID') {
    // toolbox: USER PID PPID VSIZE RSS WCHAN PC NAME, and rows carry an extra
    // state column the header does not name, so NAME is the last field.
    columns = {pid: 1, ppid: 2, user: 0}
    nameFromLast = true
  }
  else {
    return []
  }

  var procs: DeviceProcess[] = []
  lines.forEach(function(line) {
    var cols = line.trim().split(/\s+/)
    var pid = toInt(cols[columns.pid])
    var ppid = toInt(cols[columns.ppid])
    var user = cols[columns.user]
    var name = nameFromLast ? cols[cols.length - 1] : cols.slice(3).join(' ')
    if (!isNaN(pid) && !isNaN(ppid) && user && name) {
      procs.push({pid, ppid, user, name})
    }
  })
  return procs
}

// The processes to kill: shell-uid orphans that were not running at `baseline`
// time, and every shell-uid process below them.
export function selectLeftoverProcesses(
  procs: DeviceProcess[]
, baseline: ReadonlySet<number>
): DeviceProcess[] {
  var children = new Map<number, DeviceProcess[]>()
  procs.forEach(function(proc) {
    var list = children.get(proc.ppid)
    if (list) {
      list.push(proc)
    }
    else {
      children.set(proc.ppid, [proc])
    }
  })

  var selected = new Map<number, DeviceProcess>()
  function add(proc: DeviceProcess) {
    if (selected.has(proc.pid) || proc.user !== SHELL_USER) {
      return
    }
    selected.set(proc.pid, proc)
    ;(children.get(proc.pid) || []).forEach(add)
  }

  procs.forEach(function(proc) {
    if (proc.ppid === 1 &&
        proc.user === SHELL_USER &&
        !baseline.has(proc.pid) &&
        KEEP_NAMES.indexOf(proc.name.split('/').pop()!) === -1) {
      add(proc)
    }
  })
  return Array.from(selected.values())
}

// TERM first so a process can clean up after itself, then KILL what is left.
// A shell-uid adb shell can only signal shell-uid processes anyway.
export function killCommand(pids: number[]): string {
  var list = pids.join(' ')
  return `kill ${list} 2>/dev/null; sleep 1; kill -9 ${list} 2>/dev/null; true`
}

export function selectNewEntries(
  baseline: ReadonlySet<string>
, current: string[]
, keep: readonly string[]
): string[] {
  return current.filter(function(path) {
    return !baseline.has(path) && keep.indexOf(path) === -1
  })
}

export function shellQuote(arg: string): string {
  return "'" + arg.replace(/'/g, "'\\''") + "'"
}
