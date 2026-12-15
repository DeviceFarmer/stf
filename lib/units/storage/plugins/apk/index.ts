/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import fs from 'fs'
import http from 'http'
import url from 'url'
import util from 'util'

import express from 'express'
import request from '@cypress/request'

import logger from '../../../../util/logger.js'
import download from '../../../../util/download.js'
import manifest from './task/manifest.js'

interface ApkPluginOptions {
  port: number
  storageUrl: string
  cacheDir: string
}

// The storage agent still needs the original Keep-Alive timeout after the body ends.
function clientHeaders(response: http.IncomingMessage) {
  const headers = {...response.headers}
  const options = headers.connection?.split(',') ?? []
  for (const name of options) {
    delete headers[name.trim().toLowerCase()]
  }
  for (const name of [
    'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate'
  , 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'
  ]) {
    delete headers[name]
  }
  return headers
}

export default function(options: ApkPluginOptions) {
  var log = logger.createLogger('storage:plugins:apk')
  var app = express()
  var server = http.createServer(app)

  app.set('strict routing', true)
  app.set('case sensitive routing', true)
  app.set('trust proxy', true)

  app.disable('x-powered-by')

  app.get('/s/apk/:id/:name/manifest', function(req, res) {
    var orig = util.format(
      '/s/blob/%s/%s'
    , req.params.id
    , req.params.name
    )
    var tempPath: string | null = null
    download(url.resolve(options.storageUrl, orig), {
        dir: options.cacheDir
      })
      .then(function(file) {
        tempPath = file.path
        return manifest(file)
      })
      .then(function(data) {
        res.status(200)
          .json({
            success: true
          , manifest: data
          })
      })
      .catch(function(err) {
        log.error('Unable to read manifest of "%s"', req.params.id, err.stack)
        res.status(200)
          .json({
            success: false
          })
      })
      .finally(function() {
        if (tempPath) {
          fs.unlink(tempPath, function(err) {
            if (err && err.code !== 'ENOENT') {
              log.warn('Unable to remove temporary APK "%s"', tempPath, err.message)
            }
          })
        }
      })
  })

  app.get('/s/apk/:id/:name', function(req, res) {
    const source = request(url.resolve(options.storageUrl, util.format(
      '/s/blob/%s/%s'
    , req.params.id
    , req.params.name
    )))

    function fail(err: Error) {
      if (res.destroyed || res.writableEnded) {
        return
      }
      log.error('Unable to download APK "%s": %s', req.params.id, err.message)
      if (res.headersSent) {
        // Ending normally would make a truncated chunked APK look complete.
        res.destroy()
      }
      else {
        res.sendStatus(502)
      }
    }

    res.on('close', function() {
      if (!res.writableFinished) {
        source.abort()
      }
    })
    source.on('error', fail)
    source.on('response', function(blob) {
      if (res.destroyed || res.writableEnded) {
        return
      }

      // Wait for the first byte (or a valid empty response) before committing blob headers.
      function sendHeaders() {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(blob.statusCode ?? 502, clientHeaders(blob))
        }
      }

      blob.once('data', sendHeaders)
      blob.once('end', function() {
        // @cypress/request can emit end when the connection closes early.
        if (blob.complete) {
          sendHeaders()
        }
        else {
          fail(new Error('Incomplete storage response'))
        }
      })
      // Piping the Request itself would copy every storage header onto the client response.
      blob.pipe(res)
    })
  })

  server.listen(options.port)
  log.info('Listening on port %d', options.port)
}
