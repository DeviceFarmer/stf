import assert from 'node:assert/strict'
import os from 'node:os'

import yargs from 'yargs'

import * as ios from '../../lib/cli/ios-provider/index.js'
import {
  isReachable, macProviderArgs, macProviderName
} from '../../lib/units/ios-provider/mac-local.js'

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

  it('passes the Mac and device names intact through the ios-provider CLI', async function() {
    for (const name of ['"Mac Studio"', "'Mac Studio'", '""', '-Éva’s Mac', 'Lab Mac']) {
      const providerName = await macProviderName({}, async() => name + '\n')
      const device = {udid: 'TEST01', name: '"Lab iPhone"', kind: 'real' as const}
      const args = macProviderArgs(device, {
        providerName, tokenFile: '/tmp/test.token', api: 7400, screen: 7401
      , publicOrigin: 'http://localhost:7100/', apiPort: 7106, storagePort: 7102
      , push: 'tcp://127.0.0.1:7116', sub: 'tcp://127.0.0.1:7114'
      })
      assert.equal(args[0], ios.command)
      const parsed = ios.builder(yargs(args.slice(1)).exitProcess(false)).parseSync()
      assert.equal(parsed.name, name)
      assert.equal(parsed.marketName, device.name)
      assert.equal(parsed.serial, device.udid)
    }
  })

  it('serves the screen over wss when STF is on https', function() {
    const screenUrl = (publicOrigin: string) => macProviderArgs(
      {udid: 'TEST01', name: 'Lab iPhone', kind: 'real'}
    , {
        providerName: 'Lab Mac', tokenFile: '/tmp/test.token', api: 7400, screen: 7401
      , publicOrigin, apiPort: 7106, storagePort: 7102
      , push: 'tcp://127.0.0.1:7116', sub: 'tcp://127.0.0.1:7114'
      }
    ).find(arg => arg.startsWith('--screen-url='))
    assert.match(screenUrl('https://stf.example.org')!, /wss:\/\/stf\.example\.org\/ios\//)
    assert.match(screenUrl('http://localhost:7100')!, /ws:\/\/localhost:7100\/ios\//)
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
