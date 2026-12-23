import {expect} from 'chai'
import r from 'rethinkdb'
import sinon from 'sinon'

import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

const tables = {
  users: {primaryKey: 'email', indexes: {adbKeys: null}}
, logs: {primaryKey: 'id'}
}
const undo = mockModule(new URL('../../lib/db/tables.js', import.meta.url), {default: tables})
const setup = (await importFresh(new URL('../../lib/db/setup.js', import.meta.url))).default
undo()

function reqlError(msg: string) {
  return Object.assign(new Error(msg + ' in: r.query()'), {msg})
}

describe('db setup', function() {
  const connection = {db: 'stf'}
  // The failures are the errors to throw, by step and in order
  let calls: string[], failures: Record<string, Error[]>

  function step(name: string) {
    return {
      run: async function(conn: unknown) {
        expect(conn).to.equal(connection)
        calls.push(name)
        const failure = failures[name]?.shift()
        if (failure) {
          throw failure
        }
        return {}
      }
    }
  }

  beforeEach(function() {
    calls = []
    failures = {}
    sinon.stub(r, 'dbCreate').callsFake(((name: string) => step('db ' + name)) as any)
    sinon.stub(r, 'tableCreate').callsFake(((name: string) => step('table ' + name)) as any)
    sinon.stub(r, 'table').callsFake(((table: string) => ({
      indexCreate: (index: string) => step(`index ${table}.${index}`)
    , indexWait: (index: string) => step(`wait ${table}.${index}`)
    })) as any)
  })

  afterEach(function() {
    sinon.restore()
  })

  const everything = ['db stf', 'table users', 'table logs', 'index users.adbKeys'
    , 'wait users.adbKeys']

  it('creates everything and resolves to the connection', async function() {
    expect(await setup(connection)).to.equal(connection)
    expect(calls).to.eql(everything)
  })

  it('goes on when everything exists', async function() {
    everything.slice(0, 4).forEach(name => {
      failures[name] = [reqlError('`x` already exists')]
    })
    expect(await setup(connection)).to.equal(connection)
    expect(calls).to.eql(everything)
  })

  ;['table logs', 'index users.adbKeys', 'wait users.adbKeys'].forEach(function(name) {
    it(`tries "${name}" again after a second without a master`, async function() {
      failures[name] = [reqlError('No master available')]
      const started = Date.now()
      expect(await setup(connection)).to.equal(connection)
      expect(calls.filter(call => call === name)).to.have.length(2)
      expect(Date.now() - started).to.be.within(950, 1900)
    })
  })

  everything.forEach(function(name) {
    it(`rejects once when "${name}" fails`, async function() {
      const failure = reqlError('Out of disk')
      failures[name] = [failure]
      let reason: unknown = null
      const unhandled = await unhandledRejections(() => setup(connection).catch((err: Error) => {
        reason = err
      }))
      expect(reason).to.equal(failure)
      expect(unhandled).to.eql([])
    })
  })

  it('handles the other tables when several fail', async function() {
    failures['table users'] = [reqlError('first')]
    failures['table logs'] = [reqlError('second')]
    let reason: any = null
    const unhandled = await unhandledRejections(() => setup(connection).catch((err: Error) => {
      reason = err
    }))
    expect(reason.msg).to.equal('first')
    expect(unhandled).to.eql([])
  })
})
