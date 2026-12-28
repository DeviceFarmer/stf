/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import http from 'http'
import {pipeline} from 'stream'
import util from 'util'

import express from 'express'

import logger from '../../../../util/logger.js'
import requtil from '../../../../util/requtil.js'
import {showOnly} from '../../headers.js'

import parseCrop from './param/crop.js'
import parseGravity from './param/gravity.js'
import get from './task/get.js'
import transform from './task/transform.js'

interface ImagePluginOptions {
  port: number
  storageUrl: string
  cacheDir: string
  concurrency: number
}

export default function(options: ImagePluginOptions) {
  var log = logger.createLogger('storage:plugins:image')
  var app = express()
  var server = http.createServer(app)

  app.set('strict routing', true)
  app.set('case sensitive routing', true)
  app.set('trust proxy', true)

  app.disable('x-powered-by')

  app.get(
    '/s/image/:id/:name'
  , requtil.limit(options.concurrency, function(req: express.Request, res: express.Response) {
      var orig = util.format(
        '/s/blob/%s/%s'
      , req.params.id
      , req.params.name
      )

      function fail(err: Error) {
        if (res.destroyed || res.writableEnded) {
          return
        }
        log.error(
          'Unable to transform resource "%s"'
        , req.params.id
        , err.stack
        )
        if (res.headersSent) {
          // Ending normally would make a truncated image look complete
          res.destroy()
          return
        }
        res.removeHeader('Content-Disposition')
        res.status(500)
          .json({
            success: false
          })
      }

      // The client may have left while the request was waiting for its turn
      if (res.destroyed) {
        return Promise.resolve()
      }

      // Stops the download, and GraphicsMagick with it, when the client leaves. Also when the
      // answer is complete, as GraphicsMagick may not have read all of a file it can't convert.
      const closed = new AbortController()
      res.once('close', function() {
        closed.abort()
      })

      return get(orig, options, closed.signal)
        .then(function(stream) {
          // Added first, so that the client gets the error and not the end of the output
          stream.on('error', fail)
          return transform(stream, {
            crop: parseCrop(req.query.crop as string | undefined)
          , gravity: parseGravity(req.query.gravity as string | undefined)
          })
        })
        .then(function(out) {
          // Not returned: only the start of a conversion counts for the concurrency limit
          new Promise<void>(function(resolve) {
            out.once('readable', resolve).once('close', resolve)
          })
            .then(function() {
              // The client left, or already got an error
              if (res.destroyed || res.headersSent) {
                out.destroy()
                return
              }
              if (!out.readableLength) {
                throw new Error('GraphicsMagick gave no image')
              }

              res.status(200)
              // Without nosniff: there is no content type, so the browser has to look at the image
              showOnly(res)

              if (typeof req.query.download !== 'undefined') {
                res.set('Content-Disposition',
                  'attachment; filename="' + req.params.name + '"')
              }

              pipeline(out, res, function(err) {
                if (err) {
                  fail(err)
                }
              })
            })
            .catch(function(err) {
              out.destroy()
              fail(err)
            })
        })
        .catch(fail)
    })
  )

  server.listen(options.port)
  log.info('Listening on port %d', options.port)
}
