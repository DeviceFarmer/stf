import {PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import devutil from '../../lib/util/devutil.js'

describe('devutil', function() {
  const sock = 'localabstract:test'
  let clock: sinon.SinonFakeTimers

  beforeEach(function() {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
  })

  afterEach(function() {
    clock.restore()
  })

  const failed = (promise: Promise<unknown>) => promise.then(() => null, reason => reason)

  // Streams need real turns of the event loop between the timers
  async function pass(ms: number) {
    for (let step = 0; step <= ms; step += 50) {
      for (let i = 0; i < 6; ++i) {
        await new Promise(resolve => setImmediate(resolve))
      }
      if (step < ms) {
        await clock.tickAsync(50)
      }
    }
  }

  describe('local sockets', function() {
    it('should tell a used socket from an unused one', async function() {
      const conn = new PassThrough()
      const used: any = {openLocal: async() => conn}
      const unused: any = {openLocal: () => Promise.reject(new Error('closed'))}
      const offline: any = {openLocal: () => Promise.reject(new Error('device offline'))}
      expect((await failed(devutil.ensureUnusedLocalSocket(used, 'test', sock))).message)
        .to.equal(`Local socket "${sock}" should be unused`)
      expect(conn.writableEnded).to.equal(true)
      expect(await devutil.ensureUnusedLocalSocket(unused, 'test', sock)).to.equal(sock)
      expect((await failed(devutil.ensureUnusedLocalSocket(offline, 'test', sock))).message)
        .to.equal('device offline')
    })

    it('should wait until something listens', async function() {
      const conn = new PassThrough()
      const openLocal = sinon.stub().resolves(conn)
      openLocal.onCall(0).rejects(new Error('closed'))
      openLocal.onCall(1).rejects(new Error('closed'))
      const waiting = devutil.waitForLocalSocket({openLocal} as any, 'test', sock)
      await pass(150)
      sinon.assert.calledTwice(openLocal)
      await pass(50)
      expect(await waiting).to.equal(conn)
      expect((await waiting).sock).to.equal(sock)
    })

    it('should not wait after any other error', async function() {
      const openLocal = sinon.stub().rejects(new Error('device offline'))
      expect((await failed(devutil.waitForLocalSocket({openLocal} as any, 'test', sock))).message)
        .to.equal('device offline')
      sinon.assert.calledOnce(openLocal)
    })
  })

  describe('killProcsByComm', function() {
    function device(dies: (signal: number) => boolean) {
      const commands: string[] = []
      let alive = true
      const shell = async(_serial: string, command: string | unknown[]) => {
        const out = new PassThrough()
        if (Array.isArray(command)) {
          commands.push(command.join(' '))
          alive = !dies(command[1] as number)
          out.resume()
          out.end()
        }
        else {
          commands.push('ps')
          out.end('USER PID NAME\nroot 1 init\n' + (alive ? 'shell 42 minicap\n' : ''))
        }
        return out
      }
      return {commands, adb: {shell} as any, kills: () => commands.filter(line => line !== 'ps')}
    }

    it('should do nothing when there is no such process', async function() {
      const {adb, kills} = device(() => true)
      const done = devutil.killProcsByComm(adb, 'test', 'other', '/bin/other')
      await pass(0)
      await done
      expect(kills()).to.eql([])
    })

    it('should wait for the process to end', async function() {
      const {adb, kills} = device(() => true)
      const done = devutil.killProcsByComm(adb, 'test', 'minicap', '/bin/minicap')
      await pass(0)
      await done
      expect(kills()).to.eql(['kill -15 42'])
    })

    it('should kill a process that ignores the request, and stop checking', async function() {
      const {adb, commands, kills} = device(signal => signal === -9)
      let over = false
      const done = devutil.killProcsByComm(adb, 'test', 'minicap', '/bin/minicap').then(() => {
        over = true
      })
      await pass(1900)
      expect(kills()).to.eql(['kill -15 42'])
      expect(over).to.equal(false)
      await pass(200)
      await done
      expect(kills()).to.eql(['kill -15 42', 'kill -9 42'])
      const checks = commands.length
      await pass(500)
      expect(commands).to.have.length(checks)
    })

    it('should not add up checks while the process survives everything', async function() {
      const {adb, commands} = device(() => false)
      devutil.killProcsByComm(adb, 'test', 'minicap', '/bin/minicap')
      await pass(8100)
      const checks = commands.length
      await pass(1000)
      expect(commands.length - checks).to.be.within(8, 12)
    })
  })
})
