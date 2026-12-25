import {withTimeout} from '../../../../util/timeout.js'

// What the cleanup has to know about a session if the device worker does not live to see its end.
// The provider keeps it, and gives it to the next worker of the device.
export interface SessionRecord {
  // The device it is about: another one can turn up under the same serial, as emulators do
  device: string
  // Processes only mean something within the same boot
  bootId: string
  owner: string
  // What was there before the session
  packages: string[]
  pids: number[] | null
  tmpEntries: string[] | null
  // Whether adbd ran as root without anybody asking for it
  rootByDefault: boolean
  // Whether the cleanup is done, and only root may be left to remove
  cleaned: boolean
  // How often switching adbd back from root was tried
  unroots: number
  // Whether the device was reported as not available, which the next worker has to take back
  unavailable: boolean
  // Until when the session can be given back: set once it is cut off, and 0 once its release began
  restorableUntil: number | null
}

export type SessionMessage =
  {type: 'get session'} |
  {type: 'set session', record: SessionRecord | null} |
  // What to tell everyone if the worker ends before it can, as encoded for the wire
  {type: 'set farewell', message: string | null} |
  // The worker is about to end
  {type: 'stopping'}

export type SessionReply =
  {type: 'session', record: SessionRecord | null} |
  // Others were told if the device waits for the next worker, and is not to be used until then
  {type: 'stopping', restarts: boolean}

export function isSessionMessage(message: unknown): message is SessionMessage {
  const type = (message as SessionMessage | null)?.type
  return type === 'get session' || type === 'set session' || type === 'set farewell' ||
    type === 'stopping'
}

// Without a provider there is nobody to tell, but the release goes on
function ignoreFailure() {}

export function saveSession(record: SessionRecord | null) {
  // Only if there is a parent process
  process.send?.({type: 'set session', record} satisfies SessionMessage, undefined, undefined
  , ignoreFailure)
}

export function saveFarewell(message: Buffer | null) {
  process.send?.({
    type: 'set farewell', message: message && message.toString('base64')
  } satisfies SessionMessage, undefined, undefined, ignoreFailure)
}

async function ask<T extends SessionReply['type']>(
  message: SessionMessage, type: T, timeoutMs: number
) {
  type Reply = Extract<SessionReply, {type: T}>
  let listener!: (message: SessionReply | null) => void
  const reply = new Promise<Reply>((resolve, reject) => {
    listener = message => {
      if (message?.type === type) {
        resolve(message as Reply)
      }
    }
    process.on('message', listener)
    process.send!(message, undefined, undefined, error => {
      if (error) {
        reject(error)
      }
    })
  })
  try {
    return await withTimeout(reply, timeoutMs, 'The provider did not answer')
  }
  finally {
    process.removeListener('message', listener)
  }
}

export async function loadSession(): Promise<SessionRecord | null> {
  if (!process.send) {
    return null
  }
  // Without an answer it is unknown whether the device is clean, so the worker does not go on
  return (await ask({type: 'get session'}, 'session', 10000)).record
}

// Has the provider tell the others that the device has no worker for a while, and resolves to
// whether there will be a next one.
export async function announceStop(): Promise<boolean> {
  if (!process.send) {
    return false
  }
  // The provider can be gone, or busy. The worker ends all the same.
  return ask({type: 'stopping'}, 'stopping', 1000).then(({restarts}) => restarts, () => false)
}

// None of these can be changed from an adb shell, and all stay the same over a reboot
export const DEVICE_STATE_COMMAND = [
  'getprop ro.build.fingerprint', 'getprop ro.serialno', 'getprop ro.boot.qemu.avd_name'
, 'echo boot:$(cat /proc/sys/kernel/random/boot_id)'
].join('; ')

export function parseDeviceState(output: string) {
  const [device = '', bootId] = output.replace(/\r/g, '').split('boot:')
  // The connection can end early, and half an answer would look like another device
  if (bootId === undefined) {
    throw new Error('Unable to read the state of the device')
  }
  // Without a readable ID, no two boots count as the same one
  return {device: device.trim(), bootId: /^[\da-f-]{36}$/.test(bootId.trim()) ? bootId.trim() : ''}
}
