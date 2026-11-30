#!/usr/bin/env node
import {readFile} from 'node:fs/promises'
import {parseArgs} from 'node:util'
import {auth, readLogin} from './auth.mts'
import {connectTunnel, listAdbDevices} from './client.mts'
import {cellWidth, formatHelp, terminalStyle, type TerminalOutput} from './terminal.mts'

const helpFlags = new Set(['--help', '-h'])
const mainUsage = `Usage: stc <command>

STF CLI commands:
  auth                         Sign in to an STF farm and manage the saved login.
  adb list                     List devices available to your STF account for ADB.
  adb connect SERIAL           Reserve and connect an Android device to your local SDK adb.

Run stc auth --help or stc adb --help for command options.
Run stc --version to show the installed version.
`
const adbUsage = `Usage: stc adb <command>

Commands:
  list             List free and already reserved Android devices available for ADB.
  connect SERIAL   Reserve a device and connect through a verified HTTPS/WebSocket tunnel.

Run stc adb list --help or stc adb connect --help for options.
`
const listUsage = `Usage: stc adb list [--ca-file CA.pem]

Sign in first with stc auth login.
`
const connectUsage = `Usage:
  stc adb connect SERIAL [--adb /SDK/platform-tools/adb] [--local-port 0] [--ca-file CA.pem]

Sign in first with stc auth login.
Free Android devices are reserved for your account when you connect.
Use the SDK adb executable selected in Android Studio. Keep this process open; Ctrl+C disconnects.

For scripted connections, supply --server URL with --token-file FILE or STF_ACCESS_TOKEN.
The token file must have permissions 0600 on POSIX.
`

interface CliDependencies {
  readLogin: typeof readLogin
  connectTunnel: typeof connectTunnel
  listAdbDevices: typeof listAdbDevices
  print: (message: string) => void
  stdout?: TerminalOutput
}

const cliDependencies: CliDependencies = {
  readLogin, connectTunnel, listAdbDevices,
  stdout: process.stdout,
  print: message => {
    process.stdout.write(message)
  }
}

async function version(): Promise<string> {
  const metadata = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
  if (typeof metadata.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(metadata.version)) {
    throw new Error('Cannot determine the installed STF CLI version')
  }
  return metadata.version
}

export async function main(argv: string[], dependencies = cliDependencies): Promise<void> {
  const {print, stdout} = dependencies
  const style = terminalStyle(stdout)
  if (!argv.length || (argv.length === 1 && helpFlags.has(argv[0]!))) {
    print(formatHelp(mainUsage, style))
    return
  }
  if (argv.length === 1 && argv[0] === '--version') {
    print(`${style('cyan', await version())}\n`)
    return
  }
  if (argv[0] === 'auth') {
    await auth(argv.slice(1))
    return
  }
  if (argv[0] !== 'adb') {
    throw new Error('Unknown command. Run stc --help for usage.')
  }
  if (argv.length === 1 || (argv.length === 2 && helpFlags.has(argv[1]!))) {
    print(formatHelp(adbUsage, style))
    return
  }
  const command = argv[1]
  if (command !== 'connect' && command !== 'list') {
    throw new Error('Unknown ADB command. Run stc adb --help for usage.')
  }
  let args: ReturnType<typeof parseArgs>
  try {
    args = parseArgs({
      args: argv.slice(2),
      allowPositionals: command === 'connect',
      strict: true,
      options: {
        ...(command === 'connect' ? {
          server: {type: 'string'},
          'token-file': {type: 'string'},
          adb: {type: 'string'},
          'local-port': {type: 'string'}
        } : {}),
        'ca-file': {type: 'string'},
        help: {type: 'boolean', short: 'h'}
      }
    })
  }
  catch {
    throw new Error(`Invalid arguments. Run stc adb ${command} --help for usage.`)
  }
  if (args.values.help) {
    print(formatHelp(command === 'list' ? listUsage : connectUsage, style))
    return
  }
  const caFile = args.values['ca-file'] as string | undefined
  const ca = caFile ? {caFile} : {}
  if (command === 'list') {
    const {server, token} = await dependencies.readLogin()
    const devices = await dependencies.listAdbDevices({server, token, ...ca})
    if (!devices.length) {
      print(`${style('yellow', 'No devices are available for ADB.')} Check device availability in STF and try again.\n`)
      return
    }
    const rows: [string, string, string][] = [
      ['SERIAL', 'DEVICE', 'STATUS'],
      ...devices.map(({serial, name, state}): [string, string, string] =>
        [serial, name, state === 'available' ? 'Available' : 'Reserved by you'])
    ]
    if (!stdout?.isTTY) {
      print(`${rows.map(row => row.join('\t')).join('\n')}\n`)
      return
    }
    const measured = rows.map(([serial, name, status]) => ({
      serial, name, status, serialWidth: cellWidth(serial), nameWidth: cellWidth(name)
    }))
    const serialWidth = Math.max(...measured.map(row => row.serialWidth))
    const nameWidth = Math.max(...measured.map(row => row.nameWidth))
    const output = measured.map((row, index) => {
      const columns = row.serial + ' '.repeat(serialWidth - row.serialWidth + 2) +
        row.name + ' '.repeat(nameWidth - row.nameWidth + 2)
      return index === 0 ? style('bold', columns + row.status) :
        columns + style(row.status === 'Available' ? 'green' : 'cyan', row.status)
    })
    print(`${output.join('\n')}\n`)
    return
  }
  if (args.positionals.length !== 1) {
    throw new Error('Provide SERIAL. Run stc adb connect --help for usage.')
  }
  const server = args.values.server as string | undefined
  const tokenFile = args.values['token-file'] as string | undefined
  if (server === '' || tokenFile === '' || (tokenFile && !server)) {
    throw new Error('Provide an explicit --server when using --token-file.')
  }
  const rawPort = args.values['local-port'] as string | undefined
  if (rawPort !== undefined && (!/^\d{1,5}$/.test(rawPort) || Number(rawPort) > 65535)) {
    throw new Error('--local-port must be an integer between 0 and 65535')
  }
  const credentials = server ? {server, ...(tokenFile ? {tokenFile} : {})} :
    await dependencies.readLogin().then(({server, token}) => ({server, token}))
  const adb = args.values.adb as string | undefined
  const abort = new AbortController()
  let interrupted = false
  const stop = () => {
    interrupted = true
    abort.abort()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const tunnel = await dependencies.connectTunnel({
      serial: args.positionals[0]!,
      ...credentials,
      ...(adb ? {adb} : {}),
      ...ca,
      localPort: rawPort === undefined ? 0 : Number(rawPort),
      signal: abort.signal
    })
    print(`${style('green', 'Connected')} ${tunnel.serial} as ${style('cyan', tunnel.endpoint)}. Ctrl+C disconnects.\n`)
    await tunnel.closed
  }
  catch (error) {
    if (!interrupted) {
      throw error
    }
  }
  finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
}

export function reportError(error: unknown): void {
  const style = terminalStyle(process.stderr)
  process.stderr.write(`${style('red', error instanceof Error ? error.message : 'STF connection failed')}\n`)
  process.exitCode = 1
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  // Preserve the direct module form used by local tunnel verification scripts.
  const command = argv[0] === 'connect' ? ['adb', ...argv] : argv
  main(command).catch(reportError)
}
