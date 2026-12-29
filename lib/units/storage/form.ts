import fs from 'fs'
import {unlink} from 'fs/promises'
import type http from 'http'
import {finished} from 'stream/promises'

import type express from 'express'
import type * as Formidable from 'formidable'

// Node.js would refuse a big file that takes more than 5 minutes to arrive
export const UPLOAD_TIMEOUT = 24 * 60 * 60 * 1000

type Form = InstanceType<typeof Formidable.IncomingForm>

// Missing from the type declarations
interface FormInternals {
  error: unknown
  openedFiles: {filepath: string, _writeStream: fs.WriteStream}[]
  _error(this: Form, err: unknown): void
}

// Formidable handles each part in an async event listener, so an error thrown there, by itself or
// by a fileBegin listener, reaches nobody and ends the process. Report it as a failed parse.
function reportPartErrors(form: Form) {
  const internals = form as unknown as FormInternals
  form.onPart = async function(part) {
    try {
      await form._handlePart(part)
    }
    catch (err) {
      internals._error.call(form, err)
    }
  }
}

// Formidable removes the files of a failed form after 1 ms, but one that is still being opened
// appears only later. Remove each again once it is closed.
function removeFilesOnError(form: Form) {
  const internals = form as unknown as FormInternals
  // The rest of a chunk still gets parsed after a failure, and nobody would remove those files.
  // Throwing here keeps them from being created.
  form.on('fileBegin', function() {
    if (internals.error) {
      throw internals.error
    }
  })
  form.once('error', function() {
    for (const {filepath, _writeStream} of internals.openedFiles) {
      _writeStream.once('close', function() {
        fs.unlink(filepath, function() {})
      })
    }
  })
}

// Once Formidable has parsed the whole form, it ignores write errors and reports a success
async function checkFilesWritten(form: Form) {
  const {openedFiles} = form as unknown as FormInternals
  const results = await Promise.allSettled(openedFiles.map(file => finished(file._writeStream)))
  const failed = results.find(result => result.status === 'rejected')
  if (failed) {
    await Promise.allSettled(openedFiles.map(file => unlink(file.filepath)))
    throw failed.reason
  }
}

export async function parseForm(form: Form, req: http.IncomingMessage) {
  reportPartErrors(form)
  removeFilesOnError(form)
  const result = await form.parse(req)
  await checkFilesWritten(form)
  // Formidable does not look at the content type of an empty body. Missing from its types.
  if ((form as unknown as {bytesExpected: number | null}).bytesExpected === 0) {
    throw Object.assign(new Error('The body is empty'), {httpCode: 400})
  }
  return result
}

// How long to go on reading a refused upload
const DISCARD_TIMEOUT = 30000

export function sendUploadError(
  req: express.Request
, res: express.Response
, status: number
, error: string
) {
  // Formidable pauses the request while it writes, and does not resume it after an error
  req.resume()
  res.status(status)
  if (req.complete || res.destroyed) {
    res.json({success: false, error: error})
    return
  }

  // Closing the connection with unread data resets it, and the client may lose the answer.
  // So send all of it now, but end it, which closes the connection, only after the upload.
  const body = JSON.stringify({success: false, error: error})
  res.set('Connection', 'close')
  res.type('json')
  res.set('Content-Length', String(Buffer.byteLength(body)))
  res.write(body)

  const timer = setTimeout(() => res.end(), DISCARD_TIMEOUT)
  req.once('end', () => res.end())
  res.once('close', function() {
    clearTimeout(timer)
  })
}
