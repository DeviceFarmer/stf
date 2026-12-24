import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {withTimeout} from '../../../util/timeout.js'
import type {Adb, DevicePluginOptions, SessionGate} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import {ADB_ROOT_COMMAND, parseAdbRoot} from './util/leftovers.js'
import {
  DEVICE_STATE_COMMAND, loadSession, parseDeviceState, saveSession
} from './util/session-record.js'

// Keeps a device from being reserved while something of an earlier session is left on it, because
// that session was cut off before its cleanup or because adbd still runs as root. The group plugin
// asks it about each join and depends on it, so no join is let through before it is ready. The
// cleanup plugin does the work, and opens it.
export default syrup.serial()
  .dependency(adbSyrup)
  .define(async function(options: DevicePluginOptions, adb: Adb): Promise<SessionGate> {
    const log = logger.createLogger('device:plugins:session-gate')

    const read = async(command: string) => (await withTimeout(
      adb.shell(options.serial, command).then(adb.util.readAll), 10000
    )).toString()

    let announce!: () => void
    const gate: SessionGate = {
      state: 'open'
    , record: null
    , device: ''
    , bootId: ''
    , rootByDefault: false
    , announced: new Promise(resolve => {
        announce = resolve
      })
    , announce: () => announce()
    , admit: (owner, restored) => {
        if (gate.state === 'open') {
          return true
        }
        // A session the processor gives back goes on as it was. One that was cleaned up has ended
        // for good, so nobody gives it back.
        if (gate.state !== 'waiting' || !restored || gate.record?.cleaned ||
            Date.now() > (gate.record?.restorableUntil ?? Infinity) ||
            gate.record && gate.record.owner !== owner) {
          return false
        }
        gate.state = 'restoring'
        return true
      }
    , settle: joined => {
        if (gate.state === 'restoring') {
          gate.state = joined ? 'open' : 'waiting'
        }
      }
    , save: record => {
        gate.record = record
        saveSession(record)
      }
    }
    if (!options.cleanup) {
      return gate
    }

    const record = await loadSession()
    const {device, bootId} = parseDeviceState(await read(DEVICE_STATE_COMMAND))
    const adbRoot = parseAdbRoot(await read(ADB_ROOT_COMMAND))
    gate.device = device
    gate.bootId = bootId
    if (record && record.device !== device) {
      // Its packages say nothing about this device
      log.warn('Another device or build has this serial now, not cleaning up after "%s"'
      , record.owner)
      gate.save(null)
    }
    else {
      gate.record = record
    }
    gate.rootByDefault = gate.record ? gate.record.rootByDefault :
      adbRoot.root && !adbRoot.requested
    if (gate.record || adbRoot.requested) {
      log.important('Not available before the last session is cleaned up')
      gate.state = 'waiting'
    }
    return gate
  })
