import syrup from '@devicefarmer/stf-syrup'

import type {Channels, DeviceOptions, Router, Sub} from '../../../types/device.js'
import subSyrup from './sub.js'
import channelsSyrup from './channels.js'
import orderSyrup, {type Input} from './order.js'

export default syrup.serial()
  .dependency(subSyrup)
  .dependency(channelsSyrup)
  .dependency(orderSyrup)
  .define(function(
    options: DeviceOptions
  , sub: Sub
  , channels: Channels
  , {router, receiver}: Input
  ): Router {
    sub.on('message', receiver.receive)

    // Special case, we're hooking into a message that's not actually routed.
    router.on({$code: 'message'}, function(channel) {
      channels.keepalive(channel)
    })

    return router
  })
