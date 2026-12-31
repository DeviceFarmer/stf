import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {batteryStatus, deviceInfo, interfaceRotation, isLocked, pictureRotation, shrinkOptions} from '../runtime.mts'

describe('Mac iOS runtime', () => {
  it('reads the battery from the values of lockdown', () => {
    assert.deepEqual(batteryStatus({
      BatteryCurrentCapacity: 81, BatteryIsCharging: false, ExternalConnected: true
    , FullyCharged: false, HasBattery: true
    }), {level: 81, charging: false, externalPower: true, full: false})
    assert.equal(batteryStatus({}), null)
    assert.equal(batteryStatus({BatteryCurrentCapacity: -1}), null)
  })

  it('reads the lock state from devicectl lockState results', () => {
    const result = (passcodeRequired: boolean) => ({
      result: {deviceIdentifier: 'phone', passcodeRequired, unlockedSinceBoot: true}
    })
    assert.equal(isLocked(result(true)), true)
    assert.equal(isLocked(result(false)), false)
    assert.equal(isLocked({}), false)
  })

  it('reads the device details of Xcode 26 and of newer versions', () => {
    const info = {ProductType: 'iPhone12,1', ProductVersion: '27.0', DeviceName: 'Lab iPhone'}
    const hardware = {marketingName: 'iPhone 11', productType: 'iPhone12,1'}
    assert.deepEqual(deviceInfo({result: {properties: {
      hardware, software: {osVersionNumber: {stringValue: '27.0'}}, state: {name: 'Lab iPhone'}
    }}}, 'TEST01'), info)
    assert.deepEqual(deviceInfo({result: {
      hardwareProperties: hardware, deviceProperties: {name: 'Lab iPhone', osVersionNumber: '27.0'}
    }}, 'TEST01'), info)
    assert.deepEqual(deviceInfo({}, 'TEST01')
    , {ProductType: 'iPhone', ProductVersion: 'unknown', DeviceName: 'TEST01'})
  })

  it('reads which way up a simulator shows its interface from its first screen', () => {
    const screens = (name: string) => `(1) LCD:\n        UI Orientation: ${name}\n    (2) TVOut:\n        UI Orientation: Ambiguous\n`
    assert.deepEqual(['Portrait', 'Landscape Right', 'Portrait Upside Down', 'Landscape Left', 'Ambiguous']
      .map(name => interfaceRotation(screens(name))), [0, 90, 180, 270, null])
    assert.equal(interfaceRotation(''), null)
  })

  it('believes the shape of a picture over what was told of it', () => {
    const upright = {width: 1640, height: 2360}
    const sideways = {width: 2360, height: 1640}
    assert.equal(pictureRotation(upright, [180, 0, 90]), 180)
    assert.equal(pictureRotation(sideways, [270, 90, 0]), 270)
    // Told before the screen turned
    assert.equal(pictureRotation(sideways, [180, 270, 180]), 270)
    // The screen has yet to turn
    assert.equal(pictureRotation(sideways, [0, 0, 270]), 270)
    assert.equal(pictureRotation(upright, [null, 90, 180]), 180)
    assert.equal(pictureRotation(sideways, [null, 0, 0]), 90)
  })

  it('shrinks a large streamed picture and never enlarges a small one', () => {
    assert.deepEqual(shrinkOptions({width: 1640, height: 2360}), ['-Z', '1600'])
    assert.deepEqual(shrinkOptions({width: 2360, height: 1640}), ['-Z', '1600'])
    assert.deepEqual(shrinkOptions({width: 750, height: 1334}), [])
    assert.deepEqual(shrinkOptions(null), [])
  })
})
