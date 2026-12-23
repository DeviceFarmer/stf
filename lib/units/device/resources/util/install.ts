import streamutil from '../../../../util/streamutil.js'
import {withTimeout} from '../../../../util/timeout.js'
import type logger from '../../../../util/logger.js'
import type {Adb} from '../../../../types/device.js'
import type Resource from './resource.js'

// Puts the file on the device, moving on to its next location while it isn't executable there
export async function installResource(
  adb: Adb
, serial: string
, log: logger.Instance
, res: Resource
): Promise<void> {
  log.info('Installing "%s" as "%s"', res.src, res.dest)

  const out = await withTimeout(adb.shell(serial, ['rm', '-f', res.dest]), 10000)
  await streamutil.readAll(out)

  const transfer = await withTimeout(adb.push(serial, res.src as string, res.dest, res.mode), 10000)
  await new Promise<void>(function(resolve, reject) {
    // Stays attached, as an error without a listener would end the process
    transfer.on('error', reject)
    transfer.on('end', () => resolve())
  })

  const stats = await withTimeout(adb.stat(serial, res.dest), 5000)
  // Can't use fs.constants.S_IXUSR due to differences on Windows.
  if ((stats.mode & 0x40) !== 0x40) {
    log.info('Pushed "%s" not executable, attempting fallback location', res.comm)
    res.shift()
    await installResource(adb, serial, log, res)
  }
}
