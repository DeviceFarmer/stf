import {parseArgs} from 'node:util'
import {Keychain} from './keychain.mts'
import {formatHelp, terminalStyle, type TerminalOutput} from './terminal.mts'
import {readToken} from './token-input.mts'

const usage = `Usage: stc auth <command>

Commands:
  login --server URL   Sign in with an STF access token and save it in Keychain.
  status              Verify the saved login with STF.
  logout              Remove the saved login from Keychain.
`
const helpFlags = new Set(['--help', '-h'])

interface Login {
  server: string
  email: string
  token: string
}

interface AuthDependencies {
  keychain: Pick<Keychain, 'read' | 'write' | 'remove'>
  promptToken: () => Promise<string>
  request: typeof fetch
  print: (message: string) => void
  stdout?: TerminalOutput
}

function farmOrigin(value: string): string {
  const url = URL.parse(value)
  if (!url || !/^https:\/\//i.test(value) || /[\s\\]/.test(value)) {
    throw new Error('Provide the farm HTTPS origin, for example https://stf.example.com')
  }
  if (url.username || url.password || url.pathname !== '/' || /[?#]/.test(value)) {
    throw new Error('Provide the farm HTTPS origin without credentials, a path, query, or fragment')
  }
  return url.origin
}

function validToken(token: unknown): token is string {
  return typeof token === 'string' && token.length <= 2048 && /^[A-Za-z0-9._~+/=-]+$/.test(token)
}

function validEmail(email: unknown): email is string {
  return typeof email === 'string' && email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email) &&
    !/\p{Cc}/u.test(email)
}

function parseLogin(saved: string): Login {
  try {
    const value: {server?: unknown, email?: unknown, token?: unknown} = JSON.parse(saved)
    if (typeof value?.server === 'string' && farmOrigin(value.server) === value.server &&
        validEmail(value.email) && validToken(value.token)) {
      return {server: value.server, email: value.email, token: value.token}
    }
  }
  catch {
    // A corrupt entry should be replaced by a successful login.
  }
  throw new Error('The saved STF login is invalid. Run stc auth login again.')
}

export async function readLogin(keychain: Pick<Keychain, 'read'> = new Keychain()): Promise<Login> {
  const saved = await keychain.read()
  if (saved === null) {
    throw new Error('No STF login is saved. Run stc auth login --server URL.')
  }
  return parseLogin(saved)
}

async function account(server: string, token: string, request: typeof fetch): Promise<string> {
  let response: Response
  try {
    response = await request(new URL('/api/v1/user', server), {
      headers: {Accept: 'application/json', Authorization: `Bearer ${token}`},
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    })
  }
  catch {
    throw new Error('Could not reach the STF API over HTTPS. Check the farm address and connection.')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 || response.status === 403) {
      throw new Error('STF rejected the access token. Create a token in STF and run stc auth login again.')
    }
    throw new Error(`STF returned HTTP ${response.status} while checking the account.`)
  }
  try {
    const result = await response.json() as {success?: unknown, user?: {email?: unknown}} | null
    if (result?.success === true && validEmail(result.user?.email)) {
      return result.user.email
    }
  }
  catch {
    // An HTML login page or another invalid response is not proof of identity.
  }
  throw new Error('The STF API returned an invalid account response.')
}

export async function auth(argv: string[], dependencies?: AuthDependencies): Promise<void> {
  const [command, ...args] = argv
  const style = terminalStyle(dependencies ? dependencies.stdout : process.stdout)
  const print = dependencies?.print ?? (message => {
    process.stdout.write(message)
  })
  if (!command || (argv.length === 1 && helpFlags.has(command))) {
    print(formatHelp(usage, style))
    return
  }
  if (command !== 'login' && command !== 'status' && command !== 'logout') {
    throw new Error('Unknown auth command. Run stc auth --help for usage.')
  }
  let options: ReturnType<typeof parseArgs>['values']
  try {
    options = parseArgs({args, options: {
      help: {type: 'boolean', short: 'h'},
      ...(command === 'login' ? {server: {type: 'string'}} : {})
    }}).values
  }
  catch {
    throw new Error(`Invalid arguments. Run stc auth ${command} --help for usage.`)
  }
  if (options.help) {
    print(formatHelp(command === 'login' ? 'Usage: stc auth login --server https://stf.example.com\n' :
      `Usage: stc auth ${command}\n`, style))
    return
  }
  if (command === 'login' && typeof options.server !== 'string') {
    throw new Error('Provide --server. Run stc auth login --help for usage.')
  }
  if (!dependencies && process.platform !== 'darwin') {
    throw new Error('STF CLI authentication requires macOS Keychain.')
  }
  const keychain = dependencies?.keychain ?? new Keychain()
  const request = dependencies?.request ?? fetch
  if (command === 'login') {
    const server = farmOrigin(options.server as string)
    const token = (await (dependencies?.promptToken ?? readToken)()).trim()
    if (!validToken(token)) {
      throw new Error('Paste a valid STF access token from STF settings.')
    }
    const email = await account(server, token, request)
    await keychain.write(JSON.stringify({server, email, token}))
    print(`${style('green', 'Logged in')} to ${style('cyan', server)} as ${email}.\n`)
  }
  else if (command === 'status') {
    const {server, email, token} = await readLogin(keychain)
    const currentEmail = await account(server, token, request)
    if (currentEmail !== email) {
      throw new Error('The STF account changed. Run stc auth login again.')
    }
    print(`${style('green', 'Logged in')} to ${style('cyan', server)} as ${email}.\n`)
  }
  else {
    await keychain.remove()
    print(`${style('green', 'Removed the local STF login from Keychain.')}\n`)
  }
}
