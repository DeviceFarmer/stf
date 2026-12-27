import {once} from 'node:events'
import net from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'

import {unhandledRejections} from '../helpers/unhandled-rejections.mts'
import grouputil from '../../lib/util/grouputil.js'
import lifecycle from '../../lib/util/lifecycle.js'
import wire from '../../lib/wire/index.js'
import vnc from '../../lib/units/device/plugins/vnc/index.js'
import {onLoopback} from '../helpers/on-loopback.mts'

describe('Device VNC authentication', function() {
  let server: net.Server
    , client: net.Socket
    , listeners: Record<string, (...args: any[]) => void>
    , viewer: any
    , sockets: net.Socket[]
    , removed: string[]
    , touch: Record<string, sinon.SinonStub>

  const screen = {
    broadcastSet: {
      insert: (_id: string, added: unknown) => {
        viewer = added
      }
    , remove: () => {}
    }
  , updateProjection: () => {}
  }

  beforeEach(function() {
    sinon.stub(lifecycle, 'observe')
    listeners = {}
    viewer = null
    sockets = []
    removed = []
    touch = {touchDown: sinon.stub(), touchMove: sinon.stub(), touchUp: sinon.stub()
    , touchCommit: sinon.stub()}
  })

  afterEach(function() {
    // Ends an authentication that still waits for an answer
    listeners.join?.({})
    client.destroy()
    server.close()
    sinon.restore()
  })

  // Reads exactly the given number of bytes
  async function read(size: number) {
    for (;;) {
      const chunk = client.read(size) as Buffer | null
      if (chunk) {
        return chunk
      }
      await once(client, 'readable')
    }
  }

  // Goes through the handshake up to the response and returns what is asked for it
  async function authenticate(get: () => Promise<{group: string}>) {
    const createServer = net.createServer
    const created = sinon.stub(net, 'createServer').callsFake(
      (options: any) => onLoopback(createServer(options)))
    let sent!: (message: [string, Buffer]) => void
    const asked = new Promise<[string, Buffer]>(resolve => {
      sent = resolve
    })
    const emitter = {on: () => emitter, removeListener: () => emitter}
    await (vnc as any).invoke({serial: 'test', vncPort: 0, vncInitialSize: [600, 800]}
    , emitter, {send: sent}, screen, touch, {
        ...emitter
      , get
      , keepalive: () => {}
      , on: (name: string, listener: any) => {
          listeners[name] = listener
        }
      , removeListener: (name: string) => {
          removed.push(name)
        }
      }, {channel: 'solo'})
    server = created.lastCall.returnValue
    server.on('connection', socket => sockets.push(socket))
    client = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1')
    client.on('error', () => {})
    await read(12)
    client.write('RFB 003.008\n')
    const [types] = await read(1)
    expect([...await read(types!)]).to.deep.equal([2])
    client.write(Buffer.from([2]))
    await read(16)
    client.write(Buffer.alloc(16, 0xab))
    const [channel, data] = await asked
    expect(channel).to.equal('solo')
    return wire.JoinGroupByVncAuthResponseMessage.decode(wire.Envelope.decode(data).message)
  }

  it('asks for the owner of the password when the device is free', async function() {
    let message: any
    const unhandled = await unhandledRejections(async() => {
      message = await authenticate(() => Promise.reject(new grouputil.NoGroupError()))
    })
    expect(unhandled).to.have.length(0)
    expect(message.serial).to.equal('test')
    expect(message.response).to.equal('ab'.repeat(16))
    expect(message.currentGroup).to.equal(null)
  })

  it('tells which group has the device', async function() {
    const message = await authenticate(async() => ({group: 'taken'}))
    expect(message.currentGroup).to.equal('taken')
  })

  const taken = async() => ({group: 'taken'})
  const password = 'ab'.repeat(16)

  it('lets the client in once the password has got it the device', async function() {
    await authenticate(taken)
    listeners.autojoin!('cd'.repeat(16), false)
    listeners.autojoin!(password, true)
    expect((await read(4)).readUInt32BE(0)).to.equal(0)
    expect(viewer).to.be.an('object')
  })

  async function refused() {
    const ended = once(client, 'end')
    expect((await read(4)).readUInt32BE(0)).to.equal(1)
    client.resume()
    await ended
    expect(viewer).to.equal(null)
  }

  it('refuses the client when the device is in use', async function() {
    await authenticate(taken)
    listeners.autojoin!(password, false)
    await refused()
  })

  it('refuses the client when the device goes to somebody else', async function() {
    await authenticate(taken)
    listeners.join!({}, 'cd'.repeat(16))
    await refused()
  })

  it('refuses the client when nobody answers for 5 seconds', async function() {
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    await authenticate(taken)
    await clock.tickAsync(4999)
    expect(client.read(4)).to.equal(null)
    await clock.tickAsync(1)
    expect((await read(4)).readUInt32BE(0)).to.equal(1)
  })

  const press = Buffer.from([5, 1, 0, 1, 0, 1])
  const release = Buffer.from([5, 0, 0, 1, 0, 1])

  // A client that never closes its own side
  async function connected() {
    await authenticate(taken)
    client.allowHalfOpen = true
    listeners.autojoin!(password, true)
    await read(4)
    client.write(Buffer.from([1]))
    await read(28)
  }

  it('only ends the connection when its input can not be handled', async function() {
    const unhandled = await unhandledRejections(async() => {
      await connected()
      touch.touchDown!.onFirstCall().throws(new Error('No touch'))
      const ended = once(client, 'end')
      client.resume()
      client.write(press)
      await ended
      client.write(Buffer.concat([release, press]))
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    sinon.assert.calledOnce(touch.touchDown!)
    expect(unhandled).to.have.length(0)
  })

  it('takes no more input once the session is over', async function() {
    await connected()
    const pressed = new Promise<void>(resolve => {
      touch.touchDown!.callsFake(() => resolve())
    })
    client.write(press)
    await pressed
    const ended = new Promise(resolve => sockets[0]!.on('close', resolve))
    client.resume()
    client.write(Buffer.concat([release, press]))
    listeners.leaving!()
    await ended
    await new Promise(resolve => setTimeout(resolve, 50))
    sinon.assert.calledOnce(touch.touchDown!)
  })

  it('does not show the screen to a client that left while waiting', async function() {
    await authenticate(taken)
    const [socket] = [...sockets]
    const closed = new Promise(resolve => socket!.on('close', resolve))
    client.resetAndDestroy()
    await closed
    listeners.autojoin!(password, true)
    await new Promise(resolve => setImmediate(resolve))
    expect(viewer).to.equal(null)
  })

  it('stops listening once the client is in', async function() {
    await connected()
    expect(removed).to.include.members(['join', 'autojoin'])
  })
})
