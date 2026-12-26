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
    , pull: async() => new PassThrough().end(image)
    }
    const minicap = {run: sinon.stub().callsFake(async() => Readable.from([]))}
    const stored: {type: string, data: Buffer, meta: object, timeoutMs: number}[] = []
    const storage = {
      store: async(type: string, stream: Readable, meta: object, timeoutMs: number) => {
        stored.push({type, data: await buffer(stream), meta, timeoutMs})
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
    , timeoutMs: 120000
    }])
  })

  it('should not share a file between captures at the same time', async function() {
    const {plugin, removed} = await start(Buffer.from('jpeg'))
    sinon.useFakeTimers({toFake: ['Date']})
    await Promise.all([plugin.capture(), plugin.capture()])
    expect(new Set(removed).size).to.equal(2)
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

  it('should wait for a picture on a slow connection', async function() {
    const {plugin, adb, stored} = await start(Buffer.alloc(0))
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    const transfer = new PassThrough()
    adb.pull = async() => transfer
    const done = plugin.capture()
    await clock.tickAsync(60000)
    transfer.write('jp')
    await clock.tickAsync(50000)
    transfer.end('eg')
    await done
    expect(stored.map(image => String(image.data))).to.deep.equal(['jpeg'])
  })

  it('should give up on a picture that never arrives, and remove it', async function() {
    const {plugin, adb, stored, removed} = await start(Buffer.alloc(0))
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    const transfer = new PassThrough()
    adb.pull = async() => transfer
    const failed = plugin.capture().then(() => null, (err: Error) => err)
    await clock.tickAsync(0)
    transfer.write('jp')
    await clock.tickAsync(121000)
    expect((await failed)?.message).to.equal('The device did not send the screenshot in time')
    expect(transfer.destroyed).to.equal(true)
    expect(stored).to.have.length(0)
    expect(removed).to.have.length(1)
  })

  it('should give up on a transfer that does not start, and close a late one', async function() {
    const {plugin, adb, removed} = await start(Buffer.alloc(0))
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    let open: (transfer: PassThrough) => void
    adb.pull = () => new Promise(resolve => {
      open = resolve
    })
    const failed = plugin.capture().then(() => null, (err: Error) => err)
    await clock.tickAsync(31000)
    expect((await failed)?.message).to.equal('The device did not send the screenshot in time')
    expect(removed).to.have.length(1)
    const late = new PassThrough()
    open!(late)
    await clock.tickAsync(0)
    expect(late.destroyed).to.equal(true)
  })

  it('should answer even if the device does not remove the file', async function() {
    const {plugin, adb} = await start(Buffer.from('jpeg'))
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    const stuck = new PassThrough()
    adb.shell = sinon.spy(async(_serial: string, _command: string[]): Promise<Readable> => stuck)
    const failed = plugin.capture().then(() => null, (err: Error) => err)
    await clock.tickAsync(31000)
    expect((await failed)?.message).to.equal('The device did not remove the screenshot in time')
    expect(stuck.destroyed).to.equal(true)
  })
})
