// The webpack compilation hash of the running UI; the app unit serves the deployed one.
declare const __webpack_hash__: string | undefined

export const runningBuild: string | undefined =
  typeof __webpack_hash__ === 'undefined' ? undefined : __webpack_hash__

export const buildUrl = '/app/api/v1/build'

// Anything but a JSON answer with a hash (webpack dev server, a login page, a network error) is
// "unknown", never "changed".
export async function fetchServedBuild(fetchImpl: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const response = await fetchImpl(buildUrl, {
      cache: 'no-store'
      , credentials: 'same-origin'
      , headers: {Accept: 'application/json'}
    })
    if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) {
      return undefined
    }
    const body = await response.json() as {hash?: unknown} | null
    return typeof body?.hash === 'string' && body.hash ? body.hash : undefined
  }
  catch {
    return undefined
  }
}

// Calls onNewBuild once per deployed build that differs from the running one, so replicas of a
// rolling deploy answering in turn prompt at most once each.
export function createBuildCheck(options: {
  running: string | undefined
  fetchServed: () => Promise<string | undefined>
  onNewBuild: (served: string) => void
}): () => Promise<void> {
  const seen = new Set<string>()
  let pending: Promise<void> | null = null
  return function check() {
    if (!options.running) {
      return Promise.resolve()
    }
    pending ??= options.fetchServed()
      .then((served) => {
        if (served && served !== options.running && !seen.has(served)) {
          seen.add(served)
          options.onNewBuild(served)
        }
      })
      .finally(() => {
        pending = null
      })
    return pending
  }
}

export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && error.name === 'ChunkLoadError'
}
