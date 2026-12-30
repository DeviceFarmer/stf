import assert from 'node:assert/strict'
import os from 'node:os'

import {isReachable, macProviderName} from '../../lib/units/ios-provider/mac-local.js'

describe('Place for local iOS devices on macOS', function() {
  it('uses the computer name, including spaces and non-ASCII characters', async function() {
    const calls: unknown[] = []
    const name = await macProviderName({}, async(binary, args) => {
      calls.push([binary, args])
      return 'Éva’s Mac Studio\n'
    })
    assert.deepEqual(calls, [['/usr/sbin/scutil', ['--get', 'ComputerName']]])
    assert.equal(name, 'Éva’s Mac Studio')
  })

  it('respects an explicit provider name without querying macOS', async function() {
    let queried = false
    const name = await macProviderName({provider: os.hostname()}, async() => {
      queried = true
      return 'Other Mac'
    })
    assert.equal(queried, false)
    assert.equal(name, os.hostname())
  })

  it('still finds the Mac when --no-provider disables Android', async function() {
    assert.equal(await macProviderName({provider: false}, async() => 'Lab Mac\n'), 'Lab Mac')
  })

  it('falls back to the hostname if scutil fails or returns no name', async function() {
    assert.equal(await macProviderName({}, async() => {
      throw new Error('scutil timed out')
    }), os.hostname())
    assert.equal(await macProviderName({}, async() => '  \n'), os.hostname())
  })
})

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
