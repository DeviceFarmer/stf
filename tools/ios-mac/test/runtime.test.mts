import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {isLocked} from '../runtime.mts'

describe('Mac iOS runtime', () => {
  it('reads the lock state from devicectl lockState results', () => {
    const result = (passcodeRequired: boolean) => ({
      result: {deviceIdentifier: 'phone', passcodeRequired, unlockedSinceBoot: true}
    })
    assert.equal(isLocked(result(true)), true)
    assert.equal(isLocked(result(false)), false)
    assert.equal(isLocked({}), false)
  })
})
