import stream from 'node:stream'

import * as chai from 'chai'
var expect = chai.expect

import RiskyStream from '../../lib/util/riskystream.js'
import {withTimeout} from '../../lib/util/timeout.js'

describe('RiskyStream', function() {
  it('should resolve waitForEnd when the stream has already ended', async function() {
    var source = new stream.PassThrough()
    var risky = new RiskyStream(source)
    var ended = new Promise<void>(function(resolve) {
      risky.on('end', resolve)
    })

    source.end()
    source.resume()
    await ended

    expect(await withTimeout(risky.waitForEnd(), 100)).to.equal(true)
  })

  it('should resolve waitForEnd once the stream ends', function() {
    var source = new stream.PassThrough()
    var risky = new RiskyStream(source)
    var waiting = risky.waitForEnd()

    source.end()

    return waiting.then(function(ended) {
      expect(ended).to.equal(true)
    })
  })
})
