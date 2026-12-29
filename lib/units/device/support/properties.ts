import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {withTimeout} from '../../../util/timeout.js'
import type {Adb, DeviceOptions, Properties} from '../../../types/device.js'
import adbSyrup from './adb.js'

export default syrup.serial()
  .dependency(adbSyrup)
  .define(function(options: DeviceOptions, adb: Adb): Promise<Properties> {
    var log = logger.createLogger('device:support:properties')

    function load() {
      log.info('Loading properties')
      return withTimeout(adb.getProperties(options.serial), 10000)
    }

    return load()
  })
