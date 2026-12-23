// What a user leaves running or lying around on a device after a session, and
// how to recognise it without touching what STF itself runs.
//
// adb shell processes normally die with their connection. A command started in
// the background (`adb shell 'cmd &'`) outlives it: once its shell exits, it is
// reparented to init. STF's own processes (agent, minicap, minitouch, minirev,
// scrcpy, logcat) stay children of adbd for as long as STF holds their
// connection, so "uid shell, parent init, not adbd, not there at join" is what a
// session left behind.
//
// After `adb root`, adbd and everything started from its shells run as root in
// the su SELinux domain. Services that init starts never run in that domain,
// so a root orphan labelled su is a session's leftover too.

export interface DeviceProcess {
  pid: number
  ppid: number
  user: string
  name: string
  label?: string
}

// toybox ps (Android 8 and later) needs -A to list other processes than the
// caller's own. Older toolbox ps lists everything and does not know -A or -o,
// so its output is parsed by position instead.
export const PS_COMMAND = 'ps -A -o PID,PPID,USER,NAME 2>/dev/null'
export const PS_FALLBACK_COMMAND = 'ps 2>/dev/null'
// With the SELinux label, for telling root leftovers from root services.
export const PS_LABEL_COMMAND = 'ps -A -o PID,PPID,USER,LABEL,NAME 2>/dev/null'

// Whether adbd was switched to root with `adb root` (service.adb.root=1, never
// set on devices whose adbd runs as root by default), and whether it is root now.
export const ADB_ROOT_COMMAND = 'getprop service.adb.root; id -u'
// What `adb unroot` does: adbd reads the property when init restarts it.
export const UNROOT_COMMAND = 'setprop service.adb.root 0; setprop ctl.restart adbd'

export function parseAdbRoot(output: string): {requested: boolean, root: boolean} {
  var lines = output.split(/\r?\n/).map(function(line) {
    return line.trim()
  })
  // adbd ends its shells when it restarts, which looks like an empty answer
  if (!lines[1]) {
    throw new Error('No answer about the user of adb shells')
  }
  return {requested: lines[0] === '1', root: lines[1] === '0'}
}

const SHELL_USER = 'shell'
const ROOT_USER = 'root'
const ROOT_SHELL_LABEL = 'u:r:su:s0'
const KEEP_NAMES = ['adbd']

function toInt(value?: string): number {
  return value && /^\d+$/.test(value) ? Number(value) : NaN
}

function psLines(output: string): string[] {
  return output.split(/\r?\n/).filter(function(line) {
    return line.trim() !== ''
  })
}

function isToolboxHeader(header: string[]): boolean {
  return header[0] === 'USER' && header[1] === 'PID' && header[2] === 'PPID'
}

// Toolbox ps does not know -A and -o. Up to Android 6 it prints its own header
// with no rows, on Android 7 only "bad pid '-A'". Only then is plain ps a complete
// list: toybox ps without -A lists just the caller's own processes, which would
// make a partial baseline.
export function isToolboxPs(output: string): boolean {
  var first = psLines(output)[0]?.trim()
  return !!first && (first === "bad pid '-A'" || isToolboxHeader(first.split(/\s+/)))
}

export function parsePs(output: string): DeviceProcess[] {
  var lines = psLines(output)
  var header = lines.shift()?.trim().split(/\s+/)
  if (!header) {
    return []
  }

  var columns: {pid: number, ppid: number, user: number}, nameFromLast: boolean
  var labelled = false
  if (header[0] === 'PID') {
    // ps -A -o PID,PPID,USER[,LABEL],NAME: NAME is last and may contain spaces.
    columns = {pid: 0, ppid: 1, user: 2}
    nameFromLast = false
    labelled = header[3] === 'LABEL'
  }
  else if (isToolboxHeader(header)) {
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
    var name = nameFromLast ? cols[cols.length - 1] : cols.slice(labelled ? 4 : 3).join(' ')
    if (!isNaN(pid) && !isNaN(ppid) && user && name) {
      if (labelled && cols[3]) {
        procs.push({pid, ppid, user, name, label: cols[3]})
      }
      else {
        procs.push({pid, ppid, user, name})
      }
    }
  })
  return procs
}

// The processes to kill: shell-uid orphans that were not running at `baseline`
// time, and every shell-uid process below them. With `root`, for an adbd that
// runs as root, also root orphans in the su domain and everything below them.
export function selectLeftoverProcesses(
  procs: DeviceProcess[]
, baseline: ReadonlySet<number>
, root = false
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
    if (selected.has(proc.pid) || (!root && proc.user !== SHELL_USER)) {
      return
    }
    selected.set(proc.pid, proc)
    ;(children.get(proc.pid) || []).forEach(add)
  }

  procs.forEach(function(proc) {
    var fromShell = proc.user === SHELL_USER ||
      (root && proc.user === ROOT_USER && proc.label === ROOT_SHELL_LABEL)
    if (proc.ppid === 1 &&
        fromShell &&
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
