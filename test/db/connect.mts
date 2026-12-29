import {EventEmitter} from 'node:events'

import {expect} from 'chai'
import r from 'rethinkdb'
import sinon from 'sinon'

import type Db from '../../lib/db/index.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

const lifecycle = {observe: sinon.stub(), fatal: sinon.stub()}
const srv = {resolve: sinon.stub()}

class Connection extends EventEmitter {
  closed = false
  async close() {
    this.closed = true
  }
}

function driverError() {
  return new r.Error.RqlDriverError('Could not connect')
}

function tick() {
  return new Promise(resolve => setImmediate(resolve))
}

describe('db connection', function() {
  let connect: sinon.SinonStub
  const restore: (() => void)[] = []

  // Importing the module connects right away
  async function load(): Promise<typeof Db> {
    return (await importFresh(new URL('../../lib/db/index.js', import.meta.url))).default
  }

  beforeEach(function() {
    lifecycle.observe.reset()
    lifecycle.fatal.reset()
    srv.resolve.reset()
    srv.resolve.callsFake(async() => [{name: 'one', port: 1}, {name: 'two', port: 2}])
    connect = sinon.stub(r, 'connect')
    restore.push(
      mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: lifecycle})
    , mockModule(new URL('../../lib/util/srv.js', import.meta.url), {default: srv})
    )
  })

  afterEach(function() {
    connect.restore()
    restore.splice(0).forEach(undo => undo())
  })

  it('tries the next host when the driver cannot connect', async function() {
    const connection = new Connection()
    connect.callsFake(async(options: {host: string}) => {
      if (options.host === 'one') {
        throw driverError()
      }
      return connection
    })
    const db = await load()
    expect(await db.connect()).to.equal(connection)
    expect(connect.args.map(([options]) => options.host)).to.eql(['one', 'two'])
    sinon.assert.notCalled(lifecycle.fatal)
  })

  it('is fatal once no host is left, without an unhandled rejection', async function() {
    connect.callsFake(async() => {
      throw driverError()
    })
    expect(await unhandledRejections(load)).to.eql([])
    sinon.assert.calledTwice(connect)
    sinon.assert.calledOnce(lifecycle.fatal)
  })

  it('does not try the next host after any other error', async function() {
    connect.callsFake(async() => {
      throw new Error('broken')
    })
    expect(await unhandledRejections(load)).to.eql([])
    sinon.assert.calledOnce(connect)
    sinon.assert.calledOnce(lifecycle.fatal)
  })

  it('is fatal when the address cannot be resolved', async function() {
    srv.resolve.callsFake(async() => {
      throw new Error('no such name')
    })
    expect(await unhandledRejections(load)).to.eql([])
    sinon.assert.notCalled(connect)
    sinon.assert.calledOnce(lifecycle.fatal)
  })

  it('answers those who asked before it was connected, in order', async function() {
    const connection = new Connection()
    let connected!: (connection: Connection) => void
    connect.callsFake(() => new Promise(resolve => {
      connected = resolve
    }))
    const db = await load()
    const order: number[] = []
    const waiting = [1, 2, 3].map(async id => {
      expect(await db.connect()).to.equal(connection)
      order.push(id)
    })
    await tick()
    expect(order).to.eql([])
    connected(connection)
    await Promise.all(waiting)
    expect(order).to.eql([1, 2, 3])
  })

  it('connects again when the connection closes', async function() {
    const connections = [new Connection(), new Connection()]
    connect.callsFake(async() => connections[connect.callCount - 1])
    const db = await load()
    expect(await db.connect()).to.equal(connections[0])
    connections[0]!.emit('close')
    expect(await db.connect()).to.equal(connections[1])
  })

  it('closes the connection on shutdown and does not connect again', async function() {
    const connection = new Connection()
    connect.callsFake(async() => connection)
    const db = await load()
    await db.connect()
    await lifecycle.observe.firstCall.args[0]()
    expect(connection.closed).to.equal(true)
    connection.emit('close')
    await tick()
    sinon.assert.calledOnce(connect)
  })

  it('returns native promises, also for queries of the driver', async function() {
    const connection = new Connection()
    connect.callsFake(async() => connection)
    const db = await load()
    const query = {run: sinon.stub().callsFake(async() => 'result')}
    const running = db.run(query as unknown as r.Operation<string>)
    expect(running).to.be.an.instanceOf(Promise)
    expect(await running).to.equal('result')
    expect(query.run.firstCall.args[0]).to.equal(connection)
    expect(db.ensureConnectivity(() => 1)()).to.be.an.instanceOf(Promise)
  })

  it('passes the arguments and the result through ensureConnectivity', async function() {
    connect.callsFake(async() => new Connection())
    const db = await load()
    expect(await db.ensureConnectivity(async(a: number, b: number) => a + b)(1, 2)).to.equal(3)
    const failure = await db.ensureConnectivity(() => {
      throw new Error('unit failed')
    })().catch((err: Error) => err)
    expect(failure).to.have.property('message', 'unit failed')
  })
})
