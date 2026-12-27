import {once} from 'node:events'
import net from 'node:net'
import type {AddressInfo} from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'

import adbutil from '../../lib/util/adbutil.js'

describe('adbutil', function() {
  const sandbox = sinon.createSandbox()
  let server: net.Server, adbPort: number

  // Stands in for an ADB server that accepts the transport and the local socket.
  beforeEach(function(done) {
    server = net.createServer(socket => {
      socket.on('error', () => {})
      socket.on('data', () => socket.write('OKAY'))
    })
    server.listen(0, '127.0.0.1', () => {
      adbPort = (server.address() as AddressInfo).port
      done()
    })
  })

  afterEach(function() {
    sandbox.restore()
    server.close()
  })

  async function connect(adb: ReturnType<typeof adbutil>) {
    const conn = await adb.openLocal('serial', 'localabstract:test')
    conn.destroy()
    const tracker = await adb.trackDevices()
    tracker.end()
  }

  it('should probe idle connections and let them survive a short outage', async function() {
    if (net.Socket.prototype.setKeepAlive.length < 4) {
      this.skip()
    }
    const adb = adbutil({adbHost: '127.0.0.1', adbPort})
    const setKeepAlive = sandbox.spy(net.Socket.prototype, 'setKeepAlive')
    await connect(adb)
    expect(setKeepAlive.args).to.eql([[true, 60000, 30000, 10], [true, 60000, 30000, 10]])
  })

  it('should not probe when Node.js cannot set the probe interval', async function() {
    const setKeepAlive = sandbox.stub(net.Socket.prototype, 'setKeepAlive')
    Object.defineProperty(setKeepAlive, 'length', {value: 2, configurable: true})
    await connect(adbutil({adbHost: '127.0.0.1', adbPort}))
    sinon.assert.notCalled(setKeepAlive)
  })

  it('should close the connection when a logcat reader ends', async function() {
    const accepted = once(server, 'connection')
    const reader = await adbutil({adbHost: '127.0.0.1', adbPort}).openLogcat('phone') as any
    const [connection] = await accepted as [net.Socket]
    const closed = new Promise(resolve => connection.once('close', resolve))
    const failed = sinon.spy()
    reader.on('error', failed)

    reader.end()
    // Data that is still on its way
    connection.write('more')
    await closed
    expect(failed.called).to.equal(false)
  })

  it('should tell the logcat reader when the connection is lost', async function() {
    const accepted = once(server, 'connection')
    const reader = await adbutil({adbHost: '127.0.0.1', adbPort}).openLogcat('phone') as any
    const [connection] = await accepted as [net.Socket]
    const failed = new Promise<NodeJS.ErrnoException>(resolve => reader.once('error', resolve))

    connection.resetAndDestroy()
    expect((await failed).code).to.equal('ECONNRESET')
  })
})
