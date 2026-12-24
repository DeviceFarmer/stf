import {PassThrough} from 'node:stream'

import * as chai from 'chai'
var expect = chai.expect

import streamutil from '../../lib/util/streamutil.js'

describe('streamutil', function() {
  describe('NoSuchLineError', function() {
    it('should carry its message', function() {
      var err = new streamutil.NoSuchLineError('no such line')

      expect(err).to.be.an.instanceof(Error)
      expect(err.message).to.equal('no such line')
      expect(err.stack).to.match(/^NoSuchLineError: no such line/)
    })
  })

  describe('findLine', function() {
    it('should find a line and leave no listeners behind', async function() {
      const stream = new PassThrough()
      const found = streamutil.findLine(stream, /^b/)
      stream.write('abc\nbcd\n')
      expect(await found).to.equal('bcd')
      expect(stream.listenerCount('error')).to.equal(0)
    })

    it('should fail when the stream does', async function() {
      const stream = new PassThrough()
      const found = streamutil.findLine(stream, /^b/)
      stream.destroy(new Error('gone'))
      expect(await found.catch((err: Error) => err.message)).to.equal('gone')
    })
  })
})
