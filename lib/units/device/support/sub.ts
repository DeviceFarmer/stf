import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import wireutil from '../../../wire/util.js'
import srv from '../../../util/srv.js'
import '../../../util/lifecycle.js'
import zmqutil from '../../../util/zmqutil.js'
import type {DeviceOptions, Sub} from '../../../types/device.js'

export default syrup.serial()
  .define(async function(options: DeviceOptions): Promise<Sub> {
    var log = logger.createLogger('device:support:sub')

    // Input
    var sub = zmqutil.socket('sub')

    await Promise.all(options.endpoints.sub.map(async function(endpoint) {
      const records = await srv.resolve(endpoint)
      await srv.attempt(records, async function(record) {
        log.info('Receiving input from "%s"', record.url)
        sub.connect(record.url)
      })
    }))

    // Establish always-on channels
    ;[wireutil.global].forEach(function(channel) {
      log.info('Subscribing to permanent channel "%s"', channel)
      sub.subscribe(channel)
    })
    return sub
  })
