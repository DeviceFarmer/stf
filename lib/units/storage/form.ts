import type http from 'http'

import type * as Formidable from 'formidable'

type Form = InstanceType<typeof Formidable.IncomingForm>

// Formidable handles each part in an async event listener, so an error thrown there, by itself or
// by a fileBegin listener, reaches nobody and ends the process. Report it as a failed parse.
function reportPartErrors(form: Form) {
  // Missing from the type declarations
  const {_error} = form as unknown as {_error(this: Form, err: unknown): void}
  form.onPart = async function(part) {
    try {
      await form._handlePart(part)
    }
    catch (err) {
      _error.call(form, err)
    }
  }
}

export async function parseForm(form: Form, req: http.IncomingMessage) {
  reportPartErrors(form)
  const result = await form.parse(req)
  // Formidable does not look at the content type of an empty body. Missing from its types.
  if ((form as unknown as {bytesExpected: number | null}).bytesExpected === 0) {
    throw Object.assign(new Error('The body is empty'), {httpCode: 400})
  }
  return result
}
