import util from 'util'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import pathutil from '../../../util/pathutil.js'
import devutil from '../../../util/devutil.js'
import {withTimeout} from '../../../util/timeout.js'
import {installResource} from './util/install.js'
import Resource from './util/resource.js'
import type {Abi, Adb, DeviceOptions, Minirev, Properties} from '../../../types/device.js'
import adbSyrup from '../support/adb.js'
import propertiesSyrup from '../support/properties.js'
import abiSyrup from '../support/abi.js'

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(propertiesSyrup)
  .dependency(abiSyrup)
  .define(async function(
    options: DeviceOptions
  , adb: Adb
  , properties: Properties
  , abi: Abi
  ): Promise<Minirev> {
    var log = logger.createLogger('device:resources:minirev')

    var resources = {
      bin: new Resource({
        src: pathutil.requiredMatch(abi.all.map(function(supportedAbi: string) {
          return pathutil.module(util.format(
            '@devicefarmer/minirev-prebuilt/prebuilt/%s/bin/minirev%s'
          , supportedAbi
          , abi.pie ? '' : '-nopie'
          ))
        }))
      , dest: [
          '/data/local/tmp/minirev'
        , '/data/data/com.android.shell/minirev'
        ]
      , comm: 'minirev'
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
    }
  })
