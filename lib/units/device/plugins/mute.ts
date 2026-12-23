import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import type {
  DevicePluginOptions
, GroupPlugin
, ServicePlugin
} from '../../../types/device-plugins.js'
import groupSyrup from './group.js'
import serviceSyrup from './service.js'

export default syrup.serial()
  .dependency(groupSyrup)
  .dependency(serviceSyrup)
  .define(async function(
    options: DevicePluginOptions
  , group: GroupPlugin
  , service: ServicePlugin
  ) {
    var log = logger.createLogger('device:plugins:mute')

    function setMasterMute(mode: boolean) {
      service.setMasterMute(mode).catch(function(err) {
        log.warn('Unable to set master mute', err.stack)
      })
    }

    switch (options.muteMaster) {
    case 'always':
      log.info('Pre-emptively muting master volume')

      setMasterMute(true)

      group.on('leave', function() {
        log.info('Muting master volume again just in case it was re-enabled')
        setMasterMute(true)
      })

      break
    case 'inuse':
      log.info('Will mute master volume during use only')

      group.on('join', function() {
        log.info('Muting master volume during use')
        setMasterMute(true)
      })

      group.on('leave', function() {
        log.info('Unmuting master volume')
        setMasterMute(false)
      })

      break
    case 'never':
    default:
      log.info('Will not mute master volume')
      break
    }
  })
