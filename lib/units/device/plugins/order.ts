import syrup from '@devicefarmer/stf-syrup'

import type {
  DevicePluginOptions
, GroupPlugin
, ServicePlugin
} from '../../../types/device-plugins.js'
import orderSyrup, {type Input} from '../support/order.js'
import groupSyrup from './group.js'
import serviceSyrup from './service.js'

// Keeps commands that wait for an earlier one from running in the next session, and the keys of
// an owner from reaching the device once it is being released
export default syrup.serial()
  .dependency(orderSyrup)
  .dependency(groupSyrup)
  .dependency(serviceSyrup)
  .define(function(
    options: DevicePluginOptions
  , {receiver}: Input
  , group: GroupPlugin
  , service: ServicePlugin
  ) {
    group.on('leaving', () => {
      receiver.endSession()
      service.setInputEnabled(false)
    })
    group.on('join', owner => {
      receiver.endSession()
      service.setInputEnabled(true, owner.reservationId)
    })
  })
