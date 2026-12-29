import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import {delay, withTimeout} from '../../../util/timeout.js'
import type {
  Adb
, DevicePluginOptions
, GroupPlugin
, Router
, ZmqSocket
} from '../../../types/device-plugins.js'
import type {RebootMessage} from '../../../types/wire.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import groupSyrup from './group.js'
import {followSession} from './util/session.js'

export const rebootTimings = {
  // How long a device may take to go away once it has accepted the reboot
  goingDownMs: 10000
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(groupSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , group: GroupPlugin
  ) {
    var log = logger.createLogger('device:plugins:reboot')

    const session = followSession(group)
    let goingDown = 0

    // The next owner must not get a device that is about to go away
    group.beforeJoin(async() => {
      if (goingDown) {
        throw new Error('The device is rebooting')
      }
    })

    // Without a reservation it is for whoever has the device, or for nobody
    async function reboot({reservationId}: RebootMessage) {
      const signal = session()
      if (reservationId) {
        const owner = await group.get()
        signal.throwIfAborted()
        if (owner.reservationId !== reservationId) {
          throw new Error('The device was released')
        }
      }
      log.important('Rebooting')
      const rebooting = withTimeout(adb.reboot(options.serial), 30000)
      // Counted, since another request can fail because of the first one
      goingDown++
      rebooting.then(() => delay(rebootTimings.goingDownMs), () => {}).then(() => {
        goingDown--
      })
      await rebooting
    }

    router.on(wire.RebootMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)

      reboot(message)
        .then(function() {
          push.send([
            channel
          , reply.okay()
          ])
        })
        .catch(function(err) {
          log.error('Reboot failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })
  })
