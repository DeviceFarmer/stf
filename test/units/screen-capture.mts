import {EventEmitter, once} from 'node:events'
import {PassThrough, Readable} from 'node:stream'
import {buffer} from 'node:stream/consumers'

import jpeg from '@julusian/jpeg-turbo'
import {expect} from 'chai'
import sinon from 'sinon'

import capture, {
  parsePanelId, parseScreencap
} from '../../lib/units/device/plugins/screen/capture.js'
import streamutil from '../../lib/util/streamutil.js'

const PANEL = '4619827259835644672'
const display = (id: number, uniqueId: string) =>
  `  Display id ${id}: DisplayInfo{"Screen ${id}", displayId ${id}, displayGroupId 0, ` +
  `real 1080 x 1920, state ON, type INTERNAL, uniqueId "${uniqueId}", density 420}, isValid=true\n`
const displays = 'Displays:\n' + display(0, 'local:' + PANEL)

// What screencap writes on Android 14 for a picture of one color.
function screencap(width: number, height: number, color: number[], format = 1) {
  const header = Buffer.alloc(16)
  ;[width, height, format, 1].forEach((value, i) => header.writeUInt32LE(value, i * 4))
  return Buffer.concat([header, Buffer.alloc(width * height * 4, Buffer.from([...color, 255]))])
}

describe('screenshot', function() {
  afterEach(() => sinon.restore())

  async function start(level: number, files: {raw?: Buffer, jpg?: Buffer, displays?: string} = {}) {
    const removed: string[] = []
    const image = (path: string) => (path.endsWith('.raw') ? files.raw : files.jpg)!
    const adb = {
      util: {readAll: streamutil.readAll}
    , shell: sinon.spy(async(serial: string, command: string[]) => {
        if (command[0] === 'rm') {
          removed.push(command[2]!)
        }
        return Readable.from(command[0] === 'cmd' ? [Buffer.from(files.displays ?? displays)] : [])
      })
    , stat: async(serial: string, path: string) => ({size: image(path).length})
    , pull: async(serial: string, path: string) => {
        const transfer = new PassThrough()
        return image(path) ? transfer.end(image(path)) :
          transfer.destroy(new Error('No such file or directory'))
      }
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
        {serial: 'phone'}, adb, {level}, new EventEmitter(), {send: sinon.stub()}, storage
      , minicap, {properties: {width: 1080, height: 1920, rotation: 90}}
      ] as unknown as Parameters<typeof capture.invoke>)
    const commands = () => adb.shell.args.map(args => args[1])
    return {plugin, adb, minicap, stored, removed, commands}
  }

  it('should store a JPEG made from screencap on Android 14', async function() {
    const {plugin, minicap, stored, removed, commands} =
      await start(34, {raw: screencap(192, 108, [192, 32, 128])})
    expect(await plugin.capture()).to.deep.equal({href: '/s/image/id'})
    sinon.assert.notCalled(minicap.run)

    const file = removed[0]!
    expect(commands()[1]).to.deep.equal(['screencap', '-d', PANEL, file])
    expect(stored).to.have.length(1)
    const {type, data, meta} = stored[0]!
    expect(type).to.equal('image')
    expect(meta).to.deep.equal(
      {filename: 'phone.jpg', contentType: 'image/jpeg', knownLength: data.length})
    const picture = await jpeg.decompress(data, {format: jpeg.FORMAT_RGB})
    expect([picture.width, picture.height]).to.deep.equal([192, 108])
    ;[192, 32, 128].forEach((value, i) => expect(picture.data[i]).to.be.closeTo(value, 2))
  })

  it('should keep a screenshot that has only one color', async function() {
    const {plugin, stored} = await start(34, {raw: screencap(16, 16, [117, 117, 117])})
    await plugin.capture()
    expect(stored).to.have.length(1)
  })

  for (const level of [24, 33, 35, 36]) {
    it(`should store the file of minicap on API ${level}`, async function() {
      const {plugin, minicap, stored, removed} = await start(level, {jpg: Buffer.from('jpeg')})
      await plugin.capture()
      sinon.assert.calledOnceWithExactly(
        minicap.run, 'minicap-apk', `-P 1080x1920@1080x1920/90 -s >${removed[0]}`)
      expect(stored).to.deep.equal([{
        type: 'image'
      , data: Buffer.from('jpeg')
      , meta: {filename: 'phone.jpg', contentType: 'image/jpeg', knownLength: 4}
      }])
    })
  }

  for (const [name, files] of Object.entries({
    'the panel is unknown': {displays: 'Unknown command: get-displays\n'}
  , 'screencap fails': {raw: Buffer.alloc(0)}
  , 'screencap leaves no file': {}
  , 'the pixel format is unknown': {raw: screencap(16, 16, [0, 0, 0], 22)}
  })) {
    it(`should use minicap on Android 14 if ${name}`, async function() {
      const {plugin, minicap, stored} = await start(34, {jpg: Buffer.from('jpeg'), ...files})
      await plugin.capture()
      sinon.assert.calledOnce(minicap.run)
      expect(stored.map(image => String(image.data))).to.deep.equal(['jpeg'])
    })
  }

  it('should fail on an empty file, and remove it', async function() {
    const {plugin, removed} = await start(31, {jpg: Buffer.alloc(0)})
    const error = await plugin.capture().then(() => null, (err: Error) => err)
    expect(error?.message).to.equal('Empty screenshot; possibly secure screen?')
    expect(removed).to.have.length(1)
  })

  it('should give up on a capture that never ends, and end it on the device', async function() {
    const {plugin, minicap, removed} = await start(25)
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
    const {plugin, adb} = await start(31, {jpg: Buffer.from('jpeg')})
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    adb.shell = sinon.spy(async(_serial: string, _command: string[]): Promise<Readable> =>
      new PassThrough())
    const failed = plugin.capture().then(() => null, (err: Error) => err)
    await clock.tickAsync(31000)
    expect((await failed)?.message).to.equal('The device did not remove the screenshot in time')
  })

  it('should find the panel of the default display among several', function() {
    expect(parsePanelId('Displays:\n' + display(2, 'local:111') + display(0, 'local:222')))
      .to.equal('222')
    expect(parsePanelId('Displays:\n' + display(0, 'virtual:x') + display(2, 'local:111')))
      .to.equal(null)
  })

  it('should not accept a cut picture', function() {
    const raw = screencap(4, 2, [1, 2, 3])
    expect(parseScreencap(raw)).to.include({width: 4, height: 2})
    expect(parseScreencap(raw.subarray(0, -4))).to.equal(null)
    expect(parseScreencap(raw.subarray(0, 8))).to.equal(null)
  })
})
