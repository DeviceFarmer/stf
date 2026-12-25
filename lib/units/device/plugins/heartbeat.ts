import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import lifecycle from '../../../util/lifecycle.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import type {DevicePluginOptions, ZmqSocket} from '../../../types/device-plugins.js'
import pushSyrup from '../support/push.js'

export default syrup.serial()
  .dependency(pushSyrup)
  .define(function(options: DevicePluginOptions, push: ZmqSocket) {
    const log = logger.createLogger('device:plugins:heartbeat')

    function beat() {
      push.send([
        wireutil.global
      , wireutil.envelope(new wire.DeviceHeartbeatMessage(
          options.serial
        ))
      ])
    }

    var timer = setInterval(beat, options.heartbeatInterval)

    lifecycle.observe(function() {
      clearInterval(timer)
    })

    // The provider ended without stopping this worker. Nobody looks after it anymore, and the next
    // provider starts a worker of its own for the device.
    function stopWithoutProvider() {
      if (lifecycle.ending) {
        return
      }
      log.warn('The provider is gone, stopping')
      // Before the owner leaves, or the device looks available until the heartbeat times out
      push.send([
        wireutil.global
      , wireutil.envelope(new wire.DeviceAbsentMessage(
          options.serial
        ))
      ])
      // Without anything to wait for, the process would exit before that is sent
      lifecycle.observe(() => new Promise(setImmediate))
      lifecycle.graceful()
    }

    // Only if there is a parent process
    if (process.send) {
      process.once('disconnect', stopWithoutProvider)
      if (!process.connected) {
        stopWithoutProvider()
      }
    }
  })
