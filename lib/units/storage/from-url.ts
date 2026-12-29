import fs from 'fs/promises'

import type express from 'express'
import type temp from 'temp'

import type logger from '../../util/logger.js'
import download from '../../util/download.js'

type Log = ReturnType<typeof logger.createLogger>

// APKs are ZIP archives. What is in the archive is not checked here.
const ZIP_START = Buffer.from('PK\x03\x04')

export class NotAnAppError extends Error {}

/** Downloads an app. What cannot be one is removed again and rejected with a NotAnAppError. */
export async function downloadApp(url: string, options: temp.AffixOptions) {
  const file = await download(url, options)
  try {
    const handle = await fs.open(file.path)
    try {
      const {buffer, bytesRead} = await handle.read(Buffer.alloc(ZIP_START.length), 0)
      if (!buffer.subarray(0, bytesRead).equals(ZIP_START)) {
        throw new NotAnAppError('The URL does not lead to an app')
      }
    }
    finally {
      await handle.close()
    }
  }
  catch (err) {
    await fs.rm(file.path, {force: true})
    throw err
  }
  return file
}

/** Lets only signed-in users and access tokens through, and nobody without an API to ask. */
export function requireUser(apiUrl: string | undefined, log: Log): express.RequestHandler {
  if (!apiUrl) {
    log.warn('Installing apps from a URL is off: set --api-url to turn it on')
    return (req, res) => {
      res.status(501).json({
        success: false
      , error: 'NotImplemented'
      , description: 'Installing from a URL is off: the storage unit needs --api-url'
      })
    }
  }
  return async(req, res, next) => {
    const headers: Record<string, string> = {}
    for (const name of ['cookie', 'authorization'] as const) {
      if (req.headers[name]) {
        headers[name] = req.headers[name]
      }
    }
    try {
      const response = await fetch(new URL('/api/v1/user', apiUrl), {
        headers, redirect: 'error', signal: AbortSignal.timeout(5000)
      })
      await response.body?.cancel()
      if (response.ok) {
        next()
        return
      }
      if (response.status !== 401 && response.status !== 403) {
        throw new Error('The API answered ' + response.status)
      }
    }
    catch (err) {
      log.error('Unable to check who asks for a download: %s', (err as Error).message)
      res.status(503).json({
        success: false
      , error: 'ServiceUnavailable'
      , description: 'Unable to check the login'
      })
      return
    }
    res.status(401)
      .json({success: false, error: 'Unauthorized', description: 'Requires Authentication'})
  }
}
