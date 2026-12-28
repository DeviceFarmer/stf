import assert from 'node:assert/strict'

import {
  READ_SETTINGS_COMMAND
, checkDeviceSettings
, isNetworkSerial
, parseDeviceSettings
, restoreDeviceSettings
, settingsTimings
} from '../../lib/units/device/plugins/util/device-settings.js'

function output(settings: Record<string, string> = {}, size = '', density = '') {
  const values = {
    sdk: '36', airplane_mode_on: '0', wifi_on: '1', http_proxy: 'null'
  , font_scale: 'null', ...settings
  }
  return Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join('') +
    `Physical size: 1080x2400\n${size}Physical density: 420\n${density}`
}

const read = {
  airplane: '0', wifi: '1', proxy: ':0', fontScale: '1.0', size: 'reset', density: 'reset'
}
const usual = {...read, ringer: 'NORMAL'}

describe('device settings to put back', () => {
  const {airplaneMs} = settingsTimings
  before(() => {
    settingsTimings.airplaneMs = 20
  })
  after(() => {
    settingsTimings.airplaneMs = airplaneMs
  })

  it('reads them, with the default for what is not set', () => {
    assert.deepEqual(parseDeviceSettings(output()), read)
    assert.deepEqual(parseDeviceSettings(output({
      airplane_mode_on: '1', wifi_on: '3', http_proxy: 'proxy.test:8080'
    , font_scale: '1.15'
    }, 'Override size: 720x1280\n', 'Override density: 300\n').replaceAll('\n', '\r\n')), {
      airplane: '1', wifi: '0', proxy: 'proxy.test:8080', fontScale: '1.15'
    , size: '720x1280', density: '300'
    })
    assert.equal(parseDeviceSettings(output({wifi_on: '2'})).wifi, '1')
  })

  it('leaves out what cannot be read or changed', () => {
    assert.deepEqual(parseDeviceSettings(''), {})
    assert.deepEqual(parseDeviceSettings(output({sdk: '29', wifi_on: 'null'})), {
      proxy: ':0', fontScale: '1.0', size: 'reset', density: 'reset'
    })
    assert.equal(parseDeviceSettings(output({sdk: '23'})).fontScale, undefined)
  })

  it('takes only settings from a saved session', () => {
    assert.equal(checkDeviceSettings(null), null)
    assert.equal(checkDeviceSettings('wifi'), null)
    assert.deepEqual(checkDeviceSettings({
      wifi: '1', proxy: "a:1'; reboot '", size: '1x1; reboot', density: 300, ringer: '7'
    , fontScale: '1.0\nreboot', other: '1'
    }), {wifi: '1'})
    assert.deepEqual(checkDeviceSettings(usual), usual)
  })

  // Applies the commands to the live settings, as a device would
  async function restore(saved: object, live: Record<string, string>, serial = 'fixture') {
    const calls: string[] = []
    const device = {...usual, ...live} as Record<string, string>
    const shell = async(command: string) => {
      if (command === READ_SETTINGS_COMMAND) {
        const override = (name: 'size' | 'density') =>
          device[name] === 'reset' ? '' : `Override ${name}: ${device[name]}\n`
        return output({
          airplane_mode_on: device.airplane!, wifi_on: device.wifi!
        , http_proxy: device.proxy!, font_scale: device.fontScale!
        }, override('size'), override('density'))
      }
      calls.push(command)
      if (/airplane/.test(command)) {
        device.airplane = /enable/.test(command) ? '1' : '0'
        // Follows a moment later
        setTimeout(() => {
          device.wifi = device.airplane === '1' ? '3' : '1'
        }, 5)
      }
      device.size = /^wm size (.*)/.exec(command)?.[1] ?? device.size!
      device.proxy = /http_proxy '(.*)'/.exec(command)?.[1] ?? device.proxy!
      return ''
    }
    const service = {
      setWifiEnabled: async(enabled: boolean) => {
        calls.push(`wifi ${enabled}`)
        device.wifi = enabled ? '1' : '0'
      }
    , getRingerMode: async() => device.ringer!
    , setRingerMode: async(mode: number) => {
        if (mode !== 1) {
          throw new Error('no access')
        }
        device.ringer = 'VIBRATE'
      }
    }
    const result = await restoreDeviceSettings(
      serial, saved, shell, service, new AbortController().signal)
    return {calls, ...result, errors: result.errors.length}
  }

  it('changes only what is different', async() => {
    assert.deepEqual(await restore(usual, {}), {calls: [], changed: [], errors: 0, left: {}})
    assert.deepEqual(await restore({...usual, size: '720x1280'}, {proxy: '1.2.3.4:80'}), {
      calls: ["settings put global http_proxy ':0'", 'wm size 720x1280']
    , changed: ['proxy', 'size'], errors: 0, left: {}
    })
    // Also a value that STF would not put back itself
    assert.deepEqual((await restore(usual, {proxy: 'http://1.2.3.4/'})).changed, ['proxy'])
    assert.deepEqual((await restore({}, {proxy: '1.2.3.4:80'})).calls, [])
  })

  it('lets airplane mode bring back Wi-Fi, and changes it only if that is not enough', async() => {
    const off = 'cmd connectivity airplane-mode disable'
    assert.deepEqual((await restore(usual, {airplane: '1', wifi: '3'})).calls, [off])
    assert.deepEqual((await restore({...usual, wifi: '0'}, {airplane: '1', wifi: '3'})).calls,
      [off, 'wifi false'])
  })

  it('goes on after a setting that cannot be changed, and tells which it is', async() => {
    assert.deepEqual(await restore(usual, {ringer: 'SILENT', proxy: '1.2.3.4:80'}), {
      calls: ["settings put global http_proxy ':0'"]
    , changed: ['ringer', 'proxy'], errors: 1, left: {ringer: 'NORMAL'}
    })
    const {left} = await restore({...usual, ringer: 'VIBRATE'}, {ringer: 'SILENT'})
    assert.deepEqual(left, {})
    // One that cannot be read now may have been changed
    assert.deepEqual((await restore(usual, {ringer: ''})).left, {ringer: 'NORMAL'})
  })

  it('leaves the network of a device alone that adb reaches over it', async() => {
    const live = {airplane: '1', wifi: '0', proxy: '1.2.3.4:80'}
    const {changed, left} = await restore(usual, live, '192.0.2.1:5555')
    assert.deepEqual([changed, left], [['proxy'], {}])
    assert.equal(isNetworkSerial('adb-0123456789-AbCdEf._adb-tls-connect._tcp'), true)
    assert.equal(isNetworkSerial('emulator-5554'), false)
    assert.equal(isNetworkSerial('0123456789ABCDEF'), false)
  })
})
