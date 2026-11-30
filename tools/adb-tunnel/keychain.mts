import {spawn} from 'node:child_process'

const item = ['-a', 'active-profile', '-s', 'com.devicefarmer.stc.authorization']
const itemNotFound = 44
const encodingPrefix = 'stc-v1:'
const maxCommandLength = 4095

type SecurityResult = {
  status: number | null
  stdout: string
  hasErrorOutput: boolean
}

type RunSecurity = (args: string[], input?: string) => Promise<SecurityResult>

async function runSecurity(args: string[], input?: string): Promise<SecurityResult> {
  if (process.platform !== 'darwin') {
    throw new Error('stc auth uses Keychain and is available on macOS')
  }

  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', args, {stdio: 'pipe'})
    let stdout = ''
    let hasErrorOutput = false

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (input === undefined) {
        stdout += chunk
      }
    })
    child.stderr.on('data', () => { hasErrorOutput = true })
    child.stdin.on('error', () => { hasErrorOutput = true })
    child.once('error', () => reject(new Error('Could not start the macOS Keychain tool')))
    child.once('close', status => resolve({status, stdout, hasErrorOutput}))
    child.stdin.end(input)
  })
}

export class Keychain {
  private readonly security: RunSecurity

  constructor(security: RunSecurity = runSecurity) {
    this.security = security
  }

  async read(): Promise<string | null> {
    const result = await this.security(['find-generic-password', ...item, '-w'])
    if (result.status === itemNotFound) {
      return null
    }
    if (result.status !== 0) {
      throw new Error('Could not read the stc login from Keychain. Check that Keychain is unlocked.')
    }
    const stored = result.stdout.replace(/\n$/, '')
    if (!stored.startsWith(encodingPrefix)) {
      throw new Error('The stc login in Keychain is invalid. Run stc auth login again.')
    }
    return Buffer.from(stored.slice(encodingPrefix.length), 'base64').toString('utf8')
  }

  async write(value: string): Promise<void> {
    // Use stdin with the interactive command reader so the password never enters argv.
    // `security find-generic-password -w` prints non-ASCII values as hex. Store
    // printable ASCII so it returns the same representation for every profile.
    const stored = encodingPrefix + Buffer.from(value, 'utf8').toString('base64')
    const command = `add-generic-password -U ${item.join(' ')} -w ${stored}\n`
    // The interactive reader has a fixed buffer. Reject oversized input before updating the item.
    if (command.length > maxCommandLength) {
      throw new Error('The stc login is too large to save in Keychain.')
    }
    const result = await this.security(['-i'], command)
    if (result.status !== 0 || result.hasErrorOutput) {
      throw new Error('Could not save the stc login in Keychain. Check that Keychain is unlocked.')
    }
  }

  async remove(): Promise<void> {
    const result = await this.security(['delete-generic-password', ...item])
    if (result.status !== 0 && result.status !== itemNotFound) {
      throw new Error('Could not remove the stc login from Keychain. Check that Keychain is unlocked.')
    }
  }
}
