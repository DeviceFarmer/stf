import {expect} from 'chai'
import sinon from 'sinon'

import {TimeoutError, openWithTimeout, withTimeout} from '../../lib/util/timeout.js'

describe('timeout', function() {
  var clock: sinon.SinonFakeTimers

  beforeEach(function() {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
  })

  afterEach(function() {
    clock.restore()
  })

  it('should pass the value through and clear the timer', async function() {
    expect(await withTimeout(Promise.resolve('value'), 1000)).to.equal('value')
    expect(clock.countTimers()).to.equal(0)
  })

  it('should pass a rejection through and clear the timer', async function() {
    var failure = new Error('failure')
    var err = await withTimeout(Promise.reject(failure), 1000).catch((err: unknown) => err)
    expect(err).to.equal(failure)
    expect(clock.countTimers()).to.equal(0)
  })

  it('should reject with a TimeoutError once the time is up', async function() {
    var result = withTimeout(new Promise(function() {}), 1000).catch((err: unknown) => err)
    await clock.tickAsync(999)
    expect(clock.countTimers()).to.equal(1)
    await clock.tickAsync(1)
    var err = await result
    expect(err).to.be.an.instanceof(TimeoutError)
    expect((err as Error).name).to.equal('TimeoutError')
    expect((err as Error).message).to.equal('operation timed out')
  })

  // An unhandled native rejection takes the whole process down
  it('should handle a rejection that arrives after the timeout', async function() {
    var unhandled = sinon.spy()
    var previous = process.listeners('unhandledRejection')
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', unhandled)
    try {
      var rejectLate!: (err: Error) => void
      var result = withTimeout(new Promise(function(resolve, reject) {
        rejectLate = reject
      }), 1000).catch((err: unknown) => err)
      await clock.tickAsync(1000)
      expect(await result).to.be.an.instanceof(TimeoutError)

      rejectLate(new Error('late'))
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve => setImmediate(resolve))
      sinon.assert.notCalled(unhandled)
    }
    finally {
      process.removeListener('unhandledRejection', unhandled)
      previous.forEach(listener => process.on('unhandledRejection', listener))
    }
  })

  describe('openWithTimeout', function() {
    it('should leave a stream alone that opens in time', async function() {
      const stream = {destroy: sinon.spy()}
      expect(await openWithTimeout(Promise.resolve(stream), 1000)).to.equal(stream)
      await clock.tickAsync(1000)
      sinon.assert.notCalled(stream.destroy)
    })

    it('should close a stream that opens after the timeout', async function() {
      const stream = {destroy: sinon.spy()}
      let resolve!: (value: typeof stream) => void
      const promise = new Promise<typeof stream>(done => {
        resolve = done
      })
      const result = openWithTimeout(promise, 1000).catch((err: unknown) => err)
      await clock.tickAsync(1000)
      expect(await result).to.be.an.instanceof(TimeoutError)
      resolve(stream)
      await promise
      sinon.assert.calledOnce(stream.destroy)
    })
  })
})
