/**
* Copyright © 2019-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import syrup from '@devicefarmer/stf-syrup'
import logger from '../../../util/logger.js'
import promiseutil from '../../../util/promiseutil.js'
import type {Adb, DeviceOptions} from '../../../types/device.js'

var require = createRequire(import.meta.url)

export default syrup.serial()
  .define(async function(options: DeviceOptions): Promise<Adb> {
    var log = logger.createLogger('device:support:adb')
    var adb: Adb = require('../../../util/adbutil.js').default(options)

    function ensureBootComplete() {
      // The signal stops adbkit polling the device once the time is up
      return promiseutil.periodicNotify(
          adb.waitBootComplete(options.serial, {
            signal: AbortSignal.timeout(options.bootCompleteTimeout)
          })
        , 1000
        , function() {
            log.info('Waiting for boot to complete')
          }
        )
    }

    try {
      await ensureBootComplete()
    }
    catch (err) {
      if ((err as Error).name === 'TimeoutError') {
        // adb keeps listing a device whose adbd hangs, and no command gets through to restart it
        log.error('Device "%s" did not answer or finish booting within %d s. If it is already ' +
          'running and adb still lists it, its adbd has probably stopped answering: then reboot ' +
          'the device, or switch USB debugging off and on'
        , options.serial
        , options.bootCompleteTimeout / 1000
        )
      }
      throw err
    }
    return adb
  })
