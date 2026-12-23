import {once} from 'node:events'
import net from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'

import {unhandledRejections} from '../helpers/unhandled-rejections.mts'
import grouputil from '../../lib/util/grouputil.js'
import lifecycle from '../../lib/util/lifecycle.js'
import wire from '../../lib/wire/index.js'
import vnc from '../../lib/units/device/plugins/vnc/index.js'

describe('Device VNC authentication', function() {
  let server: net.Server
    , client: net.Socket

  beforeEach(function() {
    sinon.stub(lifecycle, 'observe')
  })

  afterEach(function() {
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
    const created = sinon.spy(net, 'createServer')
    let sent!: (message: [string, Buffer]) => void
    const asked = new Promise<[string, Buffer]>(resolve => {
      sent = resolve
    })
    const emitter = {on: () => emitter, removeListener: () => emitter}
    await (vnc as any).invoke({serial: 'test', vncPort: 0, vncInitialSize: [600, 800]}
    , emitter, {send: sent}, {broadcastSet: {remove: () => {}}}, {}, {...emitter, get}
    , {channel: 'solo'})
    server = created.lastCall.returnValue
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
})
