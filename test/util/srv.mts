import Bluebird from 'bluebird'
import {expect} from 'chai'

import srv from '../../lib/util/srv.js'

describe('srv.attempt', function() {
  // Callers may still use either kind
  const kinds = {native: Promise, bluebird: Bluebird as unknown as PromiseConstructor}
  Object.entries(kinds).forEach(function([name, Kind]) {
    it('should try the next record when a ' + name + ' promise asks for it', async function() {
      const tried: number[] = []
      const result = await srv.attempt([1, 2, 3], function(record) {
        tried.push(record)
        return record < 2 ? Kind.reject(new srv.NEXT()) : Kind.resolve('record ' + record)
      })
      expect(result).to.equal('record 2')
      expect(tried).to.eql([1, 2])
    })

    it('should stop at any other failure of a ' + name + ' promise', async function() {
      const tried: number[] = []
      const failure = new Error('failed')
      const err = await srv.attempt([1, 2], function(record) {
        tried.push(record)
        return Kind.reject(failure)
      }).then(() => null, reason => reason)
      expect(err).to.equal(failure)
      expect(tried).to.eql([1])
    })
  })
})
