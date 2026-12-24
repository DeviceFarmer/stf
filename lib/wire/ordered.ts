import {randomUUID} from 'node:crypto'

import wire from './index.js'
import logger from '../util/logger.js'

type Channel = string | Buffer
type Handler = (channel: Channel, data: Buffer) => void

interface Sender {
  send(message: (string | Buffer)[]): unknown
}

interface ReceiverOptions {
  // Answers a command that is not run because its session is over.
  refuse?: (replyChannel: string) => void
  waitMs?: number
  maxStreams?: number
  maxHeld?: number
}

interface Held {
  deliver: () => void
  // When to stop waiting for the ones before it
  due: number
}

interface Stream {
  next: number
  held: Map<number, Held>
  // Numbers below this were sent before the device last changed hands
  staleBelow: number
  timer: ReturnType<typeof setTimeout> | null
}

const log = logger.createLogger('wire:ordered')

// How long a command waits for one sent before it. Commands in order never wait.
export const orderWaitMs = 250
// A stream ends when its sender pauses for this long. It has to be well above the wait, so that
// nothing of the old stream is held any more. It lets a receiver that missed the start of a stream,
// or the last command of one, take the next command at once.
export const streamIdleMs = 2000
const maxSenderStreams = 256

// Touches carry numbers of their own, see touch-gesture.ts
const touches = new Set([
  wire.TouchDownMessage, wire.TouchMoveMessage, wire.TouchUpMessage, wire.TouchCommitMessage
, wire.TouchResetMessage, wire.GestureStartMessage, wire.GestureStopMessage
].map(message => message.$code))

/**
 * Numbers the commands of one sender, per channel. Triproxies and processors take turns, so two
 * commands in a row can overtake each other on their way. They forward the numbers unread, and
 * receivers that do not know them skip them. Only for the channel of a device: who listens to
 * others may see just a part of the messages and would wait for the rest.
 */
export function numbered(push: Sender) {
  const streams = new Map<string, {id: string, next: number, sentAt: number}>()

  return {
    send([channel, data]: [Channel, Buffer]) {
      const envelope = wire.Envelope.decode(data)
      if (touches.has(envelope.type)) {
        push.send([channel, data])
        return
      }
      const key = channel.toString()
      const now = performance.now()
      let stream = streams.get(key)
      if (!stream || now - stream.sentAt >= streamIdleMs) {
        stream = {id: randomUUID(), next: 0, sentAt: now}
      }
      stream.sentAt = now
      // Keeps the least recently used first
      streams.delete(key)
      streams.set(key, stream)
      if (streams.size > maxSenderStreams) {
        streams.delete(streams.keys().next().value!)
      }
      push.send([channel, new wire.Envelope({
        ...envelope, orderId: stream.id, orderSeq: stream.next++
      }).encodeNB()])
    }
  }
}

/**
 * Hands over numbered commands in the order they were sent. A command that arrives too early waits
 * for the missing ones, but only for so long, as they may be lost. Commands without a number, from
 * an older unit, are handed over at once.
 */
export class OrderedReceiver {
  private readonly streams = new Map<string, Stream>()
  private readonly waitMs: number
  private readonly maxStreams: number
  private readonly maxHeld: number

  constructor(private readonly handler: Handler, private readonly options: ReceiverOptions = {}) {
    this.waitMs = options.waitMs ?? orderWaitMs
    this.maxStreams = options.maxStreams ?? 256
    this.maxHeld = options.maxHeld ?? 1000
  }

  readonly receive: Handler = (channel, data) => {
    let envelope: ReturnType<typeof wire.Envelope.decode>
    try {
      envelope = wire.Envelope.decode(data)
    }
    catch {
      // The handler reports it
      this.handler(channel, data)
      return
    }
    const {orderId: id, orderSeq: seq} = envelope
    if (id === null || seq === null) {
      this.handler(channel, data)
      return
    }
    const stream = this.stream(id)
    const deliver = () => {
      if (seq >= stream.staleBelow || this.outlivesSession(envelope)) {
        this.handler(channel, data)
      }
      else {
        log.info('Not running a command of an earlier session')
        if (envelope.channel) {
          this.options.refuse?.(envelope.channel)
        }
      }
    }
    // Later than the wait: late is better than never
    if (seq < stream.next) {
      deliver()
      return
    }
    stream.held.set(seq, {deliver, due: performance.now() + this.waitMs})
    if (stream.held.size > this.maxHeld) {
      this.skip(stream, Infinity)
    }
    else {
      this.drain(stream)
    }
  }

  /**
   * To be called when a release starts and when the device gets a new owner. Commands that wait are
   * not run any more, and neither are the missing ones before them.
   */
  endSession() {
    for (const stream of this.streams.values()) {
      stream.staleBelow = Math.max(stream.next, ...[...stream.held.keys()].map(seq => seq + 1))
    }
  }

  // Claims start a session, and the others name the one they are for
  private outlivesSession({type, message}: {type: number, message: Buffer}) {
    return type === wire.GroupMessage.$code || type === wire.AutomationLeaseMessage.$code ||
      type === wire.UngroupMessage.$code && !!wire.UngroupMessage.decode(message).reservationId
  }

  private stream(id: string): Stream {
    const stream = this.streams.get(id) ?? {next: 0, held: new Map(), staleBelow: 0, timer: null}
    // Keeps the least recently used first
    this.streams.delete(id)
    this.streams.set(id, stream)
    if (this.streams.size > this.maxStreams) {
      const [oldest, evicted] = this.streams.entries().next().value!
      this.streams.delete(oldest)
      this.skip(evicted, Infinity)
    }
    return stream
  }

  private drain(stream: Stream) {
    try {
      let entry: Held | undefined
      while ((entry = stream.held.get(stream.next))) {
        stream.held.delete(stream.next++)
        entry.deliver()
      }
    }
    finally {
      this.schedule(stream)
    }
  }

  private schedule(stream: Stream) {
    clearTimeout(stream.timer!)
    stream.timer = null
    // They are in the order of arrival, so the first one is due first
    const first = stream.held.values().next().value
    if (first) {
      stream.timer = setTimeout(() => {
        // After a busy moment the missing one may already be there, waiting to be read
        setImmediate(() => this.skip(stream, performance.now()))
      }, Math.max(1, first.due - performance.now()))
      stream.timer.unref?.()
    }
  }

  // Gives up on whatever is missing before the commands that are due
  private skip(stream: Stream, now: number) {
    const last = Math.max(-1, ...[...stream.held]
      .filter(([, entry]) => entry.due <= now).map(([seq]) => seq))
    const ready = [...stream.held].filter(([seq]) => seq <= last).sort(([a], [b]) => a - b)
    try {
      for (const [seq, entry] of ready) {
        if (seq !== stream.next) {
          log.warn('Went on without %d command(s) that did not arrive in time', seq - stream.next)
        }
        stream.next = seq + 1
        stream.held.delete(seq)
        entry.deliver()
      }
    }
    finally {
      this.drain(stream)
    }
  }
}
