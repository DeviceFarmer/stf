import syrup from '@devicefarmer/stf-syrup'

import type {DevicePluginOptions, GroupPlugin} from '../../../types/device-plugins.js'
import orderSyrup, {type Input} from '../support/order.js'
import groupSyrup from './group.js'

// Keeps commands that wait for an earlier one from running in the next session
export default syrup.serial()
  .dependency(orderSyrup)
  .dependency(groupSyrup)
  .define(function(options: DevicePluginOptions, {receiver}: Input, group: GroupPlugin) {
    group.on('leaving', () => receiver.endSession())
    group.on('join', () => receiver.endSession())
  })
