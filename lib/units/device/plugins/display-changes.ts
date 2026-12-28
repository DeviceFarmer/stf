import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import lifecycle from '../../../util/lifecycle.js'
import {delay, withTimeout} from '../../../util/timeout.js'
import type {
  DevicePluginOptions
, DisplayProperties
, GroupPlugin
, ServicePlugin
, SoloPlugin
} from '../../../types/device-plugins.js'
import foldablePostureSyrup, {type FoldablePosture} from './foldable-posture.js'
import groupSyrup from './group.js'
import serviceSyrup from './service.js'
import soloSyrup from './solo.js'
import streamSyrup, {watchDisplayWhileViewed} from './screen/stream.js'
import displaySyrup, {
  normalizeDisplayProperties
, type AndroidDisplayRegistry
} from './util/display.js'

type ScreenStream = typeof streamSyrup extends syrup.Syrup<infer T> ? T : never

const checkIntervalMs = 2000
const confirmDelayMs = 200
const joinTimeoutMs = 2000

type Size = Pick<DisplayProperties, 'width' | 'height'>

const sameSize = (left: Size, right: Size) =>
  left.width === right.width && left.height === right.height

type Display = Size & Pick<DisplayProperties, 'density'>

// The size does not depend on the rotation, which has its own event. The rest never changes alone,
// or changes all the time, like the refresh rate of some screens.
const sameDisplay = (left: Display, right: Display) =>
  sameSize(left, right) && left.density === right.density

// Android reports rotations, but not that a foldable switched to its other screen. So this asks
// at the start, before, during and right after a session, and publishes the identity again if the display is
// another one. Other devices only change with "wm size", so they are only asked before and after a
// session, and while somebody watches the screen.
export default syrup.serial()
  .dependency(displaySyrup)
  .dependency(foldablePostureSyrup)
  .dependency(groupSyrup)
  .dependency(serviceSyrup)
  .dependency(soloSyrup)
  .dependency(streamSyrup)
  .define(function(
    _options: DevicePluginOptions
  , display: AndroidDisplayRegistry
  , foldablePosture: Pick<FoldablePosture, 'supported' | 'on'>
  , group: GroupPlugin
  , service: ServicePlugin
  , solo: SoloPlugin
  , stream: Pick<ScreenStream, 'broadcastSet' | 'h264'>
  ) {
    const log = logger.createLogger('device:plugins:display-changes')
    let published = {...display.properties}
    let checking: Promise<void> | null = null
    // Whether something changed during the check, so its result may be out of date
    let checkAgain = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const read = async() => normalizeDisplayProperties(await service.getDisplay(display.id))

    const isCurrent = (found: DisplayProperties) => sameDisplay(found, published) &&
      sameSize(found, display.target)

    async function update() {
      const found = await read()
      if (isCurrent(found)) {
        return
      }
      // Halfway through a fold or a rotation, the size may be a mix of before and after
      await delay(confirmDelayMs)
      const {rotation: _rotation, ...current} = await read()
      if (!sameDisplay(found, current)) {
        checkAgain = true
        return
      }
      if (!current.width || !current.height || display.isTransitioning || lifecycle.ending) {
        return
      }
      if (!sameSize(current, display.target)) {
        if (foldablePosture.supported) {
          await display.refresh()
        }
        else {
          display.updateSize(current)
        }
        if (!sameSize(current, display.target) || display.isTransitioning) {
          return
        }
      }
      if (!sameDisplay(published, current)) {
        log.info('Display changed from %dx%d to %dx%d', published.width, published.height
        , current.width, current.height)
        // Not every screen tells its physical size
        delete display.properties.size
        Object.assign(display.properties, current)
        published = {...display.properties}
        solo.publishIdentity()
      }
    }

    async function runChecks() {
      do {
        checkAgain = false
        await update().catch(err => log.debug('Unable to check the display: %s', err))
      } while (checkAgain && !lifecycle.ending)
      // Here and not in a callback, so that no request for a check is lost in between
      checking = null
    }

    function check() {
      if (!checking && !lifecycle.ending) {
        checking = runChecks()
      }
      return checking ?? Promise.resolve()
    }

    // A check that is under way may have read the display too early
    function checkFromNow() {
      checkAgain = true
      return check()
    }

    function stop() {
      clearTimeout(timer)
    }

    // So that the owner finds the right size from the start
    group.beforeJoin(() => withTimeout(checkFromNow(), joinTimeoutMs)
      .catch(err => log.warn('Unable to check the display before a session: %s', err)))
    group.on('join', () => {
      stop()
      if (foldablePosture.supported) {
        timer = setInterval(check, checkIntervalMs)
      }
    })
    const stopWatching = foldablePosture.supported ? () => {} :
      watchDisplayWhileViewed([stream.broadcastSet, stream.h264.set], check)
    group.on('leave', () => {
      stop()
      // The release puts a foldable back to its real posture
      timer = setTimeout(checkFromNow, checkIntervalMs)
    })
    // The screen stream may notice a fold first
    display.on('change', target => {
      if (!sameSize(target, published)) {
        checkFromNow()
      }
    })
    // Also when the cleanup puts back the posture of a session that was cut off
    foldablePosture.on('change', checkFromNow)
    lifecycle.observe(stop)
    lifecycle.observe(stopWatching)
    // The start may have put back a posture that an earlier worker left, after the display was read
    check()
  })
