// Runs the function and returns the rejections nobody handled meanwhile. In a unit such a rejection
// ends the process, but mocha does not reliably fail a test for it.
export async function unhandledRejections(run: () => unknown) {
  const reasons: unknown[] = []
  const listener = (reason: unknown) => {
    reasons.push(reason)
  }
  const previous = process.listeners('unhandledRejection')
  process.removeAllListeners('unhandledRejection')
  process.on('unhandledRejection', listener)
  try {
    await run()
    // Node reports them once the microtask queue is empty
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
  }
  finally {
    process.removeListener('unhandledRejection', listener)
    previous.forEach(other => process.on('unhandledRejection', other))
  }
  return reasons
}
