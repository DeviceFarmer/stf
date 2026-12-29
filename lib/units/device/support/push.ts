import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import srv from '../../../util/srv.js'
import zmqutil from '../../../util/zmqutil.js'
import type {DeviceOptions, Push} from '../../../types/device.js'

export default syrup.serial()
  .define(async function(options: DeviceOptions): Promise<Push> {
    var log = logger.createLogger('device:support:push')

    // Output
    var push = zmqutil.socket('push')

    await Promise.all(options.endpoints.push.map(async function(endpoint) {
      const records = await srv.resolve(endpoint)
      await srv.attempt(records, async function(record) {
        log.info('Sending output to "%s"', record.url)
        push.connect(record.url)
      })
    }))
    return push
  })
