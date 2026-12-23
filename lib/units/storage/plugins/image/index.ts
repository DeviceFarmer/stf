/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import http from 'http'
import {pipeline} from 'stream'
import util from 'util'

import express from 'express'

import logger from '../../../../util/logger.js'
import requtil from '../../../../util/requtil.js'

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

      return get(orig, options)
        .then(function(stream) {
          // Added first, so that the client gets the error and not the end of the output
          stream.on('error', fail)
          return transform(stream, {
            crop: parseCrop(req.query.crop as string | undefined)
          , gravity: parseGravity(req.query.gravity as string | undefined)
          })
        })
        .then(function(out) {
          res.status(200)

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
        .catch(fail)
    })
  )

  server.listen(options.port)
  log.info('Listening on port %d', options.port)
}
