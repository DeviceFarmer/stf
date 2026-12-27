import {Readable} from 'node:stream'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import {withTimeout} from '../../../util/timeout.js'
import type {Adb, DevicePluginOptions, SessionGate} from '../../../types/device-plugins.js'
import adbSyrup from '../support/adb.js'
import {ADB_ROOT_COMMAND, parseAdbRoot} from './util/leftovers.js'
import {
  DEVICE_STATE_COMMAND
, InvalidSessionError
, READ_SESSION_COMMAND
, REMOVE_SESSION_COMMAND
, REPLACE_SESSION_COMMAND
, formatSession
, loadSession
, parseDeviceState
, parseSession
, saveSession
, sessionPath
, type SessionRecord
} from './util/session-record.js'

const COPY_TIMEOUT = 5000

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

    async function runOnCopy(command: string) {
      const output = await read(command)
      if (output.trim() !== 'ok') {
        throw new Error(output.trim() || 'No answer')
      }
    }

    // Pushed, as older devices only take commands of up to 4 kB
    async function writeCopy(content: string) {
      const transfer = await withTimeout(adb.push(
        options.serial,
        // Not as objects, or adbkit would send all of it as one packet, which may be too large
        Readable.from([Buffer.from(content)], {objectMode: false}), `${sessionPath}.tmp`, 0o600
      ), COPY_TIMEOUT)
      try {
        await withTimeout(new Promise<void>((resolve, reject) => {
          // Stays attached, as an error without a listener would end the process
          transfer.on('error', reject)
          transfer.on('end', () => resolve())
        }), COPY_TIMEOUT)
      }
      catch (err) {
        transfer.cancel()
        throw err
      }
      await runOnCopy(REPLACE_SESSION_COMMAND)
    }

    let announce!: () => void
      // What the copy on the device holds after the changes under way: null for none, and undefined
      // if that is unknown
      , copied: string | null | undefined
    let copying = Promise.resolve()

    // One after the other, or removing the copy of a session could remove the one of the next.
    function copyToDevice(record: SessionRecord | null) {
      const content = record ? formatSession(record) : null
      if (content !== copied) {
        copied = content
        copying = copying
          .then(() => content === null ? runOnCopy(REMOVE_SESSION_COMMAND) : writeCopy(content))
          .catch(err => {
            log.warn('Unable to update the session saved on the device: %s', err)
            copied = undefined
          })
      }
      return copying
    }

    async function loadCopy() {
      try {
        return parseSession(await read(READ_SESSION_COMMAND))
      }
      catch (err) {
        if (!(err instanceof InvalidSessionError)) {
          throw err
        }
        log.warn('%s, so what that session left stays', err.message)
        copyToDevice(null)
        return null
      }
    }

    const gate: SessionGate = {
      state: 'open'
    , record: null
    , found: false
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
        return copyToDevice(record)
      }
    }
    if (!options.cleanup) {
      // Or everything installed until the cleanup is turned on again would count as left by it
      await runOnCopy(REMOVE_SESSION_COMMAND).catch(err => {
        log.warn('Unable to remove the session saved on the device: %s', err)
      })
      return gate
    }

    const known = await loadSession()
    const {device, bootId} = parseDeviceState(await read(DEVICE_STATE_COMMAND))
    // The user of the device cannot change what the provider knows, so that comes first
    const found = known?.device === device ? null : await loadCopy()
    const record = found ?? known
    const adbRoot = parseAdbRoot(await read(ADB_ROOT_COMMAND))
    gate.device = device
    gate.bootId = bootId
    if (record && record.device !== device) {
      // Its packages say nothing about this device
      log.warn('Another device or build has this serial now, not cleaning up after "%s"'
      , record.owner)
      gate.save(null)
    }
    else if (found) {
      log.info('Found the session of "%s" on the device', found.owner)
      gate.found = true
      gate.save(found)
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
