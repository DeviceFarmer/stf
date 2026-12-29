/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import http from 'http'
import util from 'util'
import path from 'path'
import fs from 'fs'
import {stat, unlink} from 'fs/promises'
import {pipeline, type Readable} from 'stream'
import crypto from 'crypto'

import express from 'express'
import bodyParser from 'body-parser'
import type * as Formidable from 'formidable'
import * as uuid from 'uuid'
import s3sdk from '@aws-sdk/client-s3'
import credentialProviders from '@aws-sdk/credential-providers'

import logger from '../../util/logger.js'
import requtil from '../../util/requtil.js'
import {UPLOAD_TIMEOUT, parseForm, sendUploadError} from './form.js'
import {setFileHeaders} from './headers.js'
import {NotAnAppError, downloadApp, requireUser} from './from-url.js'

var require = createRequire(import.meta.url)
var formidable: typeof Formidable = require('formidable')

interface S3StorageOptions {
  port: number
  profile: string
  bucket: string
  endpoint: string
  forcePathStyle: boolean
  region: string
  maxFileSize: number
  cacheDir?: string
  apiUrl?: string | undefined
}

interface UploadedFile {
  path: string
  name?: string | null
}

export default function(options: S3StorageOptions) {
  var log = logger.createLogger('storage:s3')
  var app = express()
  var server = http.createServer(app)
  server.requestTimeout = UPLOAD_TIMEOUT

  var s3 = new s3sdk.S3Client({
    credentials: credentialProviders.fromIni({
      profile: options.profile
    })
  , endpoint: options.endpoint
  , forcePathStyle: options.forcePathStyle
  , region: options.region
  , requestChecksumCalculation: 'WHEN_REQUIRED'
  })

  app.set('strict routing', true)
  app.set('case sensitive routing', true)
  app.set('trust proxy', true)

  app.disable('x-powered-by')

  function removeLocal(path: string) {
    return unlink(path)
      .catch(function(err) {
        log.warn('Unable to clean up "%s"', path, err.stack)
      })
  }

  // Removes the local file, whether or not it gets stored
  function putObject(plugin: string, file: UploadedFile) {
    var id = uuid.v4()
    var body: fs.ReadStream | undefined

    return stat(file.path)
      .then(function(stats) {
        body = fs.createReadStream(file.path)
        return s3.send(new s3sdk.PutObjectCommand({
          Key: id
        , Body: body
        , ContentLength: stats.size
        , Bucket: options.bucket
        , Metadata: {
            plugin: plugin
          , name: file.name as string
          }
        }))
      })
      .then(function() {
        log.info('Stored "%s" as "%s/%s"', file.name, options.bucket, id)
        return id
      })
      .catch(function(err) {
        log.error(
          'Unable to store "%s" as "%s/%s"'
        , file.path
        , options.bucket
        , id
        , err.stack
        )
        throw err
      })
      .finally(function() {
        // A failed request leaves the file open, which keeps the disk space in use.
        // If it is only being opened, that fails once the file is gone.
        body?.on('error', function() {}).destroy()
        return removeLocal(file.path)
      })
  }

  function getHref(plugin: string, id: string, name: string | null | undefined) {
    return util.format(
      '/s/%s/%s%s'
    , plugin
    , id
    , name ? '/' + path.basename(name) : ''
    )
  }

  app.post('/s/upload/:plugin', function(req, res) {
    var form = new formidable.IncomingForm({
      maxFileSize: options.maxFileSize
    , allowEmptyFiles: true
    , minFileSize: 0
      // The other parsers store the body without checking its size, or store nothing
    , enabledPlugins: [formidable.multipart]
    })
    var plugin = req.params.plugin
    // Formidable appends to files[field] from the write stream flush callback,
    // so the array ends up in completion order. Tag each file as it is announced
    // to recover the actual submission order.
    var sequence = 0
    form.on('fileBegin', function(name, file) {
      file.submissionSequence = sequence++
    })
    parseForm(form, req)
      .then(function([, files]) {
        var requests = Object.keys(files).map(function(field) {
          var uploaded = files[field]!.reduce(function(latest, candidate) {
            return candidate.submissionSequence! > latest.submissionSequence! ?
              candidate : latest
          })
          files[field]!.forEach(function(file) {
            if (file !== uploaded) {
              removeLocal(file.filepath)
            }
          })
          var file = {
            name: uploaded.originalFilename
          , path: uploaded.filepath
          }
          log.info('Uploaded "%s" to "%s"', file.name, file.path)
          return putObject(plugin, file)
            .then(function(id) {
              return {
                field: field
              , id: id
              , name: file.name
              }
            })
        })
        return Promise.all(requests)
      })
      .then(function(storedFiles) {
        res.status(201).json({
          success: true
        , resources: (function() {
            var mapped = Object.create(null)
            storedFiles.forEach(function(file) {
              mapped[file.field] = {
                date: new Date()
              , plugin: plugin
              , id: file.id
              , name: file.name
              , href: getHref(plugin, file.id, file.name)
              }
            })
            return mapped
          })()
        })
      })
      .catch(function(err) {
        if (err.httpCode === 413) {
          log.warn('Refused an upload larger than %d bytes', options.maxFileSize)
          sendUploadError(req, res, 413, 'FileTooLarge')
          return
        }
        if (err.httpCode === 400 || err.httpCode === 415) {
          log.warn('Refused an upload: %s', err.message)
          sendUploadError(req, res, err.httpCode, 'InvalidUpload')
          return
        }
        log.error('Error storing resource', err.stack)
        sendUploadError(req, res, 500, 'ServerError')
      })
  })

  app.post('/s/download/:plugin', requireUser(options.apiUrl, log), bodyParser.json(),
    requtil.validators.tempUrlValidator,
    function(req: express.Request<{plugin: string}>, res: express.Response) {
      var plugin = req.params.plugin
      requtil.validate(req)
        .then(function() {
          return downloadApp(req.body.url, {
            dir: options.cacheDir
          })
        })
        .then(function(file) {
          file.name = crypto.createHash('md5').update(req.body.url).digest('hex')
          return putObject(plugin, file)
            .then(function(id) {
              return {
                id: id
              , name: file.name
              }
            })
        })
        .then(function(file) {
          res.status(201)
            .json({
              success: true
            , resource: {
                date: new Date()
              , plugin: plugin
              , id: file.id
              , name: file.name
              , href: getHref(plugin, file.id, file.name)
              }
            })
        })
        .catch(function(err) {
          if (err instanceof NotAnAppError) {
            res.status(400)
              .json({success: false, error: 'InvalidDownload', description: err.message})
            return
          }
          if (!(err instanceof requtil.ValidationError)) {
            throw err
          }
          res.status(400)
            .json({
              success: false
            , error: 'ValidationError'
            , validationErrors: err.errors
            })
        })
        // Separate, as the handler above can fail too
        .catch(function(err) {
          log.error('Error storing resource', err.stack)
          res.status(500)
            .json({
              success: false
            , error: 'ServerError'
            })
        })
    })

  app.get('/s/blob/:id/:name', function(req, res) {
    s3.send(new s3sdk.GetObjectCommand({
      Key: req.params.id
    , Bucket: options.bucket
    }))
      .then(function(data) {
        setFileHeaders(res)
        if (data.ContentType) {
          res.set('Content-Type', data.ContentType)
        }
        // Unlike pipe(), closes the response when S3 drops the connection
        pipeline(data.Body as Readable, res, function(err) {
          if (err) {
            log.warn('Unable to send "%s"', req.params.id, err.message)
          }
        })
      })
      .catch(function(err) {
        log.error('Unable to retrieve "%s"', req.params.id, err.stack)
        res.sendStatus(404)
      })
  })

  server.listen(options.port)
  log.info('Listening on port %d', options.port)
}
