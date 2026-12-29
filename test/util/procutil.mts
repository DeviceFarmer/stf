import EventEmitter from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {expect} from 'chai'
import sinon from 'sinon'

import procutil from '../../lib/util/procutil.js'

describe('procutil', function() {
  describe('fork', function() {
    // They start processes, which can take seconds on a busy machine
    this.timeout(30000)

    let dir: string

    beforeEach(function() {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'procutil-'))
    })

    afterEach(function() {
      fs.rmSync(dir, {recursive: true})
    })

    function fork(code: string) {
      const file = path.join(dir, 'child.cjs')
      fs.writeFileSync(file, code)
      return procutil.fork(file, [])
    }

    it('should tell how the process ended', async function() {
      const listeners = process.listenerCount('SIGTERM')
      const good = fork('')
      expect(process.listenerCount('SIGTERM')).to.equal(listeners + 1)
      expect(await good).to.equal(0)
      const err = await fork('process.exit(3)').then(() => null, reason => reason)
      expect(err).to.be.an.instanceof(procutil.ExitError)
      expect(err.code).to.equal(3)
      expect(process.listenerCount('SIGTERM')).to.equal(listeners)
    })

    it('should stop a running process and one that failed', async function() {
      const running = fork('setInterval(() => {}, 1000)')
      let ended = false
      running.finally(() => {
        ended = true
      })
      await running.stop()
      expect(ended).to.equal(true)
      expect(await running).to.equal(null)
      const broken = fork('process.exit(3)')
      await broken.catch(() => {})
      await broken.stop()
    })
  })

  describe('gracefullyKill', function() {
    let clock: sinon.SinonFakeTimers

    beforeEach(function() {
      clock = sinon.useFakeTimers()
    })

    afterEach(function() {
      clock.restore()
    })

    function child(endsOn: string | null) {
      const kill = sinon.spy((signal: string) => {
        if (signal === endsOn) {
          proc.emit('exit')
        }
      })
      const proc = Object.assign(new EventEmitter(), {kill})
      return proc
    }

    it('should only ask a process that ends', async function() {
      const proc = child('SIGTERM')
      await procutil.gracefullyKill(proc as any, 1000)
      expect(proc.kill.args).to.eql([['SIGTERM']])
      expect(proc.listenerCount('exit')).to.equal(0)
    })

    it('should kill a process that does not end in time', async function() {
      const proc = child('SIGKILL')
      const killed = procutil.gracefullyKill(proc as any, 1000)
      await clock.tickAsync(999)
      expect(proc.kill.args).to.eql([['SIGTERM']])
      await clock.tickAsync(1)
      await killed
      expect(proc.kill.args).to.eql([['SIGTERM'], ['SIGKILL']])
      expect(proc.listenerCount('exit')).to.equal(0)
    })

    it('should fail when the process survives that too', async function() {
      const proc = child(null)
      const killed = procutil.gracefullyKill(proc as any, 1000).then(() => null, err => err)
      await clock.tickAsync(2000)
      expect((await killed)!.message).to.equal('operation timed out')
      expect(proc.listenerCount('exit')).to.equal(0)
    })
  })
})
