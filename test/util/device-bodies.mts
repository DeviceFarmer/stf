import fs from 'node:fs'

import {expect} from 'chai'

import {formatDeviceBodies, readDeviceBodies} from '../../tools/device-bodies.mts'

describe('device-bodies', function() {
  // If it fails: npm run update:device-bodies
  it('has the list of the installed html5-device-mockups', function() {
    const list = new URL('../../res/app/src/core/device-bodies/bodies.json', import.meta.url)
    expect(fs.readFileSync(list, 'utf8')).to.equal(formatDeviceBodies(readDeviceBodies()))
  })
})
