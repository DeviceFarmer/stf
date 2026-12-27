import EventEmitter, {once} from 'node:events'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import type {Socket} from 'node:net'
import {PassThrough, type Readable} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import filesystemSyrup from '../../lib/units/device/plugins/filesystem.js'
import storageSyrup from '../../lib/units/device/support/storage.js'
import {withTimeout} from '../../lib/util/timeout.js'
import wire from '../../lib/wire/index.js'
import createRouter from '../../lib/wire/router.js'

type TransactionDone = ReturnType<typeof wire.TransactionDoneMessage.decode>

// Splits a command built from single-quoted words ('a'\''b' quoting) back into its words.
function unquote(command: string): string[] {
  return (command.match(/'[^']*'(?:\\''[^']*')*/g) || []).map(function(word) {
    return word.slice(1, -1).replace(/'\\''/g, '\'')
  })
}

interface FakeDeviceOptions {
  // Paths that exist as directories.
  dirs?: string[]
  // What mv prints instead of succeeding.
  mvError?: string
}

// Mimics the adbkit calls the plugin makes against a device that keeps files in `files`.
function createFakeDevice(options: FakeDeviceOptions = {}) {
  var files = new Map<string, Buffer>()
  var dirs = new Set(options.dirs || [])
  var removed: string[] = []

  var adb = {
    push: sinon.stub().callsFake(function(serial: string, source: Readable, destination: string) {
      expect(serial).to.equal('test-device')
      var transfer = Object.assign(new EventEmitter(), {
        cancel: sinon.spy()
      , stats: {bytesTransferred: 0}
      })
      var chunks: Buffer[] = []
      source.on('data', function(chunk: Buffer) {
        chunks.push(chunk)
      })
      source.on('end', function() {
        var data = Buffer.concat(chunks)
        files.set(destination, data)
        transfer.stats.bytesTransferred = data.length
        transfer.emit('progress', transfer.stats)
      })
      source.on('error', function(err: Error) {
        transfer.emit('error', err)
      })
      return Promise.resolve(transfer)
    })
  , stat: sinon.stub().callsFake(function(serial: string, path: string) {
      var data = files.get(path)
      return data ?
        Promise.resolve({size: data.length}) :
        Promise.reject(new Error('No such file: ' + path))
    })
  , shell: sinon.stub().callsFake(function(serial: string, command: string | string[]) {
      if (Array.isArray(command)) {
        expect(command.slice(0, 2)).to.deep.equal(['rm', '-f'])
        removed.push(command[2]!)
        files.delete(command[2]!)
        return Promise.resolve(Buffer.alloc(0))
      }
      expect(command).to.match(
        /^if \[ -d '.*' \]; then echo STF_IS_DIR; else mv '.*' '.*' 2>&1 && echo STF_OK; fi$/)
      var [target, source, destination] = unquote(command) as [string, string, string]
      expect(destination).to.equal(target)
      if (dirs.has(target)) {
        return Promise.resolve(Buffer.from('STF_IS_DIR\n'))
      }
      if (options.mvError) {
        return Promise.resolve(Buffer.from(options.mvError.replace('TEMP', source) + '\n'))
      }
      files.set(destination, files.get(source)!)
      files.delete(source)
      return Promise.resolve(Buffer.from('STF_OK\n'))
    })
  , util: {
      readAll: function(output: Buffer) {
        return Promise.resolve(output)
      }
    }
  }

  return {adb, files, removed}
}

describe('device file upload', function() {
  var server: http.Server, origin: string
  var bytes = Buffer.from('hello device')
  var status = 200
  var body: Buffer | null = null

  before(function(done) {
    server = http.createServer(function(req, res) {
      var data = status === 200 ? body || bytes : Buffer.from('Not Found')
      res.statusCode = status
      res.setHeader('Content-Length', data.length)
      res.end(data)
    })
    server.listen(0, '127.0.0.1', function() {
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
      done()
    })
  })

  beforeEach(function() {
    status = 200
    body = null
  })

  after(function(done) {
    server.close(done)
  })

  function upload(
    adb: ReturnType<typeof createFakeDevice>['adb'], file: string, href = '/s/blob/id/name'
  , group = new EventEmitter()
  ) {
    var router = createRouter()
    var progress: number[] = []
    var result = new Promise<TransactionDone>(function(resolve) {
      filesystemSyrup.invoke({serial: 'test-device', storageUrl: origin}, adb, router, {
        send: function(parts: Buffer[]) {
          var envelope = wire.Envelope.decode(parts[1]!)
          if (envelope.type === wire.TransactionProgressMessage.$code) {
            progress.push(wire.TransactionProgressMessage.decode(envelope.message).progress!)
          }
          if (envelope.type === wire.TransactionDoneMessage.$code) {
            resolve(wire.TransactionDoneMessage.decode(envelope.message))
          }
        }
      }, {}, group)
    })

    router.emit(wire.FileSystemPushMessage.$code, 'test-channel', {href, file})

    return withTimeout(result, 1500).then(function(response) {
      return {response, progress}
    })
  }

  it('should push next to the target and move the file in place', async function() {
    var device = createFakeDevice()

    var {response, progress} = await upload(device.adb, '/sdcard/Download/notes.txt')
    expect(response.success).to.equal(true)
    var temp = device.adb.push.firstCall.args[2]
    expect(temp).to.match(/^\/sdcard\/Download\/\.stf-upload-[0-9a-f-]+$/)
    expect([...device.files.keys()]).to.deep.equal(['/sdcard/Download/notes.txt'])
    expect(device.files.get('/sdcard/Download/notes.txt')).to.deep.equal(bytes)
    expect(progress[0]).to.equal(0)
    expect(progress[progress.length - 1]).to.equal(100)
  })

  it('should stop when the device is released, and leave nothing behind', async function() {
    var device = createFakeDevice()
    var group = new EventEmitter()
    // Never gets to the end
    var transfer = Object.assign(new EventEmitter(), {
      cancel: sinon.spy(), stats: {bytesTransferred: 0}
    })
    device.adb.push.callsFake(function() {
      setImmediate(() => group.emit('leaving'))
      return Promise.resolve(transfer)
    })

    var {response} = await upload(device.adb, '/sdcard/a.txt', undefined, group)
    expect(response.success).to.equal(false)
    expect(response.data).to.equal('The device was released')
    sinon.assert.calledOnce(transfer.cancel)
    expect(device.removed).to.deep.equal([device.adb.push.firstCall.args[2]])
  })

  it('should not move the file in place once the device is released', async function() {
    var device = createFakeDevice()
    var group = new EventEmitter()
    // The whole file is there, and this is the check before the move
    device.adb.stat.callsFake(async function() {
      group.emit('leaving')
      return {size: bytes.length}
    })

    var {response} = await upload(device.adb, '/sdcard/a.txt', undefined, group)
    expect(response.data).to.equal('The device was released')
    expect(device.files.size).to.equal(0)
  })

  it('should store an empty file', async function() {
    body = Buffer.alloc(0)
    var device = createFakeDevice()

    var {response} = await upload(device.adb, '/sdcard/empty.txt')
    expect(response.success).to.equal(true)
    expect(device.files.get('/sdcard/empty.txt')).to.deep.equal(Buffer.alloc(0))
  })

  it('should replace an existing file', async function() {
    var device = createFakeDevice()
    device.files.set('/sdcard/a.txt', Buffer.from('old'))

    var {response} = await upload(device.adb, '/sdcard/a.txt')
    expect(response.success).to.equal(true)
    expect(device.files.get('/sdcard/a.txt')).to.deep.equal(bytes)
  })

  it('should keep a file name with quotes, spaces and shell characters intact', async function() {
    var device = createFakeDevice()
    var file = '/sdcard/it\'s a $(test) `x` ü.txt'

    var {response} = await upload(device.adb, file)
    expect(response.success).to.equal(true)
    expect([...device.files.keys()]).to.deep.equal([file])
  })

  it('should not move the file into a directory of the same name', async function() {
    var device = createFakeDevice({dirs: ['/sdcard/photos']})

    var {response} = await upload(device.adb, '/sdcard/photos')
    expect(response.success).to.equal(false)
    expect(response.data).to.equal('FS_ERROR_IS_DIR')
    expect(device.files.size).to.equal(0)
    expect(device.removed).to.have.length(1)
  })

  it('should report a failed move and remove the temporary file', async function() {
    var device = createFakeDevice({mvError: 'mv: bad \'TEMP\': Permission denied'})
    device.files.set('/sdcard/a.txt', Buffer.from('old'))

    var {response} = await upload(device.adb, '/sdcard/a.txt')
    expect(response.success).to.equal(false)
    expect(response.data).to.equal('mv: bad \'/sdcard/a.txt\': Permission denied')
    expect([...device.files.keys()]).to.deep.equal(['/sdcard/a.txt'])
    expect(device.files.get('/sdcard/a.txt')).to.deep.equal(Buffer.from('old'))
  })

  it('should report a failed download and leave the existing file alone', async function() {
    status = 404
    var device = createFakeDevice()
    device.files.set('/sdcard/a.txt', Buffer.from('old'))

    var {response} = await upload(device.adb, '/sdcard/a.txt')
    expect(response.success).to.equal(false)
    expect(response.data).to.equal('FS_ERROR_DOWNLOAD')
    expect(device.files.get('/sdcard/a.txt')).to.deep.equal(Buffer.from('old'))
    expect(device.adb.shell.calledWithMatch('test-device', sinon.match.string)).to.equal(false)
  })

  ;[
    ['a file from another host', 'http://example.com/s/blob/id/name', '/sdcard/a.txt']
  , ['a protocol-relative URL', '//example.com/s/blob/id/name', '/sdcard/a.txt']
  , ['a path outside storage', '/api/v1/user', '/sdcard/a.txt']
  , ['a path escaping storage', '/s/../api/v1/user', '/sdcard/a.txt']
  , ['an encoded path escaping storage', '/s/blob/%2e%2e%2f%2e%2e%2fapi/v1', '/sdcard/a.txt']
  , ['another storage plugin', '/s/apk/id/name', '/sdcard/a.txt']
  , ['a relative device path', '/s/blob/id/name', 'sdcard/a.txt']
  , ['a directory as the device path', '/s/blob/id/name', '/sdcard/']
  , ['a device path with a newline', '/s/blob/id/name', '/sdcard/a\nb']
  ].forEach(function([description, href, file]) {
    it('should refuse ' + description, async function() {
      var device = createFakeDevice()

      var {response} = await upload(device.adb, file!, href)
      expect(response.success).to.equal(false)
      expect(response.data).to.equal('FS_ERROR_INVALID')
      expect(device.adb.push.called).to.equal(false)
    })
  })
})

describe('device file download and folder listing', function() {
  let server: http.Server, origin: string, clock: sinon.SinonFakeTimers
    , received: string, connections: Socket[]
    , answer: (req: http.IncomingMessage, res: http.ServerResponse) => void
  const created = JSON.stringify({resources: {file: {href: '/s/blob/id/name'}}})
  const lateDevice = 'The device did not send the file in time'
  const lateStorage = 'The storage did not take the file in time'

  function takeAll(req: http.IncomingMessage, res: http.ServerResponse) {
    req.on('data', data => {
      received += data
    })
    req.on('end', () => res.writeHead(201).end(created))
  }

  beforeEach(async function() {
    received = ''
    connections = []
    answer = takeAll
    server = http.createServer((req, res) => answer(req, res))
    server.on('connection', socket => connections.push(socket))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
  })

  afterEach(async function() {
    clock.restore()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })

  // The connections are real, so give them real time between the steps of the clock
  async function pass(ms: number) {
    await new Promise(resolve => setImmediate(resolve))
    await clock.tickAsync(ms)
    await until(() => true)
  }

  async function until(done: () => boolean) {
    for (let i = 0; i < 20 || i < 2000 && !done(); ++i) {
      await new Promise(resolve => setImmediate(resolve))
    }
    expect(done()).to.equal(true)
  }

  function start(size: number, message: 'get' | 'list' = 'get') {
    const transfer = new PassThrough()
    const sync = {
      stat: sinon.stub().resolves({size})
    , readdir: sinon.stub().resolves([{name: 'a.txt'}])
    , end: sinon.spy()
    }
    const syncService = sinon.stub().resolves(sync)
    const adb = {pull: sinon.stub().resolves(transfer), client: {getDevice: () => ({syncService})}}
    const options = {serial: 'test-device', storageUrl: origin}
    const router = createRouter()
    const state = {transfer, sync, syncService, adb, response: null as TransactionDone | null, send}
    filesystemSyrup.invoke(options, adb, router, {
      send: function(parts: Buffer[]) {
        state.response = wire.TransactionDoneMessage.decode(
          wire.Envelope.decode(parts[1]!).message)
      }
    }, storageSyrup.invoke(options), new EventEmitter())
    function send() {
      if (message === 'get') {
        router.emit(wire.FileSystemGetMessage.$code, 'channel', {file: '/sdcard/a.txt'})
      }
      else {
        router.emit(wire.FileSystemListMessage.$code, 'channel', {dir: '/sdcard'})
      }
    }
    return state
  }

  async function expectFailure(state: ReturnType<typeof start>, message: string | RegExp) {
    await until(() => state.response !== null)
    expect(state.response!.success).to.equal(false)
    expect(state.response!.data).to.match(message instanceof RegExp ? message :
      new RegExp('^' + message + '$'))
  }

  async function expectClosed(state: ReturnType<typeof start>) {
    await until(() => state.transfer.destroyed && connections.every(socket => socket.destroyed))
  }

  it('should store a file that takes hours but keeps moving', async function() {
    const state = start(400)
    state.send()
    await until(() => state.adb.pull.called)
    for (let i = 0; i < 200; ++i) {
      state.transfer.write('ab')
      await clock.tickAsync(59000)
    }
    expect(state.response).to.equal(null)
    state.transfer.end()
    await until(() => state.response !== null)
    expect(state.response!.success).to.equal(true)
    expect(JSON.parse(state.response!.body!)).to.deep.equal({href: '/s/blob/id/name'})
    expect(received).to.contain('ab'.repeat(200))
    sinon.assert.calledOnce(state.sync.end)
  })

  it('should give up when the device stops sending', async function() {
    const state = start(100)
    state.send()
    await until(() => state.adb.pull.called)
    state.transfer.write('ab')
    await until(() => received.includes('ab'))
    await pass(59000)
    expect(state.response).to.equal(null)
    await pass(1000)
    await expectFailure(state, lateDevice)
    await expectClosed(state)
  })

  it('should give up when the storage stops taking the file', async function() {
    let stuck!: http.IncomingMessage
    answer = req => {
      stuck = req
    }
    const size = 30 * 1024 * 1024
    const state = start(size)
    state.send()
    await until(() => state.adb.pull.called)
    // Like adbkit, which does not wait for the reader
    state.transfer.write(Buffer.alloc(size / 2))
    await pass(1000)
    state.transfer.write(Buffer.alloc(size / 2 - 1))
    await pass(61000)
    await expectFailure(state, lateStorage)
    stuck.on('error', () => {}).resume()
    await expectClosed(state)
  })

  it('should leave the storage time to process a complete file, but not forever', async function() {
    answer = req => req.resume()
    const state = start(2)
    state.send()
    await until(() => state.adb.pull.called)
    state.transfer.end('ab')
    await until(() => state.transfer.readableEnded)
    await pass(299000)
    expect(state.response).to.equal(null)
    await pass(2000)
    await expectFailure(state, lateStorage)
    await expectClosed(state)
  })

  it('should stop reading from the device when the storage refuses the file', async function() {
    answer = (req, res) => {
      req.resume()
      res.writeHead(413).end()
    }
    const state = start(100)
    state.send()
    await until(() => state.adb.pull.called)
    state.transfer.write('ab')
    await expectFailure(state, /failed: HTTP 413$/)
    expect(state.transfer.destroyed).to.equal(true)
  })

  it('should store all of a file whose size is wrong', async function() {
    for (const size of [0, 1, 4096]) {
      received = ''
      const state = start(size)
      state.send()
      await until(() => state.adb.pull.called)
      state.transfer.end('content')
      await until(() => state.response !== null)
      expect(state.response!.success).to.equal(true)
      expect(received).to.match(/\r\n\r\ncontent\r\n--/)
    }
  })

  it('should report an error of the device, and end the upload', async function() {
    const state = start(100)
    state.send()
    await until(() => state.adb.pull.called)
    state.transfer.write('ab')
    await until(() => received.includes('ab'))
    state.transfer.destroy(new Error('device offline'))
    await expectFailure(state, /device offline$/)
    await expectClosed(state)
  })

  it('should give up on a transfer that does not start', async function() {
    const state = start(2)
    state.adb.pull.returns(new Promise(() => {}))
    state.send()
    await until(() => state.adb.pull.called)
    await pass(30000)
    await expectFailure(state, lateDevice)
  })

  for (const [message, operation, ms, error] of [
    ['get', 'stat', 30000, lateDevice]
  , ['list', 'readdir', 120000, 'The device did not list the directory in time']
  ] as const) {
    it(`should give up on ${operation}, and close its connection`, async function() {
      const state = start(2, message)
      state.sync[operation].returns(new Promise(() => {}))
      state.send()
      await until(() => state.sync[operation].called)
      await pass(ms - 1)
      expect(state.response).to.equal(null)
      sinon.assert.notCalled(state.sync.end)
      await pass(1)
      await expectFailure(state, error)
      sinon.assert.calledOnce(state.sync.end)
    })

    it(`should close a connection that opens too late for ${operation}`, async function() {
      const state = start(2, message)
      let open!: (sync: unknown) => void
      state.syncService.returns(new Promise(resolve => {
        open = resolve
      }))
      state.send()
      await pass(30000)
      await expectFailure(state, error)
      open(state.sync)
      await pass(0)
      sinon.assert.calledOnce(state.sync.end)
      sinon.assert.notCalled(state.sync[operation])
    })
  }

  it('should list a folder', async function() {
    const state = start(0, 'list')
    state.send()
    await until(() => state.response !== null)
    expect(JSON.parse(state.response!.body!)).to.deep.equal([{name: 'a.txt'}])
    sinon.assert.calledOnce(state.sync.end)
  })
})
