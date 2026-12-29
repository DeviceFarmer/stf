import cp from 'node:child_process'
import {EventEmitter} from 'node:events'

import {expect} from 'chai'
import sinon from 'sinon'

import logger from '../../lib/util/logger.js'
import * as doctor from '../../lib/cli/doctor/index.js'
import * as fakeDevice from '../../lib/cli/generate-fake-device/index.js'
import * as fakeGroup from '../../lib/cli/generate-fake-group/index.js'
import * as fakeUser from '../../lib/cli/generate-fake-user/index.js'
import * as migrate from '../../lib/cli/migrate/index.js'
import {mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

function lib(path: string) {
  return new URL('../../lib/' + path, import.meta.url)
}

describe('database commands', function() {
  let entries: string[], exit: sinon.SinonStub, undoGenerate: (() => void)[]

  function collect(entry: {priority: number, tag: string, message: string}) {
    entries.push(`${logger.LevelLabel[entry.priority]} ${entry.message.split('\n')[0]}`)
  }

  beforeEach(function() {
    entries = []
    logger.on('entry', collect)
    exit = sinon.stub(process, 'exit')
  })

  afterEach(function() {
    logger.removeListener('entry', collect)
    sinon.restore()
  })

  // The commands load these when they run
  const generate = {fakedevice: sinon.stub(), fakegroup: sinon.stub(), fakeuser: sinon.stub()}
  before(function() {
    undoGenerate = (['fakedevice', 'fakegroup', 'fakeuser'] as const).map(name =>
      mockModule(lib(`util/${name}.js`), {default: {generate: generate[name]}}))
  })

  after(function() {
    undoGenerate.forEach(restore => restore())
  })

  ;([
    ['device', fakeDevice, generate.fakedevice]
  , ['group', fakeGroup, generate.fakegroup]
  , ['user', fakeUser, generate.fakeuser]
  ] as const).forEach(function([kind, command, fake]) {
    describe('generate-fake-' + kind, function() {
      const argv = {model: 'Some Model', number: 3, n: 3} as any

      it('creates one after another and exits', async function() {
        let running = 0
        let created = 0
        fake.callsFake(async() => {
          expect(++running).to.equal(1)
          await new Promise(resolve => setImmediate(resolve))
          --running
          return 'fake-' + ++created
        })
        await command.handler(argv)
        expect(entries).to.eql([1, 2, 3].map(n => `INF Created fake ${kind} "fake-${n}"`))
        expect(exit.args).to.eql([[0]])
        if (kind === 'device') {
          expect(fake.lastCall.args).to.eql(['Some Model'])
        }
      })

      it('creates nothing when none are asked for', async function() {
        fake.resetHistory()
        // Ends a run that would go on forever
        fake.onCall(5).rejects(new Error('does not stop'))
        await command.handler({...argv, number: 0, n: 0})
        expect(fake.callCount).to.equal(0)
        expect(entries).to.eql([])
        expect(exit.args).to.eql([[0]])
      })

      it('stops at the first failure and exits with an error', async function() {
        let calls = 0
        fake.callsFake(async() => {
          if (++calls === 2) {
            throw new Error('quota')
          }
          return 'fake'
        })
        expect(await unhandledRejections(() => command.handler(argv))).to.eql([])
        expect(calls).to.equal(2)
        expect(entries[1]).to.match(/^FTL Fake \w+ creation had an error: Error: quota$/)
        expect(exit.args).to.eql([[1]])
      })
    })
  })

  describe('migrate', function() {
    const root = {name: 'Common', owner: {name: 'admin', email: 'admin@example.com'}}
    const db = {setup: async(): Promise<unknown> => ({})}
    const dbapi = {
      getGroupByIndex: async(): Promise<unknown> => root
    , createBootStrap: sinon.stub()
    , updateBootStrap: sinon.stub()
    }
    let undo: (() => void)[]

    beforeEach(function() {
      dbapi.createBootStrap.reset()
      dbapi.updateBootStrap.reset()
      db.setup = async() => ({})
      dbapi.getGroupByIndex = async() => root
      undo = [
        mockModule(lib('db/index.js'), {default: db})
      , mockModule(lib('db/api.js'), {default: dbapi})
      ]
    })

    afterEach(function() {
      undo.forEach(restore => restore())
    })

    it('creates the built-in objects when there is no root group', async function() {
      dbapi.getGroupByIndex = async() => null
      await migrate.handler()
      sinon.assert.calledOnce(dbapi.createBootStrap)
      sinon.assert.notCalled(dbapi.updateBootStrap)
      expect(exit.args).to.eql([[0]])
    })

    it('updates the built-in objects when there is one', async function() {
      await migrate.handler()
      sinon.assert.calledOnce(dbapi.updateBootStrap)
      expect(dbapi.updateBootStrap.firstCall.args[0]).to.equal(root)
      sinon.assert.notCalled(dbapi.createBootStrap)
      expect(exit.args).to.eql([[0]])
    })

    ;(['setup', 'read'] as const).forEach(function(failing) {
      it(`exits with an error when the ${failing} fails`, async function() {
        const fail = async() => {
          throw new Error('broken')
        }
        if (failing === 'setup') {
          db.setup = fail
        }
        else {
          dbapi.getGroupByIndex = fail
        }
        expect(await unhandledRejections(() => migrate.handler())).to.eql([])
        // The process really ends at the first one
        expect(exit.firstCall.args).to.eql([1])
        expect(entries).to.eql(['FTL Migration had an error: Error: broken'])
      })
    })
  })

  describe('doctor', function() {
    // What each program prints, its exit status, or the error of starting it
    function programs(results: Record<string, string | number | Error>) {
      sinon.stub(cp, 'spawn').callsFake(((command: string) => {
        const proc = Object.assign(new EventEmitter(), {stdout: new EventEmitter()})
        const result = results[command] ??
          Object.assign(new Error('spawn ENOENT'), {code: 'ENOENT'})
        setImmediate(function() {
          if (result instanceof Error) {
            proc.emit('error', result)
            return
          }
          if (typeof result === 'string') {
            proc.stdout.emit('data', Buffer.from(result))
          }
          proc.emit('close', typeof result === 'number' ? result : 0, null)
        })
        return proc
      }) as any)
    }

    it('reports each program on its own and never rejects', async function() {
      programs({
        rethinkdb: 'rethinkdb 0.0.1~0focal (GCC)'
      , gm: 'something else'
      , protoc: 3
      , adb: Object.assign(new Error('no access'), {code: 'EACCES'})
      })
      expect(await unhandledRejections(() => doctor.handler())).to.eql([])
      expect(entries).to.include('INF Using RethinkDB 0.0.1~0focal')
      expect(entries.some(entry =>
        /^ERR RethinkDB is currently 0\.0\.1~0focal but needs to be /.test(entry))).to.equal(true)
      expect(entries).to.include('ERR GraphicsMagick version cannot be detected')
      expect(entries).to.include('ERR Exited with status 3')
      expect(entries).to.include('ERR Unexpected error checking ADB: Error: no access')
      sinon.assert.notCalled(exit)
    })

    it('names the missing program', async function() {
      programs({})
      await doctor.handler()
      expect(entries).to.include('ERR RethinkDB is not installed (`rethinkdb` is missing)')
      expect(entries).to.include('ERR ADB is not installed (`adb` is missing)')
    })
  })
})
