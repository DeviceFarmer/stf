/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import util from 'util'
import stream from 'stream'
import url from 'url'

import request from '@cypress/request'

export default function(path: string, options: {storageUrl: string}
, signal?: AbortSignal) {
  return new Promise<stream.PassThrough>(function(resolve, reject) {
    var req = request.get(url.resolve(options.storageUrl, path))

    signal?.addEventListener('abort', function() {
      req.abort()
      // The request itself reports nothing when it is aborted before the response
      reject(new Error('Aborted'))
    })

    req.on('response', function(res) {
        if (res.statusCode !== 200) {
          req.abort()
          reject(new Error(util.format('HTTP %d', res.statusCode)))
        }
        else {
          // Unlike pipe(), makes the result fail when the connection breaks midway
          resolve(stream.pipeline(res, new stream.PassThrough(), function() {}))
        }
      })
      .on('error', reject)
  })
}
