import type EventEmitter from 'eventemitter3'

import BroadcastSet from '../util/broadcastset.js'
import type {AndroidDisplayTarget} from '../../../../../types/android-display.js'
import type {H264FrameKind, H264Header} from './producer.js'

// Restart scrcpy only when the long side of the viewer changes this much
const RESIZE_THRESHOLD = 0.2
const RESIZE_DEBOUNCE = 1000
// The browser sends its size right after `on`; without one, stream natively
const FIRST_SIZE_TIMEOUT = 1000

export interface H264Client {
  start(banner: string): void
  header(json: string): void
  frame(kind: H264FrameKind, data: Buffer): void
  unavailable(): void
  displays?(): void
}

type ProducerEvents = {
  header: (h: H264Header) => void
  frame: (kind: H264FrameKind, data: Buffer) => void
  unavailable: (reason: string) => void
  stop: () => void
}

export interface H264SessionProducer extends EventEmitter.EventEmitter<ProducerEvents> {
  readonly available: boolean
  start(maxSize: number): Promise<void>
  stop(): Promise<void>
  restart(maxSize: number): Promise<void>
  requestKeyframe(): void
}

interface SessionLog {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
}

export interface H264SessionDeps {
  producer: H264SessionProducer
  display: {target: AndroidDisplayTarget}
  // false with --screen-codec jpeg
  enabled: boolean
  log: SessionLog
}

export type H264Session = ReturnType<typeof createH264Session>

function longSide(width: number, height: number) {
  return Math.max(width, height)
}

/**
 * Shares one scrcpy stream between the H.264 viewers of a device: starts it
 * for the first viewer, stops it after the last one, and replays the current
 * banner and header to viewers joining a running stream.
 */
export function createH264Session({producer, display, enabled, log}: H264SessionDeps) {
  const set = new BroadcastSet<H264Client>()
  let banner: string | null = null
  let header: string | null = null
  // long side of the latest viewer size, 0 until one is known
  let wantedSize = 0
  // long side scrcpy was started with, null while it is not
  let runningSize: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  function clearTimer() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  function differs(size: number, running: number) {
    return Math.abs(size - running) > running * RESIZE_THRESHOLD
  }

  function launch(size: number) {
    clearTimer()
    runningSize = size
    log.info('Starting H.264 screen with max size %d', size)
    producer.start(size).catch(err => log.warn('Unable to start H.264 screen: %s', err))
  }

  function restartIfResized() {
    timer = null
    if (!set.count || runningSize === null || !differs(wantedSize, runningSize)) {
      return
    }
    runningSize = wantedSize
    log.info('Restarting H.264 screen with max size %d', wantedSize)
    producer.restart(wantedSize).catch(err => log.warn('Unable to restart H.264 screen: %s', err))
  }

  function bannerFor(h: H264Header) {
    const target = display.target
    return JSON.stringify({
      version: 1
    , realWidth: h.width
    , realHeight: h.height
    , virtualWidth: h.width
    , virtualHeight: h.height
    , orientation: target.rotation
    , quirks: {dumb: false, alwaysUpright: true, tear: false}
    , display: target
    })
  }

  producer.on('header', h => {
    banner = bannerFor(h)
    header = JSON.stringify({codec: h.codec, width: h.width, height: h.height})
    for (const client of set.values()) {
      client?.start(banner)
      client?.header(header)
    }
  })

  producer.on('frame', (kind, data) => {
    for (const client of set.values()) {
      client?.frame(kind, data)
    }
  })

  // Also emitted between retries: the stream is gone, the viewers are not.
  producer.on('stop', () => {
    banner = null
    header = null
  })

  producer.on('unavailable', reason => {
    log.warn('H.264 screen unavailable: %s', reason)
    for (const id of set.keys()) {
      const client = set.get(id)
      set.remove(id)
      client?.unavailable()
    }
  })

  set.on('insert', id => {
    const client = set.get(id)!
    client.displays?.()
    if (banner && header) {
      client.start(banner)
      client.header(header)
    }
  })

  // Viewers send their size after joining (`on`, then `size`).
  set.on('nonempty', () => {
    timer = setTimeout(() => {
      timer = null
      if (set.count && runningSize === null) {
        const {width, height} = display.target
        log.info('No viewer size for the H.264 screen, using the display size')
        launch(longSide(width, height))
      }
    }, FIRST_SIZE_TIMEOUT)
  })

  set.on('empty', () => {
    clearTimer()
    wantedSize = 0
    runningSize = null
    banner = null
    header = null
    log.info('Stopping H.264 screen, no viewers left')
    producer.stop().catch(err => log.warn('Unable to stop H.264 screen: %s', err))
  })

  return {
    set
  , available() {
      return enabled && producer.available
    }
  , updateSize(width: number, height: number) {
      if (!Number.isSafeInteger(width) || width <= 0 ||
          !Number.isSafeInteger(height) || height <= 0) {
        return
      }
      if (!set.count) {
        return
      }
      wantedSize = longSide(width, height)
      if (runningSize === null) {
        launch(wantedSize)
        return
      }
      clearTimer()
      if (differs(wantedSize, runningSize)) {
        timer = setTimeout(restartIfResized, RESIZE_DEBOUNCE)
      }
    }
  , requestKeyframe() {
      producer.requestKeyframe()
    }
  , stop() {
      clearTimer()
      return producer.stop()
    }
  }
}
