import streamutil from '../../../../util/streamutil.js'
import {withTimeout} from '../../../../util/timeout.js'
import type logger from '../../../../util/logger.js'
import type {Adb} from '../../../../types/device.js'
import type Resource from './resource.js'

// A failure here ends the device worker, and the provider starts over, so a slow link must be able
// to meet this. The files of one step (at most 1.6 MB, pushed at the same time) need 27 kB/s, no
// more than installing STFService (1.7 MB in 65 s) already asks for.
const PUSH_TIMEOUT = 60000

// Puts the file on the device, moving on to its next location while it isn't executable there
export async function installResource(
  adb: Adb
, serial: string
, log: logger.Instance
, res: Resource
): Promise<void> {
  log.info('Installing "%s" as "%s"', res.src, res.dest)

  const out = await withTimeout(adb.shell(serial, ['rm', '-f', res.dest]), 10000)
  await withTimeout(streamutil.readAll(out), 10000)

  const transfer = await withTimeout(adb.push(serial, res.src as string, res.dest, res.mode), 10000)
  try {
    await withTimeout(new Promise<void>(function(resolve, reject) {
      // Stays attached, as an error without a listener would end the process
      transfer.on('error', reject)
      transfer.on('end', () => resolve())
    }), PUSH_TIMEOUT, `Pushing "${res.src}" timed out after ${PUSH_TIMEOUT} ms`)
  }
  catch (err) {
    transfer.cancel()
    throw err
  }

  const stats = await withTimeout(adb.stat(serial, res.dest), 5000)
  // Can't use fs.constants.S_IXUSR due to differences on Windows.
  if ((stats.mode & 0x40) !== 0x40) {
    log.info('Pushed "%s" not executable, attempting fallback location', res.comm)
    res.shift()
    await installResource(adb, serial, log, res)
  }
}
