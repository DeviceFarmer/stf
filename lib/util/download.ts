/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import fs from 'fs'
import type http from 'http'
import legacyUrl from 'url'

import request from '@cypress/request'
import temp from 'temp'

interface DownloadedFile {
  path: string
  name?: string
}

function isValidRedirect(from: string, location: string) {
  if (!URL.canParse(location, from)) {
    return false
  }
  try {
    // What the library does next. It is stricter here and there, and nobody catches it there.
    legacyUrl.parse(/^https?:/.test(location) ? location : legacyUrl.resolve(from, location))
    return true
  }
  catch {
    return false
  }
}

export default function download(url: string, options: temp.AffixOptions | string) {
  var resolve_!: (value: DownloadedFile) => void, reject_!: (reason: unknown) => void
    , req: request.Request | undefined, save: fs.WriteStream | undefined
  var promise = new Promise<DownloadedFile>(function(resolve, reject) {
    resolve_ = resolve
    reject_ = reject
  })
  var path = temp.path(options)

  function errorListener(err: Error) {
    // A refused redirect or a failed write leaves the transfer running
    req?.on('error', function() {})
    req?.abort()
    // The caller never receives the path on failure, so don't leave a partial file behind.
    if (save) {
      save.once('close', function() {
        fs.unlink(path, function() {})
      })
      save.on('error', function() {})
      save.destroy()
    }
    reject_(err)
  }

  function closeListener() {
    resolve_({
      path: path
    })
  }

  function checkRedirect(
    this: request.Request
  , response: http.IncomingMessage
  , callback: (err: Error | null, follow?: boolean) => void
  ) {
    var location = response.headers.location
    if (location && !isValidRedirect(this.uri.href, location)) {
      callback(new Error('Redirected to an invalid URL'))
      return
    }
    callback(null, true)
  }

  function removeListeners() {
    // The request can still fail after the download has, and an error without a listener is fatal
    req?.on('error', function() {})
    req?.removeListener('error', errorListener)
    save?.removeListener('error', errorListener)
    save?.removeListener('close', closeListener)
  }

  try {
    // The request body is not checked, and an array would pass for the URL it holds
    if (typeof url !== 'string') {
      throw new TypeError('The URL is not a string')
    }

    // The library throws on some invalid URLs only later, where nobody can catch it
    req = request({
      url: new URL(url).href
    , followRedirect: checkRedirect
    })
      .on('error', errorListener)

    save = req.pipe(fs.createWriteStream(path))
      .on('error', errorListener)
      .on('close', closeListener)

    // Not .finally(): it would pass a failure on to a promise nobody handles, which is fatal
    promise.then(removeListeners, removeListeners)
  }
  catch (err) {
    reject_(err)
  }

  return promise
}
