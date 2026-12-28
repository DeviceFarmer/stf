import type {Duplex, Readable} from 'stream'

export const SCRCPY_VERSION = '5.0.1'
// the socket appears once app_process runs, which takes seconds on a cold
// API 21-23 device or a fresh jar: retry until the start watchdog ends it
const CONNECT_DELAY = 100
const CONNECT_MAX_DELAY = 500
const KILL_TIMEOUT = 5000

export interface ServerAdb {
  shell(serial: string, command: string | string[]): PromiseLike<Duplex>
  openLocal(serial: string, path: string): PromiseLike<Duplex>
}

export interface ServerLog {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export interface ServerDeps {
  adb: ServerAdb
  serial: string
  log: ServerLog
}

// pkill is missing from the SDK 21-22 toolbox (exit 127): scan /proc there.
// The bracket keeps the pattern from matching this script's own command line.
export function killCommand(scid: string): string[] {
  const pattern = `scid=[${scid[0]}]${scid.slice(1)}`
  const script = `pkill -f '${pattern}'; [ $? != 127 ] || ` +
    'for p in /proc/[0-9]*; do ' +
    `case "$(cat $p/cmdline 2>/dev/null)" in *${pattern}*) kill \${p#/proc/};; esac; ` +
    'done'
  return ['sh', '-c', script]
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export function drain(stream: Readable): Promise<void> {
  return new Promise(resolve => {
    stream.on('end', resolve)
    stream.on('close', resolve)
    stream.on('error', () => resolve())
    stream.resume()
  })
}

// Closes a stream we want nothing more from; a late error must not go
// unhandled and crash the process.
export function discard(stream: Duplex | null) {
  if (!stream) {
    return
  }
  stream.on('error', () => {})
  stream.end()
  stream.destroy()
}

export async function connectServer(
  {adb, serial}: ServerDeps
, scid: string
, isDone: () => boolean
): Promise<Duplex> {
  let wait = CONNECT_DELAY
  for (;;) {
    try {
      return await adb.openLocal(serial, `localabstract:scrcpy_${scid}`)
    }
    catch (err) {
      if (!/closed/.test((err as Error).message) || isDone()) {
        throw err
      }
      await delay(wait)
      if (isDone()) {
        throw err
      }
      wait = Math.min(wait * 2, CONNECT_MAX_DELAY)
    }
  }
}

// Best-effort kill, bounded so a wedged device cannot hang stop()
export async function killServer({adb, serial, log}: ServerDeps, scid: string): Promise<void> {
  let out: Duplex | null = null
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<'timeout'>(resolve => {
    timer = setTimeout(() => resolve('timeout'), KILL_TIMEOUT)
  })
  const killed = (async() => {
    out = await adb.shell(serial, killCommand(scid))
    if (timedOut) {
      discard(out)
      return
    }
    await drain(out)
  })()
  try {
    if (await Promise.race([killed, timeout]) === 'timeout') {
      timedOut = true
      log.warn('Timed out killing scrcpy-server %s, giving up', scid)
      killed.catch(() => {})
      discard(out)
    }
  }
  catch (err) {
    log.debug('Unable to kill scrcpy-server %s: %s', scid, (err as Error).message)
  }
  finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}
