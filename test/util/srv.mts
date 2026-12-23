import dns from 'node:dns/promises'

import {expect} from 'chai'
import sinon from 'sinon'

import srv from '../../lib/util/srv.js'

describe('srv', function() {
  const failed = (promise: Promise<unknown>) => promise.then(() => null, reason => reason)

  describe('sort', function() {
    const names = (weights: number[]) => srv.sort(weights.map((weight, i) =>
      ({name: String(i), port: 1, priority: 1, weight}))).map(({name}) => name)

    it('should keep records with weight 0', function() {
      expect(names([0])).to.eql(['0'])
      expect(names([0, 5, 0]).sort()).to.eql(['0', '1', '2'])
    })

    it('should put any of several records with weight 0 first', function() {
      const random = sinon.stub(Math, 'random')
      try {
        expect(random.returns(0) && names([0, 0])).to.eql(['0', '1'])
        expect(random.returns(0.9) && names([0, 0])).to.eql(['1', '0'])
      }
      finally {
        random.restore()
      }
    })
  })

  describe('attempt', function() {
    it('should try the next record when asked for it', async function() {
      const tried: number[] = []
      const result = await srv.attempt([1, 2, 3], async function(record) {
        tried.push(record)
        if (record < 2) {
          throw new srv.NEXT()
        }
        return 'record ' + record
      })
      expect(result).to.equal('record 2')
      expect(tried).to.eql([1, 2])
    })

    it('should stop at any other failure', async function() {
      const tried: number[] = []
      const failure = new Error('failed')
      const err = await failed(srv.attempt([1, 2], function(record) {
        tried.push(record)
        return Promise.reject(failure)
      }))
      expect(err).to.equal(failure)
      expect(tried).to.eql([1])
    })

    it('should fail when no records are left', async function() {
      const err = await failed(srv.attempt([1, 2], () => Promise.reject(new srv.NEXT())))
      expect(err.message).to.equal('No more records left to try')
    })
  })

  describe('resolve', function() {
    it('should use a plain address as it is', async function() {
      expect(await srv.resolve('tcp://127.0.0.1:7111')).to.eql([
        {url: 'tcp://127.0.0.1:7111', name: '127.0.0.1', port: '7111'}
      ])
    })

    it('should look up an srv+ address and order its records by priority', async function() {
      const lookup = sinon.stub(dns, 'resolveSrv').resolves([
        {name: 'spare.example.com', port: 7002, priority: 20, weight: 1}
      , {name: 'main.example.com', port: 7001, priority: 10, weight: 1}
      ])
      try {
        const records = await srv.resolve('srv+tcp://_stf._tcp.example.com')
        expect(lookup.args).to.eql([['_stf._tcp.example.com']])
        expect(records.map(({url}) => url)).to.eql([
          'tcp://main.example.com:7001', 'tcp://spare.example.com:7002'
        ])
      }
      finally {
        lookup.restore()
      }
    })

    it('should reject an address without a protocol', async function() {
      const err = await failed(srv.resolve('localhost'))
      expect(err.message).to.equal('Must include protocol in "localhost"')
    })
  })
})
