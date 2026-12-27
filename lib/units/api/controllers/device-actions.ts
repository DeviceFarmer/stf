import * as uuid from 'uuid'
import type {Response} from 'express'

import dbapi from '../../../db/api.js'
import apiutil from '../../../util/apiutil.js'
import logger from '../../../util/logger.js'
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

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const reservationChanged = () => new RequestError(409, 'Device reservation changed')

function sameReservation(device: DeviceDocument | undefined, expected: DeviceDocument) {
  return device?.owner?.email === expected.owner!.email &&
    device.owner.reservationId === expected.owner!.reservationId
}

// Gives the handler a device the requester may use, and answers with the error it throws. The
// signal aborts when the requester goes away.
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
    const closed = new AbortController()
    const close = () => closed.abort()
    res.once('close', close)
    try {
      if (reservationId?.value && device.owner!.reservationId !== reservationId.value) {
        throw reservationChanged()
      }
      if (device.platform === 'iOS' && device.usage === 'automation') {
        throw new RequestError(409, 'The iPhone is reserved for automation, so only Appium can ' +
          'use it; reserve it with usage "manual"')
      }
      await handler(device, closed.signal)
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
    }
  })
}

// Sends a command that the device answers. Fails when the answer does not come in time, and at once
// when the device goes away or is released, as there may be no answer then.
async function ask(
  req: ApiRequest
, device: DeviceDocument
, message: wireutil.Message
, signal: AbortSignal
): Promise<TransactionDoneMessage> {
  const {channelRouter, push, sub} = req.options
  const responseChannel = 'txn_' + uuid.v4()
  const waiting = new AbortController()
  const timer = setTimeout(() => {
    waiting.abort(new RequestError(504, 'Device is not responding'))
  }, answerTimeoutMs)
  const wentAway = (_channel: unknown, {serial}: {serial: string}) => {
    if (serial === device.serial) {
      waiting.abort(new RequestError(504, 'Device went away'))
    }
  }
  const sessionListener = wirerouter()
    .on(wire.DeviceAbsentMessage, wentAway)
    // A new worker: the one that was asked is gone
    .on(wire.DeviceReadyMessage, wentAway)
    .on(wire.LeaveGroupMessage, (_channel, left) => {
      if (left.serial === device.serial &&
          left.owner.reservationId === device.owner!.reservationId) {
        waiting.abort(left.reason === 'device_absent' ?
          new RequestError(504, 'Device went away') : reservationChanged())
      }
    })
    .handler()
  let answerListener: ReturnType<ReturnType<typeof wirerouter>['handler']>
  try {
    return await new Promise((resolve, reject) => {
      const stop = AbortSignal.any([signal, waiting.signal])
      stop.addEventListener('abort', () => reject(stop.reason), {once: true})
      answerListener = wirerouter()
        .on(wire.TransactionDoneMessage, (_channel, done) => {
          if (done.source === device.serial) {
            resolve(done)
          }
        })
        .handler()
      channelRouter.on(wireutil.global, sessionListener)
      channelRouter.on(responseChannel, answerListener)
      sub.subscribe(responseChannel)
      push.send([device.channel, wireutil.transaction(responseChannel, message)])
    })
  }
  finally {
    clearTimeout(timer)
    // A combined signal with a listener is kept in memory until it aborts
    waiting.abort()
    channelRouter.removeListener(wireutil.global, sessionListener)
    channelRouter.removeListener(responseChannel, answerListener!)
    sub.unsubscribe(responseChannel)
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
    if (!signal.aborted) {
      log.error('Unable to read screenshot "%s" from the storage', id, (err as Error).stack)
    }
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
    const answer = await ask(req, device, new wire.ScreenCaptureMessage(), signal)
    if (!answer.success) {
      throw new RequestError(500, 'The device could not take the screenshot: ' + answer.data)
    }
    const {href} = JSON.parse(answer.body || '{}') as {href?: unknown}
    const id = /^\/s\/image\/([\w-]+)(?:\/|$)/.exec(String(href))?.[1]
    if (!id) {
      throw new Error('Unexpected address of a screenshot: ' + href)
    }
    const image = await readScreenshot(storageUrl, id, signal)
    const type = imageType(image)
    await assertStillReserved(req, device)
    if (!signal.aborted) {
      res.set({'Content-Type': type, 'Cache-Control': 'no-store'}).send(image)
    }
  })
}

export {
  getScreenshot
}
