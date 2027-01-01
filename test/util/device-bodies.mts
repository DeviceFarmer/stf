import fs from 'node:fs'

import {expect} from 'chai'

import {formatDeviceBodies, readDeviceBodies} from '../../tools/device-bodies.mts'

describe('device-bodies', function() {
  // If it fails: npm run update:device-bodies
  it('has the list of the installed html5-device-mockups', function() {
    const list = new URL('../../res/app/src/core/device-bodies/bodies.json', import.meta.url)
    expect(fs.readFileSync(list, 'utf8')).to.equal(formatDeviceBodies(readDeviceBodies()))
  })

  it('knows what the buttons do, also where the package does not say', function() {
    const bodies = readDeviceBodies()
    const kinds = (id: string) => bodies
      .find((body) => body.id === id)?.buttons?.map(({kind}) => kind)
    expect(kinds('iPhone17')).to.deep.equal([
      'action', 'volume-up', 'volume-down', 'power', 'camera'
    ])
    expect(kinds('galaxyS25')).to.deep.equal(['volume-up', 'volume-down', 'power'])
    expect(kinds('Pixel10')).to.deep.equal(['power', 'volume-up', 'volume-down'])
    expect(kinds('galaxyS5')).to.deep.equal([
      'volume-up', 'volume-down', 'power', 'recents', 'home', 'back'
    ])
    expect(kinds('iPadAir2')).to.deep.equal(['home'])
    expect(kinds('galaxyTabA11') ?? 'none').to.equal('none')
  })
})
