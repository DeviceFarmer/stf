import EventEmitter from 'node:events'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import type {Readable} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import filesystemSyrup from '../../lib/units/device/plugins/filesystem.js'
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
