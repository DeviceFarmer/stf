import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {batteryStatus, isLocked} from '../runtime.mts'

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
})
