import {EventEmitter, once} from 'node:events'
import {PassThrough, Readable} from 'node:stream'
import {buffer} from 'node:stream/consumers'

import {expect} from 'chai'
import sinon from 'sinon'

import capture from '../../lib/units/device/plugins/screen/capture.js'
import streamutil from '../../lib/util/streamutil.js'

describe('screenshot', function() {
  afterEach(() => sinon.restore())

  async function start(image: Buffer) {
    const removed: string[] = []
    const adb = {
      util: {readAll: streamutil.readAll}
    , shell: sinon.spy(async(serial: string, command: string[]) => {
        removed.push(command[2]!)
        return Readable.from([])
      })
    , stat: async() => ({size: image.length})
    , pull: async() => new PassThrough().end(image)
    }
    const minicap = {run: sinon.stub().callsFake(async() => Readable.from([]))}
    const stored: {type: string, data: Buffer, meta: object}[] = []
    const storage = {
      store: async(type: string, stream: Readable, meta: object) => {
        stored.push({type, data: await buffer(stream), meta})
        return {href: '/s/image/id'}
      }
    }
    const plugin = await capture.invoke(
      ...[
        {serial: 'phone'}, adb, new EventEmitter(), {send: sinon.stub()}, storage
      , minicap, {properties: {width: 1080, height: 1920, rotation: 90}}
      ] as unknown as Parameters<typeof capture.invoke>)
    return {plugin, adb, minicap, stored, removed}
  }

  it('should store the file of minicap', async function() {
    const {plugin, minicap, stored, removed} = await start(Buffer.from('jpeg'))
    expect(await plugin.capture()).to.deep.equal({href: '/s/image/id'})
    sinon.assert.calledOnceWithExactly(
      minicap.run, 'minicap-apk', `-P 1080x1920@1080x1920/90 -s >${removed[0]}`)
    expect(stored).to.deep.equal([{
      type: 'image'
    , data: Buffer.from('jpeg')
    , meta: {filename: 'phone.jpg', contentType: 'image/jpeg', knownLength: 4}
    }])
  })

  it('should fail on an empty file, and remove it', async function() {
    const {plugin, removed} = await start(Buffer.alloc(0))
    const error = await plugin.capture().then(() => null, (err: Error) => err)
    expect(error?.message).to.equal('Empty screenshot; possibly secure screen?')
    expect(removed).to.have.length(1)
  })

  it('should give up on a capture that never ends, and end it on the device', async function() {
    const {plugin, minicap, removed} = await start(Buffer.from('jpeg'))
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    const running = new PassThrough()
    minicap.run.resolves(running)
    const closed = once(running, 'close')
    const failed = plugin.capture().then(() => null, (err: Error) => err)
    await clock.tickAsync(29000)
    expect(running.destroyed).to.equal(false)
    await clock.tickAsync(2000)
    expect((await failed)?.message).to.equal('The device did not take the screenshot in time')
    await closed
    expect(removed).to.have.length(1)
  })

  it('should answer even if the device does not remove the file', async function() {
    const {plugin, adb} = await start(Buffer.from('jpeg'))
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    adb.shell = sinon.spy(async(_serial: string, _command: string[]): Promise<Readable> =>
      new PassThrough())
    const failed = plugin.capture().then(() => null, (err: Error) => err)
    await clock.tickAsync(31000)
    expect((await failed)?.message).to.equal('The device did not remove the screenshot in time')
  })
})
