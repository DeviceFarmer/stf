export interface Summary {
  median: number
  p95: number
  max: number
  count: number
}

// Nearest-rank percentile: the smallest value with at least p percent of the
// samples at or below it.
export function percentile(values: number[], p: number): number {
  if (!values.length) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.max(1, Math.ceil(p / 100 * sorted.length))
  return sorted[Math.min(rank, sorted.length) - 1]!
}

export function summarize(values: number[]): Summary {
  return {
    median: percentile(values, 50)
  , p95: percentile(values, 95)
  , max: values.length ? Math.max(...values) : 0
  , count: values.length
  }
}

// Frames are row-major luma buffers of equal size. Only the central 60% of
// the buffer is compared (a horizontal band of rows), so the status bar,
// navigation bar and blinking cursors at the edges do not count as change.
// Returns the mean absolute luma difference over that band.
export function lumaDiff(prev: Uint8ClampedArray, next: Uint8ClampedArray): number {
  const length = Math.min(prev.length, next.length)
  const from = Math.floor(length * 0.2)
  const to = Math.ceil(length * 0.8)
  if (to <= from) {
    return 0
  }
  let sum = 0
  for (let i = from; i < to; i++) {
    sum += Math.abs(prev[i]! - next[i]!)
  }
  return sum / (to - from)
}

export function changed(
  prev: Uint8ClampedArray
, next: Uint8ClampedArray
, threshold: number
): boolean {
  return lumaDiff(prev, next) > threshold
}

// A missing data-screen-codec attribute means a build from before the H.264
// stream existed, which only has the JPEG one.
export function assertCodec(mode: string, actual: string | null): void {
  const codec = actual ?? 'jpeg'
  if ((mode === 'jpeg' || mode === 'h264') && mode !== codec) {
    throw new Error(`requested screen codec ${mode} but the page ran ${codec}`)
  }
}

export interface NetworkConditions {
  offline: boolean
  latency: number
  downloadThroughput: number
  uploadThroughput: number
}

// '20mbps-40ms' is 20 Mbit/s each way and 40 ms added round trip, in the shape
// of CDP Network.emulateNetworkConditions (throughput in bytes per second).
export function parseThrottle(spec: string): NetworkConditions {
  const match = /^(\d+(?:\.\d+)?)mbps-(\d+)ms$/.exec(spec)
  if (!match || Number(match[1]) <= 0) {
    throw new Error(`--throttle must look like 20mbps-40ms, got '${spec}'`)
  }
  const bytesPerSec = Number(match[1]) * 1000000 / 8
  return {
    offline: false
  , latency: Number(match[2])
  , downloadThroughput: bytesPerSec
  , uploadThroughput: bytesPerSec
  }
}
