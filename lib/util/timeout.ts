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

// Rejects with a TimeoutError unless the promise settles within the given time. The source is not
// cancelled: whatever has to be cleaned up on a timeout must be cleaned up by the caller.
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

// Like withTimeout, for a stream or connection that is being opened: one that opens after the time
// limit has no user anymore, so it is closed.
export function openWithTimeout<T extends {destroy(): unknown}>(
  opening: PromiseLike<T>
, ms: number
, message?: string
): Promise<T> {
  return withTimeout(opening, ms, message).catch(function(err) {
    opening.then(late => late.destroy(), () => {})
    throw err
  })
}
