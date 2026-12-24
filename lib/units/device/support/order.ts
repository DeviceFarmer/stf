import syrup from '@devicefarmer/stf-syrup'

import wirerouter from '../../../wire/router.js'
import wireutil from '../../../wire/util.js'
import {OrderedReceiver} from '../../../wire/ordered.js'
import type {DeviceOptions, Push, Router} from '../../../types/device.js'
import pushSyrup from './push.js'

export interface Input {
  router: Router
  receiver: OrderedReceiver
}

export default syrup.serial()
  .dependency(pushSyrup)
  .define(function(options: DeviceOptions, push: Push): Input {
    const router = wirerouter()
    const receiver = new OrderedReceiver(router.handler(), {
      refuse(replyChannel) {
        push.send([replyChannel, wireutil.reply(options.serial).fail('The device was released')])
      }
    })
    return {router, receiver}
  })
