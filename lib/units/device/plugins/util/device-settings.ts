import type {ServicePlugin} from '../../../../types/device-plugins.js'
import {delay, withTimeout} from '../../../../util/timeout.js'
import {shellQuote} from './leftovers.js'

// What --cleanup-restore-settings puts back: only what adb shell can read, and change with effect at
// once. That leaves out the locale (saved, but only applied after a restart) and mobile data (saved
// for each SIM in a way that differs between devices). A setting that could not be read is missing.
const patterns = {
  airplane: /^[01]$/
, wifi: /^[01]$/
, ringer: /^(SILENT|VIBRATE|NORMAL)$/
, proxy: /^[\w.:[\]-]{2,300}$/
, fontScale: /^\d(\.\d{1,20})?$/
, size: /^(reset|\d{2,5}x\d{2,5})$/
, density: /^(reset|\d{2,4})$/
}

// In the order of the numbers that Android and STFService use for them
const ringerModes = ['SILENT', 'VIBRATE', 'NORMAL']

type SettingName = keyof typeof patterns
export type DeviceSettings = Partial<Record<SettingName, string>>

const names = Object.keys(patterns) as SettingName[]

export const settingsTimings = {
  // How long Wi-Fi gets to follow a change of airplane mode
  airplaneMs: 1000
  // The service can take much longer to answer, and the other settings must not wait for it
, ringerMs: 2000
}

// Drops what cannot be put back. The saved settings can come from a file that the user could change.
export function checkDeviceSettings(value: unknown): DeviceSettings | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const given = value as Record<string, unknown>
  return Object.fromEntries(names.flatMap(name => {
    const setting = given[name]
    return typeof setting === 'string' && patterns[name].test(setting) ? [[name, setting]] : []
  }))
}

// All at once, as each command takes a quarter of a second on older devices
export const READ_SETTINGS_COMMAND = 'echo "sdk=$(getprop ro.build.version.sdk)"; ' +
  'for s in airplane_mode_on wifi_on http_proxy; do ' +
  'echo "$s=$(settings get global $s)" & done; ' +
  'echo "font_scale=$(settings get system font_scale)" & ' +
  'echo "$(wm size)" & echo "$(wm density)" & wait'

// As they are, so that also a value which could not be put back counts as a change
export function parseDeviceSettings(output: string): DeviceSettings {
  const sdk = Number(/^sdk=(\d+)/m.exec(output)?.[1])
  const read = (label: string) =>
    new RegExp(`^${label}[=:] *(.*?)\\s*$`, 'm').exec(output)?.[1]
  // An override is printed after the physical value
  const display = (label: string) =>
    read(`Override ${label}`) ?? (read(`Physical ${label}`) ? 'reset' : null)
  const proxy = read('http_proxy')
  // Older versions only read it when they start
  const fontScale = sdk >= 24 ? read('font_scale') : null
  const wifi = read('wifi_on')
  const settings: Record<Exclude<SettingName, 'ringer'>, string | null | undefined> = {
    // Older versions have no command to change it
    airplane: sdk >= 30 ? read('airplane_mode_on') : null
    // 2 is on in spite of airplane mode, and 3 is off because of it
  , wifi: wifi && /^[0-3]$/.test(wifi) ? String(Number(wifi === '1' || wifi === '2')) : null
    // Only this turns a proxy off at once, removing the setting does not
  , proxy: proxy === 'null' || proxy === '' ? ':0' : proxy
  , fontScale: fontScale === 'null' ? '1.0' : fontScale
  , size: display('size')
  , density: display('density')
  }
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value))
}

type Shell = (command: string) => PromiseLike<string>

export async function readDeviceSettings(
  shell: Shell, service: Pick<ServicePlugin, 'getRingerMode'>
): Promise<DeviceSettings> {
  const [settings, ringer] = await Promise.all([
    shell(READ_SETTINGS_COMMAND).then(parseDeviceSettings)
    // Android saves this setting only some time after a change, so it is not read from there
  , withTimeout(service.getRingerMode(), settingsTimings.ringerMs).catch(() => null)
  ])
  return ringer === null ? settings : {...settings, ringer: String(ringer)}
}

// A change of these could cut off a device that adb reaches over the network
const networkSettings: SettingName[] = ['airplane', 'wifi']

export function isNetworkSerial(serial: string) {
  return /:\d+$|\._tcp\.?$/.test(serial)
}

// Also those that could not be read now
function changedSettings(serial: string, saved: DeviceSettings, live: DeviceSettings) {
  return names.filter(name => saved[name] && saved[name] !== live[name] &&
    !(isNetworkSerial(serial) && networkSettings.includes(name)))
}

// Puts back the settings that are not as they were saved. Resolves to what was changed, and to those
// saved ones that did not come back.
export async function restoreDeviceSettings(
  serial: string
, saved: DeviceSettings
, shell: Shell
, service: Pick<ServicePlugin, 'getRingerMode' | 'setRingerMode' | 'setWifiEnabled'>
, signal: AbortSignal
) {
  const read = () => readDeviceSettings(shell, service)
  const restore: Record<SettingName, (value: string) => PromiseLike<unknown>> = {
    // Before Wi-Fi, which it changes too
    airplane: value =>
      shell(`cmd connectivity airplane-mode ${value === '1' ? 'enable' : 'disable'}`)
  , wifi: value => service.setWifiEnabled(value === '1', signal)
  , ringer: value => service.setRingerMode(ringerModes.indexOf(value), signal)
  , proxy: value => shell(`settings put global http_proxy ${shellQuote(value)}`)
  , fontScale: value => shell(`settings put system font_scale ${value}`)
  , size: value => shell(`wm size ${value}`)
  , density: value => shell(`wm density ${value}`)
  }
  const changed: SettingName[] = []
  const errors: unknown[] = []
  let live = await read()
  for (const name of names) {
    if (name === 'wifi' && changed.includes('airplane')) {
      await delay(settingsTimings.airplaneMs)
      live = await read()
    }
    if (live[name] && changedSettings(serial, saved, live).includes(name)) {
      signal.throwIfAborted()
      changed.push(name)
      try {
        await restore[name](saved[name]!)
      }
      catch (err) {
        errors.push(err)
      }
    }
  }
  const left = changedSettings(serial, saved, changed.length ? await read() : live)
  return {
    changed
  , errors
  , left: Object.fromEntries(left.map(name => [name, saved[name]])) as DeviceSettings
  }
}
