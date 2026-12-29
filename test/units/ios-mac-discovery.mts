import assert from 'node:assert/strict'

import {isReachable} from '../../lib/units/ios-provider/mac-local.js'

describe('iPhone discovery on macOS', function() {
  it('takes a phone on USB that no program uses yet', function() {
    assert.equal(isReachable({state: 'disconnected', transportType: 'wired'}), true)
  })

  it('takes a connected phone, or one without a reported state', function() {
    assert.equal(isReachable({state: 'connected', transportType: 'wired'}), true)
    assert.equal(isReachable({}), true)
  })

  it('leaves out an unplugged phone and one that is only on the network', function() {
    assert.equal(isReachable({state: 'unavailable'}), false)
    assert.equal(isReachable({state: 'disconnected', transportType: 'localNetwork'}), false)
  })
})
