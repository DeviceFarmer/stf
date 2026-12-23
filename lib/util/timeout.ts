export class TimeoutError extends Error {
  constructor(message = 'operation timed out') {
    super(message)
    this.name = 'TimeoutError'
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise(function(resolve) {
    setTimeout(resolve, ms)
  })
}

// Rejects with a TimeoutError unless the promise settles within the given time. Differs from
// bluebird's .timeout() in two ways that matter when converting a call:
//
// - The source is never cancelled, so its .finally() does not run on a timeout. Whatever has to be
//   cleaned up then must be cleaned up by the caller.
// - The error is not a bluebird TimeoutError, and a native .catch() takes no error class. Convert a
//   .catch(Promise.TimeoutError, ...) together with the .timeout() it belongs to.
export function withTimeout<T>(
  promise: PromiseLike<T>
, ms: number
, message?: string
): Promise<T> {
  return new Promise<T>(function(resolve, reject) {
    const timer = setTimeout(function() {
      reject(new TimeoutError(message))
    }, ms)

    promise.then(function(value) {
      clearTimeout(timer)
      resolve(value)
    }, function(err) {
      clearTimeout(timer)
      reject(err)
    })
  })
}
