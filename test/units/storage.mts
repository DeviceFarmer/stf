import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import diagnostics from 'node:diagnostics_channel'
import {once} from 'node:events'
import fsCallbacks from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import {createRequire} from 'node:module'
import net, {type AddressInfo} from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {buffer} from 'node:stream/consumers'

import {expect} from 'chai'
import express from 'express'
import type * as Formidable from 'formidable'
import sinon from 'sinon'
import s3sdk from '@aws-sdk/client-s3'
import ApkReader from '@devicefarmer/adbkit-apkreader'

import requtil from '../../lib/util/requtil.js'
import Storage from '../../lib/util/storage.js'
import deviceStorageSyrup from '../../lib/units/device/support/storage.js'
import {requireUser} from '../../lib/units/storage/from-url.js'
import readApkManifest from '../../lib/units/storage/plugins/apk/task/manifest.js'
import getImage from '../../lib/units/storage/plugins/image/task/get.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {onLoopback} from '../helpers/on-loopback.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

interface UploadFile {
  field?: string
  name: string
  bytes: Buffer<ArrayBuffer> | string
}

interface Resource {
  id: string
  name: string
  href: string
}

interface UploadResult {
  success: boolean
  resources: Record<'file' | 'first' | 'second', Resource>
}

interface S3Input {
  Body: AsyncIterable<Buffer>
  ContentLength: number
  Metadata: Record<string, string>
  Key: string
}

const require = createRequire(import.meta.url)
var formidable: typeof Formidable = require('formidable')

// Also ends requests that a failed test left waiting
function closeServer(server: http.Server) {
  return new Promise(function(resolve) {
    server.close(resolve)
    server.closeAllConnections()
  })
}

['temp', 's3'].forEach(function(backend) {
  describe('storage-' + backend + ' multipart uploads', function() {
    // They wait for the disk, which can stall for seconds on a busy machine
    this.timeout(10000)

    var directory: string, server: http.Server, origin: string, storage: Storage
      , sandbox: sinon.SinonSandbox, converted: sinon.SinonStub, send: sinon.SinonStub
      , api: http.Server, apiStatus: number, asked: http.IncomingMessage[]
    var bytes = Buffer.from([0, 255, 42, 13, 10])
    var app = Buffer.from('PK\x03\x04 the rest of an app')
    var contentType = 'application/vnd.android.package-archive'

    before(async function() {
      directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-multipart-'))
      sandbox = sinon.createSandbox()
      converted = sinon.stub().callsFake(function(options) {
        return Promise.resolve(options.file)
      })

      var IncomingForm = formidable.IncomingForm
      sandbox.stub(formidable, 'IncomingForm').callsFake(function(options) {
        return new IncomingForm(Object.assign({}, options, {uploadDir: directory}))
      })

      if (backend === 's3') {
        var objects = new Map<string, Buffer>()
        send = sandbox.stub(s3sdk.S3Client.prototype, 'send').callsFake(async function(command) {
          var input = command.input as unknown as S3Input
          if (command instanceof s3sdk.PutObjectCommand) {
            var chunks: Buffer[] = []
            for await (var chunk of input.Body) {
              chunks.push(chunk)
            }
            var body = Buffer.concat(chunks)
            expect(input.ContentLength).to.equal(body.length)
            expect(input.Metadata.plugin).to.equal('apk')
            expect(input.Metadata).to.have.property('name')
            objects.set(input.Key, body)
            return {}
          }
          expect(command).to.be.instanceOf(s3sdk.GetObjectCommand)
          return {Body: Readable.from([objects.get(input.Key)])}
        })
      }

      var restoreStorage = mockModule(new URL('../../lib/util/storage.js', import.meta.url), {
        default: function() {
          storage = new Storage()
          return storage
        }
      })
      var restoreBundle = mockModule(new URL('../../lib/util/bundletool.js', import.meta.url), {
        default: converted
      })

      api = http.createServer(function(req, res) {
        asked.push(req)
        res.writeHead(apiStatus).end('{}')
      })
      await new Promise<void>(function(resolve) {
        api.listen(0, '127.0.0.1', resolve)
      })

      var createServer = http.createServer
      var capture = sandbox.stub(http, 'createServer').callsFake(function(app) {
        server = onLoopback(createServer.call(http, app))
        return server
      })
      try {
        var unit = await importFresh(
          new URL('../../lib/units/storage/' + backend + '.js', import.meta.url)
        )
        unit.default({
          port: 0
        , maxFileSize: 16
        , saveDir: directory
        , cacheDir: directory
        , region: 'us-east-1'
        , bucket: 'multipart-test'
        , apiUrl: 'http://127.0.0.1:' + (api.address() as AddressInfo).port
        })
      }
      finally {
        capture.restore()
        restoreStorage()
        restoreBundle()
      }
      await new Promise<void>(function(resolve) {
        server.once('listening', resolve)
      })
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    })

    beforeEach(function() {
      apiStatus = 200
      asked = []
    })

    after(async function() {
      await closeServer(api)
      if (server) {
        await closeServer(server)
      }
      if (storage) {
        storage.stop()
      }
      sandbox.restore()
      // A failed download may still be removing its partial file
      await fs.rm(directory, {recursive: true, force: true, maxRetries: 5})
    })

    it('should give a big file hours to arrive', function() {
      expect(server.requestTimeout).to.be.at.least(12 * 60 * 60 * 1000)
    })

    async function upload(files: UploadFile[]) {
      var form = new FormData()
      files.forEach(function(file) {
        form.append(file.field || 'file', new Blob([file.bytes], {type: contentType}), file.name)
      })
      return fetch(origin + '/s/upload/apk', {method: 'POST', body: form})
    }

    async function read(resource: Resource) {
      var response = await fetch(origin + resource.href.replace('/s/apk/', '/s/blob/'))
      expect(response.status).to.equal(200)
      return Buffer.from(await response.arrayBuffer())
    }

    it('should round-trip binary bytes and preserve the resource name', async function() {
      var response = await upload([{name: 'sample.apk', bytes: bytes}])
      expect(response.status).to.equal(201)
      var resource = (await response.json() as UploadResult).resources.file
      var name = backend === 'temp' ?
        crypto.createHash('md5').update('sample.apk').digest('hex') : 'sample.apk'
      expect(resource.name).to.equal(name)
      expect(resource.href).to.equal('/s/apk/' + resource.id + '/' + name)
      expect(await read(resource)).to.deep.equal(bytes)
      if (backend === 'temp') {
        var blob = await fetch(origin + resource.href.replace('/s/apk/', '/s/blob/'))
        expect(blob.headers.get('content-type')).to.equal(contentType)
        await blob.arrayBuffer()
      }
    })

    it('should only let the browser show a stored file', async function() {
      var uploaded = await upload([{name: 'page.html', bytes: '<p>'}])
      var {file} = (await uploaded.json() as UploadResult).resources
      for (var query of ['', '?download']) {
        var response = await fetch(origin + file.href.replace('/s/apk/', '/s/blob/') + query)
        expect(await response.text()).to.equal('<p>')
        expect(response.headers.get('content-security-policy'))
          .to.match(/default-src 'none'.*sandbox$/)
        expect(response.headers.get('x-content-type-options')).to.equal('nosniff')
      }
    })

    it('should keep the last file when a field is repeated', async function() {
      var response = await upload([
        {name: 'first.apk', bytes: 'first'}
      , {name: 'second.apk', bytes: 'second'}
      ])
      expect(response.status).to.equal(201)
      expect(await read((await response.json() as UploadResult).resources.file))
        .to.deep.equal(Buffer.from('second'))
    })

    it('should retain files submitted under different fields', async function() {
      var response = await upload([
        {field: 'first', name: 'first.apk', bytes: 'first'}
      , {field: 'second', name: 'second.apk', bytes: 'second'}
      ])
      expect(response.status).to.equal(201)
      var resources = (await response.json() as UploadResult).resources
      expect(await read(resources.first)).to.deep.equal(Buffer.from('first'))
      expect(await read(resources.second)).to.deep.equal(Buffer.from('second'))
    })

    it('should accept an empty file', async function() {
      var response = await upload([{name: 'empty.apk', bytes: ''}])
      expect(response.status).to.equal(201)
      expect(await read((await response.json() as UploadResult).resources.file)).to.have.length(0)
    })

    async function uploadPart(headers: string) {
      return fetch(origin + '/s/upload/apk', {
        method: 'POST'
      , headers: {'Content-Type': 'multipart/form-data; boundary=x'}
      , body: '--x\r\nContent-Disposition: form-data; name="file"\r\n' + headers +
          '\r\n\r\nabc\r\n--x--\r\n'
      })
    }

    it('should accept a file without a name', async function() {
      var response = await uploadPart('Content-Type: application/octet-stream')
      expect(response.status).to.equal(201)
      var resource = (await response.json() as UploadResult).resources.file
      if (backend === 'temp') {
        expect(await read(resource)).to.deep.equal(Buffer.from('abc'))
      }
    })

    it('should answer a part it cannot decode with a server error', async function() {
      var response = await uploadPart('Content-Transfer-Encoding: 7bit')
      expect(response.status).to.equal(500)
      expect(await response.json()).to.deep.equal({success: false, error: 'ServerError'})
    })

    it('should reject files beyond the configured size limit', async function() {
      var response = await upload([{name: 'large.apk', bytes: Buffer.alloc(17)}])
      expect(response.status).to.equal(413)
      expect((await response.json() as UploadResult).success).to.equal(false)
    })

    it('should apply the size limit to the total upload', async function() {
      var response = await upload([
        {field: 'first', name: 'first.apk', bytes: Buffer.alloc(10)}
      , {field: 'second', name: 'second.apk', bytes: Buffer.alloc(10)}
      ])
      expect(response.status).to.equal(413)
      expect((await response.json() as UploadResult).success).to.equal(false)
    })

    it('should accept the device request client and return a readable stream', async function() {
      var client = deviceStorageSyrup.invoke({storageUrl: origin + '/'})
      var resource = await client.store('apk', Readable.from([bytes]), {
        filename: 'device.apk'
      , contentType: contentType
      , knownLength: bytes.length
      })
      var chunks: Buffer[] = []
      await getImage(resource.href.replace('/s/apk/', '/s/blob/'), {
        storageUrl: origin + '/'
      }).then(function(stream) {
        return new Promise(function(resolve, reject) {
          stream.on('data', function(chunk) {
            chunks.push(chunk)
          })
          stream.on('error', reject)
          stream.on('end', resolve)
        })
      })
      expect(Buffer.concat(chunks)).to.deep.equal(bytes)
    })

    ;[
      {type: 'application/octet-stream', status: 415}
    , {type: 'application/json', status: 415}
    , {type: 'application/x-www-form-urlencoded', status: 415}
    , {type: 'application/x-unknown', status: 415}
    , {type: '', status: 400}
    , {type: 'multipart/form-data', status: 400}
    ].forEach(function({type, status}) {
      it('should refuse an upload with the content type "' + type + '"', async function() {
        var before = await fs.readdir(directory)
        var response = await fetch(origin + '/s/upload/apk', {
          method: 'POST'
        , headers: type ? {'Content-Type': type} : {}
        , body: Buffer.from('{"longer": "than the size limit"}')
        })
        expect(response.status).to.equal(status)
        expect(await response.json()).to.deep.equal({success: false, error: 'InvalidUpload'})
        await expectNoNewFiles(before)
      })
    })

    ;['application/json', 'multipart/form-data; boundary=x'].forEach(function(type) {
      it('should refuse an empty upload with the content type "' + type + '"', async function() {
        var response = await fetch(origin + '/s/upload/apk', {
          method: 'POST'
        , headers: {'Content-Type': type}
        })
        expect(response.status).to.equal(400)
        expect(await response.json()).to.deep.equal({success: false, error: 'InvalidUpload'})
      })
    })

    async function downloadFrom(url?: string) {
      return fetch(origin + '/s/download/apk', {
        method: 'POST'
      , headers: {'Content-Type': 'application/json'}
      , body: JSON.stringify({url: url})
      })
    }

    // The unit may answer before it removes the file
    async function expectNoNewFiles(before: string[]) {
      var added: string[] = []
      for (var i = 0; i < 300; i++) {
        added = (await fs.readdir(directory)).filter(name => !before.includes(name))
        if (!added.length) {
          return
        }
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      expect(added).to.eql([])
    }

    function parts(sizes: number[]) {
      return sizes.map((size, i) => '--x\r\nContent-Disposition: form-data; name="file' + i +
        '"; filename="a.apk"\r\nContent-Type: ' + contentType + '\r\n\r\n' + 'z'.repeat(size) +
        '\r\n').join('')
    }

    it('should remove every file of a form over the size limit', async function() {
      var before = await fs.readdir(directory)
      var response = await fetch(origin + '/s/upload/apk', {
        method: 'POST'
      , headers: {'Content-Type': 'multipart/form-data; boundary=x'}
      , body: parts([17, 1, 1, 1]) + '--x--\r\n'
      })
      expect(response.status).to.equal(413)
      // The files could still be about to appear
      await new Promise(resolve => setTimeout(resolve, 100))
      await expectNoNewFiles(before)
    })

    it('should remove the files of a malformed form', async function() {
      var before = await fs.readdir(directory)
      var response = await fetch(origin + '/s/upload/apk', {
        method: 'POST'
      , headers: {'Content-Type': 'multipart/form-data; boundary=x'}
      , body: parts([3]) + '--x\r\nBad@Header: 1\r\n\r\nabc\r\n--x--\r\n'
      })
      expect(response.status).to.equal(400)
      // The files could still be about to appear
      await new Promise(resolve => setTimeout(resolve, 100))
      await expectNoNewFiles(before)
    })

    it('should remove the files of an upload the client aborts', async function() {
      var before = await fs.readdir(directory)
      var opened = 0
      var open = fsCallbacks.open
      // As on a busy disk, where the client can be gone before the file exists
      var stub = sinon.stub(fsCallbacks, 'open').callsFake(function(...args: unknown[]) {
        opened++
        setTimeout(() => (open as (...args: unknown[]) => void)(...args), 50)
      } as typeof open)
      try {
        var client = net.connect((server.address() as AddressInfo).port, '127.0.0.1')
        client.on('error', function() {})
        client.write('POST /s/upload/apk HTTP/1.1\r\nHost: localhost\r\nContent-Length: 1000\r\n' +
          'Content-Type: multipart/form-data; boundary=x\r\n\r\n' + parts([3, 3]))
        for (var i = 0; i < 200 && opened < 2; i++) {
          await new Promise(resolve => setTimeout(resolve, 5))
        }
        client.destroy()
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      finally {
        stub.restore()
      }
      expect(opened).to.equal(2)
      await expectNoNewFiles(before)
    })

    type Callback = (err: Error | null, ...results: unknown[]) => void

    // Files still get closed when that fails
    function failing(operation: 'open' | 'write' | 'writev' | 'close') {
      var original = fsCallbacks[operation] as (...args: unknown[]) => void
      return sinon.stub(fsCallbacks, operation).callsFake(function(...args: unknown[]) {
        var callback = args.pop() as Callback
        var err = Object.assign(new Error('ENOSPC: no space left on device'), {code: 'ENOSPC'})
        if (operation === 'close') {
          original(...args, () => callback(err))
          return
        }
        setTimeout(callback, 20, err)
      } as never)
    }

    ([['open'], ['write', 'writev'], ['close']] as const).forEach(function(operations) {
      it('should fail when the disk refuses to ' + operations[0] + ' a file', async function() {
        var before = await fs.readdir(directory)
        var stored = send?.callCount
        var stubs = operations.map(failing)
        try {
          // As text it arrives in one piece, so the form is parsed before the disk answers
          var response = await fetch(origin + '/s/upload/apk', {
            method: 'POST'
          , headers: {'Content-Type': 'multipart/form-data; boundary=x'}
          , body: parts([5]) + '--x--\r\n'
          })
          expect(response.status).to.equal(500)
          expect(await response.json()).to.deep.equal({success: false, error: 'ServerError'})
        }
        finally {
          stubs.forEach(stub => stub.restore())
        }
        expect(send?.callCount).to.equal(stored)
        await expectNoNewFiles(before)
      })
    })

    it('should store nothing when one of several files cannot be written', async function() {
      var before = await fs.readdir(directory)
      var stored = send?.callCount
      var original = fsCallbacks.write as (...args: unknown[]) => void
      var stub = sinon.stub(fsCallbacks, 'write').callsFake(function(...args: unknown[]) {
        if (String(args[1]) !== 'second') {
          original(...args)
          return
        }
        setTimeout(args.pop() as Callback, 20, new Error('ENOSPC: no space left on device'))
      } as never)
      try {
        var response = await upload([
          {field: 'first', name: 'first.apk', bytes: 'first'}
        , {field: 'second', name: 'second.apk', bytes: 'second'}
        ])
        expect(response.status).to.equal(500)
      }
      finally {
        stub.restore()
      }
      expect(send?.callCount).to.equal(stored)
      await expectNoNewFiles(before)
    })

    // Sends a form over the size limit, and then more of it than fits in the socket buffers
    function oversized(rest: number) {
      var client = net.connect((server.address() as AddressInfo).port, '127.0.0.1')
      var result = {answer: '', error: null as Error | null, ended: false}
      client.on('data', chunk => {
        result.answer += chunk
      })
      client.on('end', () => {
        result.ended = true
      })
      client.on('error', err => {
        result.error = err
      })
      var head = parts([10]).slice(0, -2)
      // What looks like a boundary splits the data, so that a piece within the limit is still
      // being written when the next one exceeds it
      var first = head + '\r\n--x' + 'z'.repeat(20)
      var length = first.length + rest
      client.write('POST /s/upload/apk HTTP/1.1\r\nHost: localhost\r\nContent-Length: ' + length +
        '\r\nContent-Type: multipart/form-data; boundary=x\r\n\r\n' + first)
      var closed = new Promise<void>(function(resolve, reject) {
        client.on('close', () => resolve())
        setTimeout(reject, 4000, new Error('The connection stays open')).unref()
      })
      return {client, result, closed}
    }

    it('should go on reading an upload over the size limit while it writes', async function() {
      this.timeout(5000)
      var stubs = (['write', 'writev'] as const).map(function(operation) {
        var original = fsCallbacks[operation] as (...args: unknown[]) => void
        return sinon.stub(fsCallbacks, operation).callsFake(function(...args: unknown[]) {
          setTimeout(() => original(...args), 50)
        } as never)
      })
      var rest = 20 * 1024 * 1024
      var {client, result, closed} = oversized(rest)
      try {
        client.write(Buffer.alloc(rest))
        await closed
      }
      finally {
        client.destroy()
        stubs.forEach(stub => stub.restore())
      }
      expect(result.answer).to.match(/^HTTP\/1\.1 413 /)
      expect(result.answer).to.match(/\{"success":false,"error":"FileTooLarge"\}$/)
      expect(result.error).to.equal(null)
      expect(result.ended).to.equal(true)
    })

    it('should not read an endless upload over the size limit forever', async function() {
      this.timeout(5000)
      var original = globalThis.setTimeout
      var stub = sinon.stub(globalThis, 'setTimeout').callsFake(function(
        callback: () => void, delay?: number
      ) {
        return original(callback, delay === 30000 ? 100 : delay)
      } as never)
      var {client, result, closed} = oversized(1e12)
      var more = setInterval(() => client.write(Buffer.alloc(1024)), 5)
      try {
        await closed
      }
      finally {
        clearInterval(more)
        client.destroy()
        stub.restore()
      }
      expect(result.answer).to.match(/^HTTP\/1\.1 413 /)
      expect(result.answer).to.match(/\{"success":false,"error":"FileTooLarge"\}$/)
    })

    if (backend === 's3') {
      it('should remove the local copy of an uploaded file', async function() {
        var before = await fs.readdir(directory)
        var response = await upload([{name: 'sample.apk', bytes: bytes}])
        expect(response.status).to.equal(201)
        await expectNoNewFiles(before)
      })

      it('should remove the local copies of a field sent twice', async function() {
        var before = await fs.readdir(directory)
        var response = await upload([
          {name: 'first.apk', bytes: 'first'}
        , {name: 'second.apk', bytes: 'second'}
        ])
        expect(response.status).to.equal(201)
        await expectNoNewFiles(before)
      })

      it('should remove every local copy when S3 refuses one of the files', async function() {
        var before = await fs.readdir(directory)
        var bodies: Readable[] = []
        send.onCall(send.callCount).callsFake(async function(command) {
          bodies.push(command.input.Body)
          throw new Error('Access Denied')
        })
        var response = await upload([
          {field: 'first', name: 'first.apk', bytes: 'first'}
        , {field: 'second', name: 'second.apk', bytes: 'second'}
        ])
        expect(response.status).to.equal(500)
        expect(await response.json()).to.deep.equal({success: false, error: 'ServerError'})
        await expectNoNewFiles(before)
        expect(bodies.map(body => body.destroyed)).to.eql([true])
      })

      it('should remove a downloaded file that S3 refuses', async function() {
        var source = http.createServer(function(req, res) {
          res.end(app)
        })
        await new Promise<void>(function(resolve) {
          source.listen(0, '127.0.0.1', resolve)
        })
        try {
          var before = await fs.readdir(directory)
          send.onCall(send.callCount).rejects(new Error('Access Denied'))
          var response = await downloadFrom(
            'http://127.0.0.1:' + (source.address() as AddressInfo).port + '/app.apk')
          expect(response.status).to.equal(500)
          await expectNoNewFiles(before)
        }
        finally {
          await new Promise(function(resolve) {
            source.close(resolve)
          })
        }
      })

      it('should close the response when S3 drops the connection midway', async function() {
        send.onCall(send.callCount).resolves({Body: Readable.from((async function*() {
          yield bytes
          await new Promise(resolve => setTimeout(resolve, 20))
          throw new Error('aborted')
        })())})
        var response = await fetch(origin + '/s/blob/some-id/app.apk')
        expect(response.status).to.equal(200)
        var error = await response.arrayBuffer().then(() => null, err => err)
        expect(error).to.be.an.instanceOf(TypeError)
      })
    }

    it('should store an app downloaded from a URL', async function() {
      var source = http.createServer(function(req, res) {
        res.end(app)
      })
      await new Promise<void>(function(resolve) {
        source.listen(0, '127.0.0.1', resolve)
      })
      try {
        var url = 'http://127.0.0.1:' + (source.address() as AddressInfo).port + '/app.apk'
        var before = await fs.readdir(directory)
        var response = await downloadFrom(url)
        expect(response.status).to.equal(201)
        var resource = (await response.json() as {resource: Resource}).resource
        expect(resource.name).to.equal(crypto.createHash('md5').update(url).digest('hex'))
        expect(await read(resource)).to.deep.equal(app)
        if (backend === 's3') {
          await expectNoNewFiles(before)
        }
      }
      finally {
        await new Promise(function(resolve) {
          source.close(resolve)
        })
      }
    })

    // What a download answers, and how often its source was asked
    async function downloadBody(body: string | Buffer, headers = {}) {
      var hits = 0
      var source = http.createServer(function(req, res) {
        hits++
        res.end(body)
      })
      await new Promise<void>(function(resolve) {
        source.listen(0, '127.0.0.1', resolve)
      })
      try {
        var response = await fetch(origin + '/s/download/apk', {
          method: 'POST'
        , headers: {'Content-Type': 'application/json', ...headers}
        , body: JSON.stringify({
            url: 'http://127.0.0.1:' + (source.address() as AddressInfo).port + '/app.apk'
          })
        })
        var error = (await response.json() as {error?: string}).error
        return {status: response.status, error, hits}
      }
      finally {
        await closeServer(source)
      }
    }

    const notApps = ['<html>a page</html>', 'PK', '']
    notApps.forEach(function(body) {
      it('should refuse and remove "' + body + '" from a URL', async function() {
        var before = await fs.readdir(directory)
        expect(await downloadBody(body))
          .to.eql({status: 400, error: 'InvalidDownload', hits: 1})
        await expectNoNewFiles(before)
      })
    })

    it('should ask the API who wants a download', async function() {
      expect((await downloadBody(app, {Cookie: 'ssid=me', Authorization: 'Bearer token'})).status)
        .to.equal(201)
      expect(asked.map(req => [req.url, req.headers.cookie, req.headers.authorization]))
        .to.eql([['/api/v1/user', 'ssid=me', 'Bearer token']])
    })

    const refusals = [
      [401, 401, 'Unauthorized'], [403, 401, 'Unauthorized'], [500, 503, 'ServiceUnavailable']
    ] as const
    refusals.forEach(function([status, answer, error]) {
      it('should not download when the API answers ' + status, async function() {
        apiStatus = status
        expect(await downloadBody(app)).to.eql({status: answer, error, hits: 0})
      })
    })

    it('should reject a download without a URL', async function() {
      var response = await downloadFrom()
      expect(response.status).to.equal(400)
      expect((await response.json() as {error: string}).error).to.equal('ValidationError')
    })

    it('should answer with a server error when it cannot send the form errors', async function() {
      // JSON cannot represent a circular object
      var errors: Record<string, unknown> = {}
      errors.url = errors
      var stub = sinon.stub(requtil, 'validate')
        .rejects(new requtil.ValidationError('validation error', errors as never))
      try {
        var unhandled = await unhandledRejections(async function() {
          var response = await downloadFrom()
          expect(response.status).to.equal(500)
          expect(await response.json()).to.deep.equal({success: false, error: 'ServerError'})
        })
        expect(unhandled).to.eql([])
      }
      finally {
        stub.restore()
      }
    })

    it('should answer a failed download with a server error', async function() {
      // Port 1 is reserved, so nothing answers there
      var response = await downloadFrom('http://127.0.0.1:1/app.apk')
      expect(response.status).to.equal(500)
      expect(await response.json()).to.deep.equal({success: false, error: 'ServerError'})
    })

    if (backend === 'temp') {
      it('should identify AAB files before hashing the filename', async function() {
        converted.resetHistory()
        var response = await upload([{name: 'sample.aab', bytes: bytes}])
        expect(response.status).to.equal(201)
        expect(converted.calledOnce).to.equal(true)
        expect(converted.firstCall.args[0].file.isAab).to.equal(true)
        expect(await read((await response.json() as UploadResult).resources.file))
          .to.deep.equal(bytes)
      })
    }
  })
})

describe('storage without an API to ask', function() {
  it('should refuse a download from a URL and say what is missing', async function() {
    var warnings: string[] = []
    var log = {warn: (message: string) => warnings.push(message)}
    var app = express()
    app.post('/s/download/apk', requireUser('', log as never), function(req, res) {
      res.sendStatus(201)
    })
    var server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      var response = await fetch(
        'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/s/download/apk'
      , {method: 'POST', headers: {Authorization: 'Bearer token'}}
      )
      expect(response.status).to.equal(501)
      expect((await response.json() as {description: string}).description).to.include('--api-url')
      expect(warnings).to.have.length(1)
    }
    finally {
      await closeServer(server)
    }
  })
})

describe('upload from a device unit', function() {
  async function withServer(server: http.Server, run: (origin: string) => Promise<void>) {
    await once(onLoopback(server).listen(0), 'listening')
    try {
      await run('http://127.0.0.1:' + (server.address() as AddressInfo).port)
    }
    finally {
      server.close()
    }
  }

  const upload = (origin: string, timeoutMs?: number) => deviceStorageSyrup
    .invoke({storageUrl: origin + '/'})
    .store('image', Readable.from([Buffer.from('jpeg')]), {filename: 'a.jpg', knownLength: 4}
    , timeoutMs)

  it('should give up and close the connection if the storage does not answer', async function() {
    const server = http.createServer(req => req.resume())
    await withServer(server, async function(origin) {
      const connected = once(server, 'connection')
      const failed = upload(origin, 200).then(() => null, (err: Error) => err)
      const [socket] = await connected
      const closed = once(socket, 'close')
      expect((await failed)?.message).to.equal('The storage did not take the file in time')
      await closed
    })
  })

  it('should report a refused upload at once', async function() {
    const server = http.createServer((req, res) => req.resume().on('end', () => {
      res.statusCode = 500
      res.end()
    }))
    await withServer(server, async function(origin) {
      const error = await upload(origin, 60000).then(() => null, (err: Error) => err)
      expect(error?.message).to.match(/failed: HTTP 500$/)
    })
  })
})

describe('storage image transform', function() {
  it('drops the alpha channel before resizing a screenshot', async function() {
    var calls: unknown[][] = []
    var chain: Record<string, unknown> = {
      stream: function(callback: (err: Error | null, stdout: Readable) => void) {
        callback(null, Readable.from([]))
      }
    }
    chain.options = () => chain
    ;['out', 'gravity', 'geometry', 'crop'].forEach(function(name) {
      chain[name] = function(...args: unknown[]) {
        calls.push([name, ...args])
        return chain
      }
    })
    var restore = mockModule(new URL(import.meta.resolve('gm')), {
      default: function() {
        return chain
      }
    })
    try {
      var transform = (await importFresh(
        new URL('../../lib/units/storage/plugins/image/task/transform.js', import.meta.url)
      )).default
      await transform(Readable.from([]), {crop: {width: 540, height: 0}, gravity: null})
    }
    finally {
      restore()
    }
    assert.deepEqual(calls, [['out', '+matte'], ['geometry', 540, 0, '^'], ['crop', 540, 0, 0, 0]])
  })
})

describe('storage image plugin', function() {
  // They start processes, which can take seconds on a busy machine
  this.timeout(10000)

  var blobServer: http.Server, server: http.Server, origin: string, directory: string
    , blobHandler: http.RequestListener, originalPath: string | undefined
  var bytes = Buffer.from([255, 216, 255, 217])

  before(async function() {
    // Takes the place of GraphicsMagick, and like it answers only after reading the whole image.
    // It holds back an image named slow until the test releases it or removes its files.
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-image-'))
    await fs.writeFile(path.join(directory, 'gm'), [
      '#!/bin/sh'
    , 'cd "' + directory + '"'
    , 'echo $$ > pid'
    , 'cat > "image-$$"'
    , 'read -r start < "image-$$"'
    , 'if [ "$start" = slow ]; then'
    , '  echo > converting'
    , '  while [ -e pid ] && [ ! -e release ]; do sleep 0.02; done'
    , 'fi'
    , 'exec cat "image-$$"'
    , ''
    ].join('\n'), {mode: 0o755})
    originalPath = process.env.PATH
    process.env.PATH = directory + path.delimiter + originalPath

    blobServer = http.createServer(function(req, res) {
      blobHandler(req, res)
    })
    await new Promise<void>(function(resolve) {
      blobServer.listen(0, '127.0.0.1', resolve)
    })

    var createServer = http.createServer
    var capture = sinon.stub(http, 'createServer').callsFake(function(app) {
      server = onLoopback(createServer.call(http, app))
      return server
    })
    try {
      var unit = await importFresh(
        new URL('../../lib/units/storage/plugins/image/index.js', import.meta.url)
      )
      unit.default({
        port: 0
      , concurrency: 1
      , storageUrl: 'http://127.0.0.1:' + (blobServer.address() as AddressInfo).port + '/'
      })
    }
    finally {
      capture.restore()
    }
    await new Promise<void>(function(resolve) {
      server.once('listening', resolve)
    })
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  })

  beforeEach(async function() {
    await Promise.all(['pid', 'converting', 'release'].map(function(name) {
      return fs.rm(path.join(directory, name), {force: true})
    }))
    blobHandler = function(req, res) {
      res.end(bytes)
    }
  })

  after(async function() {
    process.env.PATH = originalPath
    await Promise.all([server, blobServer].map(closeServer))
    await fs.rm(directory, {recursive: true, force: true})
  })

  it('should fail when the image stops arriving midway, and stop the conversion'
  , async function() {
    var cut!: () => void
    blobHandler = function(req, res) {
      res.writeHead(200, {'Content-Length': 1024})
      res.write(bytes)
      cut = () => res.destroy()
    }
    var answer = fetch(origin + '/s/image/some-id/emulator-5554.jpg?download')
    var pid = await conversion()
    cut()
    var response = await answer
    expect(response.status).to.equal(500)
    expect(response.headers.has('content-disposition')).to.equal(false)
    expect(await response.json()).to.deep.equal({success: false})
    await expectStopped(pid)
  })

  async function until(condition: () => boolean, what: string) {
    for (var i = 0; i < 800 && !condition(); i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(condition(), what).to.equal(true)
  }

  async function conversion() {
    var pid = 0
    await until(function() {
      try {
        pid = Number(fsCallbacks.readFileSync(path.join(directory, 'pid'), 'utf8'))
      }
      catch {
        // It did not start yet
      }
      return pid > 0
    }, 'the conversion started')
    return pid
  }

  function expectStopped(pid: number) {
    return until(() => !isRunning(pid), 'the conversion stopped')
  }

  function isRunning(pid: number) {
    try {
      return process.kill(pid, 0)
    }
    catch {
      return false
    }
  }

  ['before the answer', 'midway'].forEach(function(moment) {
    it('should stop when the client leaves while storage stalls ' + moment, async function() {
      var stalled = new Promise<http.ServerResponse>(function(resolve) {
        blobHandler = function(req, res) {
          if (moment === 'midway') {
            res.writeHead(200, {'Content-Length': 1024})
            res.write(bytes)
          }
          resolve(res)
        }
      })
      var client = http.get(origin + '/s/image/some-id/emulator-5554.jpg')
      client.on('error', function() {})
      var blob = await stalled
      var closed = once(blob, 'close')
      try {
        var pid = moment === 'midway' ? await conversion() : 0
        client.destroy()
        await closed
        if (pid) {
          await expectStopped(pid)
        }
      }
      finally {
        blob.destroy()
      }

      blobHandler = function(req, res) {
        res.end(bytes)
      }
      var response = await fetch(origin + '/s/image/some-id/emulator-5554.jpg')
      expect(response.status).to.equal(200)
      expect(Buffer.from(await response.arrayBuffer())).to.deep.equal(bytes)
    })
  })

  it('should survive a client that leaves during the conversion', async function() {
    blobHandler = function(req, res) {
      res.end('slow')
    }
    var left = new Promise(function(resolve) {
      server.once('request', (req, res: http.ServerResponse) => res.once('close', resolve))
    })
    var client = http.get(origin + '/s/image/some-id/emulator-5554.jpg')
    client.on('error', function() {})
    var pid = await conversion()
    // It has read the image, so that its end does not stop the conversion
    await until(() => fsCallbacks.existsSync(path.join(directory, 'converting')), 'it converts')
    client.destroy()
    await left
    await fs.writeFile(path.join(directory, 'release'), '')
    await expectStopped(pid)
    var response = await fetch(origin + '/s/image/some-id/emulator-5554.jpg')
    expect(response.status).to.equal(200)
    expect(await response.text()).to.equal('slow')
  })

  it('should fail when the conversion gives no image', async function() {
    blobHandler = function(req, res) {
      res.end()
    }
    var response = await fetch(origin + '/s/image/some-id/app.apk?download')
    expect(response.status).to.equal(500)
    expect(response.headers.has('content-disposition')).to.equal(false)
    expect(await response.json()).to.deep.equal({success: false})
  })

  it('should fail when the image is missing', async function() {
    blobHandler = function(req, res) {
      res.writeHead(404).end()
    }
    var response = await fetch(origin + '/s/image/some-id/emulator-5554.jpg')
    expect(response.status).to.equal(500)
    expect(await response.json()).to.deep.equal({success: false})
  })

  it('should refuse a download name that does not fit in a header', async function() {
    var response = await fetch(origin + '/s/image/some-id/a%0Ab.jpg?download')
    expect(response.status).to.equal(500)
    expect(await response.json()).to.deep.equal({success: false})
  })

  it('should only let the browser show an image, and find out its type', async function() {
    for (var query of ['', '?download']) {
      var response = await fetch(origin + '/s/image/some-id/emulator-5554.jpg' + query)
      expect(Buffer.from(await response.arrayBuffer())).to.deep.equal(bytes)
      expect(response.headers.get('content-security-policy'))
        .to.match(/default-src 'none'.*sandbox$/)
      expect(response.headers.has('content-type')).to.equal(false)
      expect(response.headers.has('x-content-type-options')).to.equal(false)
    }
  })

  it('should name downloads after the requested resource', async function() {
    var response = await fetch(origin + '/s/image/some-id/emulator-5554.jpg?download')
    expect(response.status).to.equal(200)
    expect(response.headers.get('content-disposition'))
      .to.equal('attachment; filename="emulator-5554.jpg"')
    expect(Buffer.from(await response.arrayBuffer())).to.deep.equal(bytes)
  })
})

describe('APK launcher activities', function() {
  it('keeps disabled aliases and declaration order for per-device lookup', async function() {
    const launcherActivities: ApkReader.Component[] = [
      {name: '.Alternate', enabled: false}
    , {name: 'Main'}
    , {name: '.Other', enabled: 'resourceId:0x7f010001'}
    ].map(activity => ({...activity, intentFilters: [], metaData: []}))
    const application: Partial<ApkReader.Application> = {launcherActivities}
    const read = sinon.stub(ApkReader.prototype, 'readManifest')
      .resolves({application} as ApkReader.Manifest)
    try {
      const manifest = await readApkManifest({path: 'app.apk'})
      expect(manifest.application.launcherActivities?.map(activity => activity.name))
        .to.deep.equal(['.Alternate', 'Main', '.Other'])
    }
    finally {
      read.restore()
    }
  })
})

describe('storage apk plugin', function() {
  // They wait for the disk, which can stall for seconds on a busy machine
  this.timeout(10000)

  var blobServer: http.Server, server: http.Server, origin: string, cacheDir: string
    , readManifest: sinon.SinonStub
    , blobHandler: http.RequestListener
  var sendApk: http.RequestListener = function(req, res) {
    res.end(Buffer.from('apk bytes'))
  }

  before(async function() {
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-apk-cache-'))
    blobServer = http.createServer(function(req, res) {
      blobHandler(req, res)
    })
    await new Promise<void>(function(resolve) {
      blobServer.listen(0, '127.0.0.1', resolve)
    })

    readManifest = sinon.stub()
    var restoreManifest = mockModule(
      new URL('../../lib/units/storage/plugins/apk/task/manifest.js', import.meta.url)
    , {default: readManifest}
    )

    var createServer = http.createServer
    var capture = sinon.stub(http, 'createServer').callsFake(function(app) {
      server = onLoopback(createServer.call(http, app))
      return server
    })
    try {
      var unit = await importFresh(
        new URL('../../lib/units/storage/plugins/apk/index.js', import.meta.url)
      )
      unit.default({
        port: 0
      , cacheDir: cacheDir
      , storageUrl: 'http://127.0.0.1:' + (blobServer.address() as AddressInfo).port + '/'
      })
    }
    finally {
      capture.restore()
      restoreManifest()
    }
    await new Promise<void>(function(resolve) {
      server.once('listening', resolve)
    })
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  })

  beforeEach(function() {
    blobHandler = sendApk
    readManifest.resetHistory()
  })

  after(async function() {
    await Promise.all([server, blobServer].map(closeServer))
    await fs.rm(cacheDir, {recursive: true, force: true})
  })

  it('should honor Connection: close on consecutive APK downloads', async function() {
    const bytes = Buffer.from([0, 255, 42, 13, 10])
    blobHandler = function(req, res) {
      res.setHeader('Connection', 'keep-alive')
      res.setHeader('Keep-Alive', 'timeout=60')
      res.setHeader('Content-Type', 'application/vnd.android.package-archive')
      res.setHeader('Content-Security-Policy', 'sandbox')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.end(bytes)
    }

    // A proxy can reuse the first socket if the plugin echoes the blob's keep-alive.
    const agent = new http.Agent({keepAlive: true, maxSockets: 1})
    try {
      const downloads = []
      for (let i = 0; i < 2; i++) {
        const req = http.get(origin + '/s/apk/some-id/app.apk', {
          agent
        , headers: {Connection: 'close'}
        })
        const [response] = await once(req, 'response') as [http.IncomingMessage]
        downloads.push({
          status: response.statusCode
        , headers: response.headers
        , body: await buffer(response)
        })
      }
      expect(downloads.map(download => download.status)).to.deep.equal([200, 200])
      for (const {headers, body} of downloads) {
        expect(headers.connection).to.equal('close')
        expect(headers).not.to.have.property('keep-alive')
        expect(headers['content-type']).to.equal('application/vnd.android.package-archive')
        expect(headers['content-security-policy']).to.equal('sandbox')
        expect(headers['x-content-type-options']).to.equal('nosniff')
        expect(headers['content-length']).to.equal(String(bytes.length))
        expect(body).to.deep.equal(bytes)
      }
    }
    finally {
      agent.destroy()
    }
  })

  it('should strip connection headers and preserve blob errors', async function() {
    blobHandler = function(req, res) {
      res.writeHead(404, {
        Connection: 'keep-alive, X-Blob-Only, x-SECOND'
      , 'X-Blob-Only': 'private'
      , 'X-Second': 'private'
      , 'Proxy-Connection': 'keep-alive'
      , 'Cache-Control': 'no-store'
      })
      res.end('APK not found')
    }

    const response = await fetch(origin + '/s/apk/some-id/app.apk')
    expect(response.status).to.equal(404)
    expect(await response.text()).to.equal('APK not found')
    expect(response.headers.get('cache-control')).to.equal('no-store')
    expect(response.headers.has('x-blob-only')).to.equal(false)
    expect(response.headers.has('x-second')).to.equal(false)
    expect(response.headers.has('proxy-connection')).to.equal(false)
  })

  it('should preserve the blob server timeout for the storage HTTP agent', async function() {
    blobHandler = function(req, res) {
      res.setHeader('Keep-Alive', 'timeout=1')
      res.end('apk bytes')
    }

    // Check the original response after forwarding. Agent timeout policies vary by Node version.
    const responses: http.IncomingMessage[] = []
    const channel = diagnostics.channel('http.client.response.finish')
    function capture(message: unknown) {
      const {request, response} = message as {
        request: http.ClientRequest
        response: http.IncomingMessage
      }
      if (request.path === '/s/blob/some-id/app.apk') {
        responses.push(response)
      }
    }

    channel.subscribe(capture)
    try {
      const response = await fetch(origin + '/s/apk/some-id/app.apk')
      expect(await response.text()).to.equal('apk bytes')
      expect(responses.map(blob => blob.headers['keep-alive'])).to.deep.equal(['timeout=1'])
    }
    finally {
      channel.unsubscribe(capture)
    }
  })

  it('should stream an APK without a length and serve the next request on the same socket',
    async function() {
      const bytes = Buffer.from([0, 255, 42, 13, 10])
      blobHandler = function(req, res) {
        res.write(bytes.subarray(0, 2))
        res.end(bytes.subarray(2))
      }

      const agent = new http.Agent({keepAlive: true, maxSockets: 1})
      try {
        for (let i = 0; i < 2; i++) {
          const req = http.get(origin + '/s/apk/some-id/app.apk', {agent})
          const [response] = await once(req, 'response') as [http.IncomingMessage]
          expect(await buffer(response)).to.deep.equal(bytes)
          expect(response.statusCode).to.equal(200)
          expect(response.headers).not.to.have.property('content-length')
          expect(req.reusedSocket).to.equal(i === 1)
        }
      }
      finally {
        agent.destroy()
      }
    })

  async function checkRecovery() {
    blobHandler = sendApk
    const response = await fetch(origin + '/s/apk/some-id/app.apk')
    expect(response.status).to.equal(200)
    expect(await response.text()).to.equal('apk bytes')
  }

  it('should return 502 when storage disconnects before sending a response', async function() {
    blobHandler = function(req) {
      req.socket.destroy()
    }
    const response = await fetch(origin + '/s/apk/some-id/app.apk')
    expect(response.status).to.equal(502)
    await response.arrayBuffer()
    await checkRecovery()
  })

  it('should discard blob headers on a disconnect before the first byte', async function() {
    blobHandler = function(req, res) {
      res.writeHead(200, {'Content-Length': 1024, 'Content-Type': 'application/octet-stream'})
      res.flushHeaders()
      res.destroy()
    }
    const response = await fetch(origin + '/s/apk/some-id/app.apk')
    expect(response.status).to.equal(502)
    expect(response.headers.get('content-type')).not.to.equal('application/octet-stream')
    await response.arrayBuffer()
    await checkRecovery()
  })

  it('should preserve a valid empty response', async function() {
    blobHandler = function(req, res) {
      res.writeHead(204, {'Cache-Control': 'no-store'})
      res.end()
    }
    const response = await fetch(origin + '/s/apk/some-id/app.apk')
    expect(response.status).to.equal(204)
    expect(response.headers.get('cache-control')).to.equal('no-store')
    expect(await response.text()).to.equal('')
  })

  it('should stop downloading the blob when the client disconnects', async function() {
    let blob!: http.ServerResponse
    blobHandler = function(req, res) {
      blob = res
      res.write('partial')
    }

    const req = http.get(origin + '/s/apk/some-id/app.apk')
    const [response] = await once(req, 'response') as [http.IncomingMessage]
    const closed = once(blob, 'close')
    try {
      response.destroy()
      await closed
      expect(blob.writableFinished).to.equal(false)
    }
    finally {
      blob.destroy()
    }
    await checkRecovery()
  })

  ;['fixed-length', 'chunked'].forEach(function(framing) {
    it('should abort a truncated ' + framing + ' download and recover', async function() {
      let blob!: http.ServerResponse
      blobHandler = function(req, res) {
        blob = res
        if (framing === 'fixed-length') {
          res.setHeader('Content-Length', 1024)
        }
        res.write('partial')
      }

      const req = http.get(origin + '/s/apk/some-id/app.apk')
      const [response] = await once(req, 'response') as [http.IncomingMessage]
      const body = buffer(response)
      // Wait until streaming has started so even a fast disconnect cannot turn into a 502.
      blob.destroy()
      await assert.rejects(body, {code: 'ECONNRESET'})
      expect(response.statusCode).to.equal(200)
      expect(response.complete).to.equal(false)
      await checkRecovery()
    })
  })

  // The plugin deletes the download after it has answered, so give it time.
  async function cacheDirFiles() {
    for (var i = 0; i < 800; i++) {
      var files = await fs.readdir(cacheDir)
      if (files.length === 0) {
        return files
      }
      await new Promise(function(resolve) {
        setTimeout(resolve, 10)
      })
    }
    return fs.readdir(cacheDir)
  }

  var cases = [
    {result: 'is read', manifest: () => Promise.resolve({package: 'com.example'}), success: true}
  , {result: 'cannot be read', manifest: () => Promise.reject(new Error('bad apk')), success: false}
  ]

  cases.forEach(function(test) {
    it('should delete the downloaded APK when the manifest ' + test.result, async function() {
      var downloaded: string[] = []
      readManifest.callsFake(async function() {
        downloaded = await fs.readdir(cacheDir)
        return test.manifest()
      })

      var response = await fetch(origin + '/s/apk/some-id/app.apk/manifest')
      expect((await response.json() as {success: boolean}).success).to.equal(test.success)
      expect(downloaded).to.have.length(1)
      expect(await cacheDirFiles()).to.deep.equal([])
    })
  })

  it('should delete the partial download when the connection drops', async function() {
    blobHandler = function(req, res) {
      res.writeHead(200, {'Content-Length': 100000})
      res.write(Buffer.alloc(5000))
      setTimeout(function() {
        req.socket.destroy()
      }, 50)
    }

    var response = await fetch(origin + '/s/apk/some-id/app.apk/manifest')
    expect((await response.json() as {success: boolean}).success).to.equal(false)
    expect(readManifest.called).to.equal(false)
    expect(await cacheDirFiles()).to.deep.equal([])
  })
})
