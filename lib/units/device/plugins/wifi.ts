import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import {withTimeout} from '../../../util/timeout.js'
import type {
  DevicePluginOptions
, Router
, ServicePlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import serviceSyrup from './service.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'

export default syrup.serial()
  .dependency(serviceSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .define(function(
    options: DevicePluginOptions
  , service: ServicePlugin
  , router: Router
  , push: ZmqSocket
  ) {
    var log = logger.createLogger('device:plugins:wifi')

    router.on(wire.WifiSetEnabledMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)
      log.info('Setting Wi-Fi "%s"', message.enabled)
      withTimeout(service.setWifiEnabled(message.enabled), 30000)
        .then(function() {
          push.send([
            channel
          , reply.okay()
          ])
        })
        .catch(function(err) {
          log.error('Setting Wi-Fi enabled failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    router.on(wire.WifiGetStatusMessage, function(channel) {
      var reply = wireutil.reply(options.serial)
      log.info('Getting Wi-Fi status')
      withTimeout(service.getWifiStatus(), 30000)
        .then(function(enabled) {
          push.send([
            channel
          , reply.okay(enabled ? 'wifi_enabled' : 'wifi_disabled')
          ])
        })
        .catch(function(err) {
          log.error('Getting Wi-Fi status failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })
  })
