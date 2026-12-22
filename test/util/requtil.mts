import * as chai from 'chai'
var expect = chai.expect
import sinon from 'sinon'

import requtil from '../../lib/util/requtil.js'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

type ValidationErrors = ConstructorParameters<typeof requtil.ValidationError>[1]

describe('requtil', function() {
  describe('ValidationError', function() {
    it('should carry its message', function() {
      var errors = [] as unknown as ValidationErrors
      var err = new requtil.ValidationError('validation error', errors)

      expect(err).to.be.an.instanceof(Error)
      expect(err.message).to.equal('validation error')
      expect(err.errors).to.equal(errors)
      expect(err.stack).to.match(/^ValidationError: validation error/)
    })
  })

  describe('limit', function() {
    it('should run queued calls once there is room for them', async function() {
      var finish: Array<() => void> = []
      var started: number[] = []
      var limited = requtil.limit(2, function(id: number) {
        started.push(id)
        return new Promise<void>(function(resolve) {
          finish.push(resolve)
        })
      })

      limited(1)
      limited(2)
      limited(3)
      expect(started).to.eql([1, 2])

      finish[0]!()
      await new Promise(resolve => setImmediate(resolve))
      expect(started).to.eql([1, 2, 3])
    })

    it('should carry on after a call that fails', async function() {
      var write = sinon.stub(console, 'error')
      try {
        var started: number[] = []
        var limited = requtil.limit(1, function(id: number) {
          started.push(id)
          return id === 1 ? Promise.reject(new Error('failure')) : Promise.resolve()
        })

        var unhandled = await unhandledRejections(function() {
          limited(1)
          limited(2)
        })
        expect(started).to.eql([1, 2])
        expect(unhandled).to.eql([])
      }
      finally {
        write.restore()
      }
    })
  })
})
