import fs from 'fs'
import type http from 'http'

import type * as Formidable from 'formidable'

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

export async function parseForm(form: Form, req: http.IncomingMessage) {
  reportPartErrors(form)
  removeFilesOnError(form)
  const result = await form.parse(req)
  // Formidable does not look at the content type of an empty body. Missing from its types.
  if ((form as unknown as {bytesExpected: number | null}).bytesExpected === 0) {
    throw Object.assign(new Error('The body is empty'), {httpCode: 400})
  }
  return result
}
