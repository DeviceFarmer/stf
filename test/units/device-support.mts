import http from 'node:http'
import {once} from 'node:events'
import type {AddressInfo} from 'node:net'
import {Readable} from 'node:stream'

import adbkit from '@devicefarmer/adbkit'
import {expect} from 'chai'
import sinon from 'sinon'

import type {DeviceOptions, Storage} from '../../lib/types/device.js'
import logger from '../../lib/util/logger.js'
import zmqutil from '../../lib/util/zmqutil.js'
import wireutil from '../../lib/wire/util.js'
import {importFresh} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

// Modules remember what they resolved to, so each test loads its own
async function load(name: string, options: object) {
  const syrup = (await importFresh(
    new URL('../../lib/units/device/support/' + name + '.js', import.meta.url))).default
  return syrup.consume({serial: 'phone', adbHost: '127.0.0.1', adbPort: 1
    , bootCompleteTimeout: 1000, ...options} as unknown as DeviceOptions)
}

const failure = (promise: Promise<unknown>) => promise.then(() => null, (err: Error) => err)

describe('device support', function() {
  let clock: sinon.SinonFakeTimers | null
  const device = {waitBootComplete: sinon.stub(), getProperties: sinon.stub()}
  const entries: string[] = []
  const collect = (entry: {message: string}) => entries.push(entry.message)

  beforeEach(function() {
    clock = null
    entries.length = 0
    device.waitBootComplete.reset()
    device.waitBootComplete.resolves(true)
    device.getProperties.reset()
    sinon.stub(adbkit.Adb, 'createClient').returns({getDevice: () => device} as unknown as
      ReturnType<typeof adbkit.Adb.createClient>)
    logger.on('entry', collect)
  })

  afterEach(function() {
    logger.removeListener('entry', collect)
    sinon.restore()
  })

  function fakeTime() {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval'
      , 'clearInterval']})
    return clock
  }

  describe('adb', function() {
    it('should be ready once the device has booted, and say so while it waits', async function() {
      const time = fakeTime()
      let booted: (value: boolean) => void
      device.waitBootComplete.returns(new Promise(resolve => {
        booted = resolve
      }))
      const loaded = load('adb', {})
      await new Promise(resolve => setImmediate(resolve))
      await time.tickAsync(2000)
      const waiting = () => entries.filter(entry => entry.includes('Waiting for boot')).length
      expect(waiting()).to.equal(2)

      booted!(true)
      expect(await loaded).to.have.property('getProperties')
      await time.tickAsync(5000)
      expect(waiting()).to.equal(2)
    })

    const unanswered = () => entries.filter(entry =>
      entry.includes('Device "phone" did not answer'))

    it('should stop waiting for the boot after the time limit, and say so', async function() {
      device.waitBootComplete.callsFake(({signal}) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
      }))
      const err = await failure(load('adb', {bootCompleteTimeout: 20}))
      expect(err!.name).to.equal('TimeoutError')
      expect(unanswered()).to.have.length(1)
      expect(unanswered()[0]).to.include('within 0.02 s').and.to.include('reboot the device')
    })

    it('should fail when the device does not boot', async function() {
      device.waitBootComplete.rejects(new Error('not booted'))
      expect((await failure(load('adb', {})))!.message).to.equal('not booted')
      expect(unanswered()).to.eql([])
    })
  })

  describe('properties', function() {
    it('should be those of the device', async function() {
      device.getProperties.resolves({'ro.product.model': 'Phone'})
      expect(await load('properties', {})).to.eql({'ro.product.model': 'Phone'})
    })

    it('should give up after 10 seconds, and ignore a later failure', async function() {
      const time = fakeTime()
      let refuse: (err: Error) => void
      device.getProperties.returns(new Promise((resolve, reject) => {
        refuse = reject
      }))
      let err: Error | null = null
      expect(await unhandledRejections(async function() {
        const failed = failure(load('properties', {})).then(result => {
          err = result
        })
        while (!device.getProperties.called) {
          await new Promise(resolve => setImmediate(resolve))
        }
        await time.tickAsync(9999)
        expect(err).to.equal(null)
        await time.tickAsync(1)
        await failed
        refuse!(new Error('device gone'))
      })).to.eql([])
      expect(err!.name).to.equal('TimeoutError')
    })
  })

  ;['push', 'sub'].forEach(function(type) {
    describe(type, function() {
      const socket = {connect: sinon.stub(), subscribe: sinon.stub()}

      beforeEach(function() {
        socket.connect.reset()
        socket.subscribe.reset()
        sinon.stub(zmqutil, 'socket').withArgs(type as 'push' | 'sub')
          .returns(socket as unknown as ReturnType<typeof zmqutil.socket>)
      })

      it('should connect to each endpoint', async function() {
        const endpoints = ['tcp://127.0.0.1:7270', 'tcp://127.0.0.1:7271']
        expect(await load(type, {endpoints: {[type]: endpoints}})).to.equal(socket)
        expect(socket.connect.args).to.eql(endpoints.map(endpoint => [endpoint]))
        expect(socket.subscribe.args).to.eql(type === 'sub' ? [[wireutil.global]] : [])
      })

      it('should fail when it cannot connect', async function() {
        socket.connect.throws(new Error('cannot connect'))
        const err = await failure(load(type, {endpoints: {[type]: ['tcp://127.0.0.1:7270']}}))
        expect(err!.message).to.equal('cannot connect')
      })

      // The first is refused by the unit, the second makes the URL parser throw
      ;['no-protocol', 'tcp://%zz@a'].forEach(function(endpoint) {
        it('should fail for the invalid ' + endpoint, async function() {
          let err: Error | null = null
          expect(await unhandledRejections(async function() {
            err = await failure(load(type, {endpoints: {[type]: [endpoint, endpoint]}}))
          })).to.eql([])
          expect(err).to.be.an('error')
          expect(socket.subscribe.callCount).to.equal(0)
        })
      })
    })
  })

  describe('storage', function() {
    let server: http.Server, answer: [number, string]

    before(async function() {
      server = http.createServer(function(req, res) {
        req.resume().on('end', function() {
          res.writeHead(answer[0]).end(answer[1])
        })
      }).listen(0, '127.0.0.1')
      await once(server, 'listening')
    })

    after(function() {
      server.close()
    })

    async function store(port = (server.address() as AddressInfo).port) {
      const storage: Storage = await load('storage', {storageUrl: 'http://127.0.0.1:' + port + '/'})
      return storage.store('blob', Readable.from([Buffer.from('abc')])
      , {filename: 'a.bin', knownLength: 3})
    }

    it('should return the stored file', async function() {
      answer = [201, '{"resources": {"file": {"href": "/s/blob/1"}}}']
      expect(await store()).to.eql({href: '/s/blob/1'})
    })

    it('should fail when the storage refuses, talks nonsense or is down', async function() {
      expect(await unhandledRejections(async function() {
        answer = [500, '']
        expect((await failure(store()))!.message).to.include('HTTP 500')
        answer = [201, 'oops']
        expect(await failure(store())).to.be.instanceOf(SyntaxError)
        expect(await failure(store(1))).to.have.property('code', 'ECONNREFUSED')
      })).to.eql([])
    })
  })
})
