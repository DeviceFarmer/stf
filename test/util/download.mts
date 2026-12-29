import fs from 'node:fs/promises'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import os from 'node:os'

import {expect} from 'chai'

import download from '../../lib/util/download.js'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

describe('download', function() {
  it('should reject instead of crashing when the source is unreachable', async function() {
    var server = http.createServer()
    await new Promise<void>(function(resolve) {
      server.listen(0, '127.0.0.1', resolve)
    })
    var port = (server.address() as AddressInfo).port
    await new Promise(function(resolve) {
      server.close(resolve)
    })

    var error: any
    var unhandled = await unhandledRejections(function() {
      return download('http://127.0.0.1:' + port + '/missing.apk', {dir: os.tmpdir()})
        .catch(function(err) {
          error = err
        })
    })

    expect(unhandled).to.eql([])
    expect(error).to.be.an('error')
    expect(error.code).to.equal('ECONNREFUSED')
  })

  it('should save the response body to a temporary file', async function() {
    var server = http.createServer(function(req, res) {
      res.end('apk-bytes')
    })
    await new Promise<void>(function(resolve) {
      server.listen(0, '127.0.0.1', resolve)
    })

    try {
      var result = await download('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/app.apk', {
        dir: os.tmpdir()
      })
      expect(await fs.readFile(result.path, 'utf8')).to.equal('apk-bytes')
      await fs.rm(result.path, {force: true})
    }
    finally {
      await new Promise(function(resolve) {
        server.close(resolve)
      })
    }
  })

  function failure(url: unknown) {
    return download(url as string, {dir: os.tmpdir()})
      .then(function() {
        return null
      }, function(err) {
        return err
      })
  }

  it('should reject a value that is not a URL', async function() {
    var values = [{uri: 'http://127.0.0.1:1/', callback: 5}, ['http://127.0.0.1:1/']
    , 'http://127.0.0.1:99999/', 'http://%zz@127.0.0.1:1/', '']
    for (var value of values) {
      var error = await failure(value)
      expect(error, JSON.stringify(value)).to.be.an('error')
      // An attempt to connect would mean that the value was used after all
      expect(error.code, JSON.stringify(value)).to.not.equal('ECONNREFUSED')
    }
  })

  describe('redirects', function() {
    var server: http.Server, origin: string, location: string, closed: Promise<unknown>

    before(async function() {
      server = http.createServer(function(req, res) {
        if (req.url === '/file') {
          res.end('apk-bytes')
          return
        }
        closed = new Promise(function(resolve) {
          res.on('close', resolve)
        })
        // The body never ends, so only the client can close the connection
        res.writeHead(302, {Location: location})
        res.write('moved')
      })
      await new Promise<void>(function(resolve) {
        server.listen(0, '127.0.0.1', resolve)
      })
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    })

    after(function(done) {
      server.closeAllConnections()
      server.close(done)
    })

    it('should follow a relative one', async function() {
      location = '/file'
      var result = await download(origin + '/', {dir: os.tmpdir()})
      expect(await fs.readFile(result.path, 'utf8')).to.equal('apk-bytes')
      await fs.rm(result.path, {force: true})
    })

    ;['http://a:b:c/', 'http://127.0.0.1:99999/', 'http://%zz@127.0.0.1:1/', '//%zz@127.0.0.1:1/'
    , '.https::a'].forEach(function(target) {
      it('should reject one to ' + target + ' and stop downloading', async function() {
        location = target
        var error = await failure(origin + '/')
        // The message varies, as older Node versions leave some of these for the library to refuse
        expect(error).to.be.an('error')
        expect(error.code).to.not.equal('ECONNREFUSED')
        await closed
      })
    })
  })

  // Neither failure may end up as an uncaught 'error' event, whichever comes first
  it('should survive the source failing after the file could not be written', async function() {
    var source = http.createServer(function(req) {
      setTimeout(function() {
        req.socket.destroy()
      }, 50)
    })
    await new Promise<void>(function(resolve) {
      source.listen(0, '127.0.0.1', resolve)
    })
    var uncaught: unknown[] = []
    var listener = function(err: unknown) {
      uncaught.push(err)
    }
    var previous = process.listeners('uncaughtException')
    process.removeAllListeners('uncaughtException')
    process.on('uncaughtException', listener)

    try {
      var url = 'http://127.0.0.1:' + (source.address() as AddressInfo).port + '/app.apk'
      var error = await download(url, {dir: os.tmpdir() + '/stf-missing-directory'})
        .then(function() {
          return null
        }, function(err) {
          return err
        })
      expect(error).to.have.property('code', 'ENOENT')

      await new Promise(resolve => setTimeout(resolve, 150))
      expect(uncaught).to.eql([])
    }
    finally {
      process.removeListener('uncaughtException', listener)
      previous.forEach(other => process.on('uncaughtException', other))
      await new Promise(function(resolve) {
        source.close(resolve)
      })
    }
  })
})
