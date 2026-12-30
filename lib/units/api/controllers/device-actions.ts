import {setTimeout as sleep} from 'node:timers/promises'

import * as uuid from 'uuid'
import type {Response} from 'express'

import dbapi from '../../../db/api.js'
import apiutil from '../../../util/apiutil.js'
import {iosUsesWdaScreen} from '../../../util/ios-device-status.js'
import logger from '../../../util/logger.js'
import {readUiTree} from '../../../util/ui-tree.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import wirerouter from '../../../wire/router.js'
import {withOwnedDevice} from './user.js'
import type {DeviceDocument} from '../../../types/stf.js'
import type {TransactionDoneMessage} from '../../../types/wire.js'
import type {ApiRequest} from '../../../types/units-api.js'

const log = logger.createLogger('api:controllers:device-actions')

const answerTimeoutMs = 60000
const storageTimeoutMs = 15000
const maxScreenshotSize = 20 * 1024 * 1024
const maxOutputLength = 5 * 1024 * 1024
const dumpTimeoutMs = 45000
const moveIntervalMs = 20
// How devices refuse a command of a session that is over
const releasedMessages = ['The device was released', 'Device session changed'
, 'Device session ended']
const iosKeys = ['home', 'del', 'enter']
// The device lifts the finger when this unit is gone, so it has to hear from a resting finger too
const restIntervalMs = 500
const idleTimeoutMs = 3000

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const stopped = () => new RequestError(503, 'The API unit is stopping')
const reservationChanged = () => new RequestError(409, 'Device reservation changed')

function sameReservation(device: DeviceDocument | undefined, expected: DeviceDocument) {
  return device?.owner?.email === expected.owner!.email &&
    device.owner.reservationId === expected.owner!.reservationId
}

// Gives the handler a device the requester may use, and answers with the error it throws. The
// signal aborts when the requester goes away or the unit stops.
function withReservedDevice(
  req: ApiRequest
, res: Response
, handler: (device: DeviceDocument, signal: AbortSignal) => Promise<unknown>
) {
  const {serial, reservationId} = req.swagger.params
  return withOwnedDevice(req, res, serial.value, 'Device is not owned by you or is not available'
  , async device => {
    if (res.destroyed) {
      return
    }
    const {stopping} = req.options
    const closed = new AbortController()
    const ended = new AbortController()
    const close = () => {
      closed.abort()
      ended.abort()
    }
    const stop = () => ended.abort(stopped())
    res.once('close', close)
    try {
      if (reservationId?.value && device.owner!.reservationId !== reservationId.value) {
        throw reservationChanged()
      }
      if (device.platform === 'iOS' && device.usage === 'automation') {
        throw new RequestError(409, 'The device is reserved for automation, so only Appium can ' +
          'use it; reserve it with usage "manual"')
      }
      if (stopping.aborted) {
        throw stopped()
      }
      stopping.addEventListener('abort', stop, {once: true})
      await handler(device, ended.signal)
    }
    catch (err) {
      if (closed.signal.aborted) {
        return
      }
      if (err instanceof RequestError) {
        apiutil.respond(res, err.status, err.message)
      }
      else {
        apiutil.internalError(res, 'Request for device "%s" failed: ', serial.value
        , (err as Error).stack)
      }
    }
    finally {
      res.off('close', close)
      stopping.removeEventListener('abort', stop)
    }
  })
}

// The signal for the work also aborts when the device goes away or is released
async function whileReserved<T>(
  req: ApiRequest
, device: DeviceDocument
, signal: AbortSignal
, work: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const {channelRouter} = req.options
  const ended = new AbortController()
  const wentAway = (_channel: unknown, {serial}: {serial: string}) => {
    if (serial === device.serial) {
      ended.abort(new RequestError(504, 'Device went away'))
    }
  }
  const listener = wirerouter()
    .on(wire.DeviceAbsentMessage, wentAway)
    // A new worker: the one that was asked is gone
    .on(wire.DeviceReadyMessage, wentAway)
    .on(wire.LeaveGroupMessage, (_channel, left) => {
      if (left.serial === device.serial &&
          left.owner.reservationId === device.owner!.reservationId) {
        ended.abort(left.reason === 'device_absent' ?
          new RequestError(504, 'Device went away') : reservationChanged())
      }
    })
    .handler()
  signal.throwIfAborted()
  channelRouter.on(wireutil.global, listener)
  try {
    return await work(AbortSignal.any([signal, ended.signal]))
  }
  finally {
    channelRouter.removeListener(wireutil.global, listener)
    // A combined signal with a listener is kept in memory until it aborts
    ended.abort()
  }
}

// Sends a command that the device answers, and collects what it sends before that. There may be no
// answer once the device goes away or is released, so that ends the wait.
async function ask(
  req: ApiRequest
, device: DeviceDocument
, message: wireutil.Message
, signal: AbortSignal
): Promise<{done: TransactionDoneMessage, output: string}> {
  const {channelRouter, commands, sub} = req.options
  const responseChannel = 'txn_' + uuid.v4()
  let timer: ReturnType<typeof setTimeout>
    , listener: ReturnType<ReturnType<typeof wirerouter>['handler']>
  try {
    return await whileReserved(req, device, signal, stop => new Promise((resolve, reject) => {
      stop.addEventListener('abort', () => reject(stop.reason), {once: true})
      timer = setTimeout(() => {
        reject(new RequestError(504, 'Device is not responding'))
      }, answerTimeoutMs)
      // Messages can overtake each other, so the last one may come before the others
      const parts = new Map<number, string>()
      let last: TransactionDoneMessage | null = null
      let size = 0
      const finish = () => {
        if (last && !last.success && releasedMessages.includes(last.data ?? '')) {
          reject(reservationChanged())
        }
        else if (last && (!last.success || parts.size >= last.seq)) {
          resolve({done: last
            , output: [...parts].sort(([a], [b]) => a - b).map(([, part]) => part).join('')})
        }
      }
      listener = wirerouter()
        .on(wire.TransactionProgressMessage, (_channel, {source, seq, data}) => {
          if (source === device.serial) {
            parts.set(seq, data ?? '')
            size += data?.length ?? 0
            if (size > maxOutputLength) {
              reject(new RequestError(500, 'The device sent too much'))
            }
            finish()
          }
        })
        .on(wire.TransactionDoneMessage, (_channel, done) => {
          if (done.source === device.serial) {
            last = done
            finish()
          }
        })
        .handler()
      channelRouter.on(responseChannel, listener)
      sub.subscribe(responseChannel)
      commands.send([device.channel, wireutil.transaction(responseChannel, message)])
    }))
  }
  finally {
    clearTimeout(timer!)
    if (listener!) {
      channelRouter.removeListener(responseChannel, listener)
      sub.unsubscribe(responseChannel)
    }
  }
}

// What the device sent may already show the session of the next user
async function assertStillReserved(req: ApiRequest, device: DeviceDocument) {
  const cursor = await dbapi.loadDevice(req.user.groups.subscribed, device.serial)
  const [current] = await cursor.toArray()
  if (!sameReservation(current, device)) {
    throw reservationChanged()
  }
}

// Reads from the blob route, which both the storage unit itself and a proxy in front of it have
async function readScreenshot(storageUrl: string, id: string, signal: AbortSignal) {
  const limit = AbortSignal.timeout(storageTimeoutMs)
  try {
    const response = await fetch(new URL(`/s/blob/${id}/screenshot`, storageUrl), {
      signal: AbortSignal.any([signal, limit])
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('HTTP ' + response.status)
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body!) {
      size += chunk.length
      if (size > maxScreenshotSize) {
        throw new Error('The file is larger than ' + maxScreenshotSize + ' bytes')
      }
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  catch (err) {
    signal.throwIfAborted()
    log.error('Unable to read screenshot "%s" from the storage', id, (err as Error).stack)
    throw limit.aborted ?
      new RequestError(504, 'The storage did not send the screenshot in time') :
      new RequestError(500, 'The storage did not send the screenshot')
  }
}

// S3 storage does not keep the type
function imageType(image: Buffer) {
  if (image.subarray(0, 3).toString('hex') === 'ffd8ff') {
    return 'image/jpeg'
  }
  if (image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return 'image/png'
  }
  throw new RequestError(500, 'The storage did not send a picture')
}

function getScreenshot(req: ApiRequest, res: Response) {
  const {storageUrl} = req.options
  return withReservedDevice(req, res, async(device, signal) => {
    if (!storageUrl) {
      throw new RequestError(501, 'Screenshots need the --storage-url option of the API unit')
    }
    const {done} = await ask(req, device, new wire.ScreenCaptureMessage(), signal)
    if (!done.success) {
      throw new RequestError(500, 'The device could not take the screenshot: ' + done.data)
    }
    const {href} = JSON.parse(done.body || '{}') as {href?: unknown}
    const id = /^\/s\/image\/([\w-]+)(?:\/|$)/.exec(String(href))?.[1]
    if (!id) {
      throw new Error('Unexpected address of a screenshot: ' + href)
    }
    const image = await readScreenshot(storageUrl, id, signal)
    const type = imageType(image)
    await assertStillReserved(req, device)
    signal.throwIfAborted()
    res.set({'Content-Type': type, 'Cache-Control': 'no-store'}).send(image)
  })
}

// Like the inspector of the STF page, but with a file for each call. The trap also removes it when
// the device closes the shell early, for example on a release.
function dumpCommand() {
  const file = `/data/local/tmp/stf-ui-${uuid.v4()}.xml`
  return `trap 'rm -f ${file}' HUP; uiautomator dump ${file} >/dev/null 2>&1; ` +
    `cat ${file} 2>/dev/null; rm -f ${file}`
}

function getUiTree(req: ApiRequest, res: Response) {
  return withReservedDevice(req, res, async(device, signal) => {
    const ios = device.platform === 'iOS'
    if (ios && !device.ios?.inspectable) {
      throw new RequestError(501, 'The UI of this device cannot be inspected')
    }
    const {width, height} = device.display ?? {}
    if (!width || !height) {
      throw new RequestError(500, 'The size of the screen is not known')
    }
    const {done, output} = await ask(req, device, ios ? new wire.IosSourceMessage() :
      new wire.ShellCommandMessage({command: dumpCommand(), timeout: dumpTimeoutMs}), signal)
    if (!done.success) {
      throw new RequestError(500, 'The device could not read its UI: ' + done.data)
    }
    const source = ios ? (JSON.parse(done.body || '{}') as {source?: unknown}).source : output
    const tree = readUiTree(String(source), ios, {width, height})
    if (!tree) {
      throw new RequestError(500, 'The device could not read its UI. Try again when nothing on ' +
        'the screen moves.')
    }
    await assertStillReserved(req, device)
    signal.throwIfAborted()
    res.set('Cache-Control', 'no-store')
    apiutil.respond(res, 200, 'UI tree', {...tree})
  })
}

// The touches of this unit. Devices run the gestures of one source in the order of their numbers.
const touchSource = uuid.v4()
let touchCount = 0
const touched = new Set<string>()

interface Pixel {
  x: number
  y: number
}

// The device takes fractions of the screen in its natural orientation
function toNatural(device: DeviceDocument, {x, y}: Pixel) {
  const {width, height, rotation} = device.display ?? {}
  if (!width || !height) {
    throw new RequestError(500, 'The size of the screen is not known')
  }
  const turned = rotation === 90 || rotation === 270
  const [shownWidth, shownHeight] = turned ? [height, width] : [width, height]
  if (x >= shownWidth || y >= shownHeight) {
    throw new RequestError(400, `The point is outside the screen, which is now ${shownWidth}x${
      shownHeight} pixels`)
  }
  const u = (Math.floor(x) + 0.5) / shownWidth
  const v = (Math.floor(y) + 0.5) / shownHeight
  switch (rotation) {
  case 90: return {x: 1 - v, y: u}
  case 180: return {x: 1 - u, y: 1 - v}
  case 270: return {x: v, y: 1 - u}
  default: return {x: u, y: v}
  }
}

// Puts a finger down at one point and lifts it at the other after the duration. The device does
// not confirm any of it.
async function touch(
  req: ApiRequest
, device: DeviceDocument
, points: {from: Pixel, to: Pixel}
, duration: number
, signal: AbortSignal
) {
  if (device.platform === 'iOS' && device.ios?.screen !== 'mjpeg' &&
      !iosUsesWdaScreen(device.version)) {
    throw new RequestError(501, 'This device takes touches only from the STF page')
  }
  const from = toNatural(device, points.from)
  const to = toNatural(device, points.to)
  if (touched.has(device.serial)) {
    throw new RequestError(409, 'Another touch is still running')
  }
  touched.add(device.serial)
  try {
    await whileReserved(req, device, signal, async stop => {
      const identity = {
        gestureId: `${touchSource}:${++touchCount}:${Date.now()}`
      , reservationId: device.owner!.reservationId ?? null
      }
      const contact = {...identity, contact: 0}
      const send = (message: wireutil.Message) =>
        req.options.push.send([device.channel, wireutil.envelope(message)])
      let count = 0
      const seq = () => count++ % 100
      const commit = () => send(new wire.TouchCommitMessage({...identity, seq: seq()}))
      // Lifts the finger and makes the device ignore the rest of this gesture. At once, as the unit
      // may be about to stop.
      const cancel = () => send(new wire.TouchResetMessage({...identity, seq: 0, cancel: true}))
      stop.addEventListener('abort', cancel, {once: true})
      try {
        send(new wire.GestureStartMessage({...identity, seq: seq(), idleTimeoutMs
          , displayWidth: device.display!.width!, displayHeight: device.display!.height!}))
        send(new wire.TouchDownMessage({...contact, ...from, seq: seq()}))
        commit()
        const start = performance.now()
        const moves = from.x !== to.x || from.y !== to.y
        let passed = 0
        while (passed < duration) {
          await sleep(Math.min(moves ? moveIntervalMs : restIntervalMs, duration - passed)
          , undefined, {signal: stop})
          // Read once per step, so that the last move always reaches the end
          passed = performance.now() - start
          if (moves) {
            const part = Math.min(1, passed / duration)
            send(new wire.TouchMoveMessage({...contact, seq: seq()
              , x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part}))
          }
          commit()
        }
        send(new wire.TouchUpMessage({...contact, seq: seq()}))
        commit()
        send(new wire.GestureStopMessage({...identity, seq: seq()}))
      }
      catch (err) {
        throw stop.aborted ? stop.reason : err
      }
      finally {
        stop.removeEventListener('abort', cancel)
      }
    })
  }
  finally {
    touched.delete(device.serial)
  }
}

// The definition of the call checks the types, and the limits that do not depend on the device
const inputOf = <T>(req: ApiRequest) => req.swagger.params.input!.value as T

function tap(req: ApiRequest, res: Response) {
  return withReservedDevice(req, res, async(device, signal) => {
    const {duration = 0, ...point} = inputOf<Pixel & {duration?: number}>(req)
    await touch(req, device, {from: point, to: point}, duration, signal)
    apiutil.respond(res, 200, 'Tap sent')
  })
}

function swipe(req: ApiRequest, res: Response) {
  return withReservedDevice(req, res, async(device, signal) => {
    const {duration = 300, ...points} =
      inputOf<{from: Pixel, to: Pixel, duration?: number}>(req)
    await touch(req, device, points, duration, signal)
    apiutil.respond(res, 200, 'Swipe sent')
  })
}

// Never log the text, or put it into an error: it may be a password
function typeText(req: ApiRequest, res: Response) {
  return withReservedDevice(req, res, async device => {
    const {text} = inputOf<{text: string}>(req)
    if (device.platform !== 'iOS' && !/^[\n\t\x20-\x7e]*$/.test(text)) {
      throw new RequestError(400, 'Android can only type ASCII characters, line breaks and tabs')
    }
    req.options.commands.send([device.channel, wireutil.envelope(
      new wire.TypeMessage({text, reservationId: device.owner!.reservationId ?? null}))])
    apiutil.respond(res, 200, 'Text sent')
  })
}

function pressKey(req: ApiRequest, res: Response) {
  return withReservedDevice(req, res, async device => {
    const {key} = inputOf<{key: string}>(req)
    if (device.platform === 'iOS' && !iosKeys.includes(key)) {
      throw new RequestError(501, 'An iPhone only has these keys: ' + iosKeys.join(', '))
    }
    req.options.commands.send([device.channel, wireutil.envelope(
      new wire.KeyPressMessage({key, reservationId: device.owner!.reservationId ?? null}))])
    apiutil.respond(res, 200, 'Key sent')
  })
}

export {
  getScreenshot
, getUiTree
, pressKey
, swipe
, tap
, typeText
}
