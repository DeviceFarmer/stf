import util from 'util'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import pathutil from '../../../util/pathutil.js'
import devutil from '../../../util/devutil.js'
import {withTimeout} from '../../../util/timeout.js'
import {installResource} from './util/install.js'
import Resource from './util/resource.js'
import type {Abi, Adb, DeviceOptions, Minitouch} from '../../../types/device.js'
import adbSyrup from '../support/adb.js'
import abiSyrup from '../support/abi.js'

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(abiSyrup)
  .define(async function(options: DeviceOptions, adb: Adb, abi: Abi): Promise<Minitouch> {
    var log = logger.createLogger('device:resources:minitouch')

    var resources = {
      bin: new Resource({
        src: pathutil.requiredMatch(abi.all.map(function(supportedAbi: string) {
          return pathutil.module(util.format(
            '@devicefarmer/minitouch-prebuilt/prebuilt/%s/bin/minitouch%s'
          , supportedAbi
          , abi.pie ? '' : '-nopie'
          ))
        }))
      , dest: [
          '/data/local/tmp/minitouch'
        , '/data/data/com.android.shell/minitouch'
        ]
      , comm: 'minitouch'
      , mode: 0o755
      })
    }

    await withTimeout(devutil.killProcsByComm(
      adb
    , options.serial
    , resources.bin.comm
    , resources.bin.dest
    ), 15000)
    await installResource(adb, options.serial, log, resources.bin)

    return {
      bin: resources.bin.dest
    , run: function(cmd?: string) {
        return adb.shell(options.serial, util.format(
          'exec %s%s'
        , resources.bin.dest
        , cmd ? util.format(' %s', cmd) : ''
        ))
      }
    }
  })
