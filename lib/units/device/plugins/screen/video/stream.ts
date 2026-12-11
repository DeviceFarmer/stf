import type {AndroidDisplayTarget} from '../../../../../types/android-display.js'
import {RECORDING_LIMIT_SECONDS} from './capture.js'
import {MAX_VIDEO_MESSAGE_BYTES, type VideoPacket} from './mp4.js'

export const MAX_QUEUED_VIDEO_BYTES = 2 * MAX_VIDEO_MESSAGE_BYTES
export type VideoDelivery = 'realtime' | 'all'
const RECORDING_ROLLOVER_MS = (RECORDING_LIMIT_SECONDS - 5) * 1000
const FIRST_KEYFRAME_TIMEOUT_MS = 20000

interface VideoViewer {
  authorized: () => boolean
  bufferedBytes: () => number
  send: (message: Buffer | string) => void
  waiting: () => void
  unavailable: () => void
  revoke: () => void
}

interface VideoStreamOptions {
  delivery: VideoDelivery
  display: () => AndroidDisplayTarget
  capture: (display: AndroidDisplayTarget, signal: AbortSignal) => AsyncIterable<VideoPacket>
  onError: (error: unknown) => void
}

export class AndroidVideoStream {
  // A dependent fragment must never be sent after any dropped fragment.
  private readonly viewers = new Map<VideoViewer, boolean>()
  private capture: AbortController | null = null
  private running = false
  private closed = false

  constructor(private readonly options: VideoStreamOptions) {}

  watch(viewer: VideoViewer) {
    if (this.closed || !viewer.authorized()) {
      viewer.revoke()
      return () => {}
    }
    this.viewers.set(viewer, false)
    this.start()
    return () => {
      this.viewers.delete(viewer)
      if (!this.viewers.size) {
        this.capture?.abort()
      }
    }
  }

  restart() {
    this.capture?.abort()
  }

  revoke() {
    this.clear(viewer => viewer.revoke())
  }

  close() {
    this.closed = true
    this.revoke()
  }

  private clear(notify: (viewer: VideoViewer) => void) {
    const viewers = Array.from(this.viewers.keys())
    this.viewers.clear()
    this.capture?.abort()
    viewers.forEach(notify)
  }

  private start() {
    if (this.running || this.closed || !this.viewers.size) {
      return
    }
    this.running = true
    this.run().finally(() => {
      this.running = false
      this.start()
    })
  }

  private async run() {
    const controller = new AbortController()
    const {signal} = controller
    this.capture = controller
    const started = Date.now()
    const startupTimeout = () => setTimeout(() => {
      this.fail(new Error('Android video capture did not produce a keyframe'))
    }, FIRST_KEYFRAME_TIMEOUT_MS)
    let timeout: ReturnType<typeof setTimeout> | undefined = startupTimeout()
    const waiting = () => {
      for (const viewer of this.viewers.keys()) {
        this.viewers.set(viewer, false)
        viewer.waiting()
      }
    }
    try {
      const display = this.options.display()
      let init: Extract<VideoPacket, {type: 'init'}> | undefined
      waiting()
      for await (const packet of this.options.capture(display, signal)) {
        if (signal.aborted) {
          break
        }
        if (packet.type === 'init') {
          if (init) {
            clearTimeout(timeout)
            timeout = startupTimeout()
            waiting()
          }
          init = packet
        }
        else if (init) {
          if (packet.key && timeout) {
            clearTimeout(timeout)
            timeout = undefined
          }
          this.broadcast(init, packet, display.rotation)
        }
      }
      if (!signal.aborted && Date.now() - started < RECORDING_ROLLOVER_MS) {
        this.fail(new Error('Android video capture ended early'))
      }
      // screenrecord has a time limit. A new capture sends fresh initialization
      // data and a new timeline once the old process has stopped.
    }
    catch (error) {
      if (!signal.aborted) {
        this.fail(error)
      }
    }
    finally {
      clearTimeout(timeout)
      this.capture = null
    }
  }

  private fail(error: unknown) {
    this.options.onError(error)
    this.clear(viewer => viewer.unavailable())
  }

  private broadcast(
    init: Extract<VideoPacket, {type: 'init'}>
  , packet: Extract<VideoPacket, {type: 'fragment'}>
  , rotation: number
  ) {
    for (const [viewer, synchronized] of this.viewers) {
      if (!viewer.authorized()) {
        this.viewers.delete(viewer)
        viewer.revoke()
        continue
      }
      if (!synchronized && !packet.key) {
        continue
      }
      const start = synchronized ? '' : 'avc start ' +
        JSON.stringify({codec: init.codec, rotation, delivery: this.options.delivery})
      const bytes = packet.data.length + (synchronized ? 0 : init.data.length + start.length)
      if (viewer.bufferedBytes() + bytes > MAX_QUEUED_VIDEO_BYTES) {
        if (this.options.delivery === 'all') {
          this.viewers.delete(viewer)
          viewer.unavailable()
        }
        else {
          this.viewers.set(viewer, false)
        }
        continue
      }
      if (!synchronized) {
        viewer.send(start)
        viewer.send(init.data)
        this.viewers.set(viewer, true)
      }
      viewer.send(packet.data)
    }
    if (!this.viewers.size) {
      this.capture?.abort()
    }
  }
}
