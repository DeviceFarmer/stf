import util from 'util'

import split from 'split'
import deviceData from '@devicefarmer/stf-device-db'
import type {Properties} from '@devicefarmer/adbkit'
import type {Duplex, Readable} from 'stream'
import {findCatalogDevice} from './device-catalog.js'
import {delay, withTimeout} from './timeout.js'
import type adbutil from './adbutil.js'

type Adb = ReturnType<typeof adbutil>

type LocalSocket = Duplex & {sock: string}

interface ProcessList {
  showTotalPid: boolean
  pids: number[]
}

interface Identity {
  serial: string
  platform: string
  manufacturer: string
  operator: string | null
  model: string
  version: string | undefined
  abi: string | undefined
  sdk: string | undefined
  product: string | undefined
  cpuPlatform: string | undefined
  openGLESVersion: string
  marketName: string | null
}

interface DevUtil {
  ensureUnusedLocalSocket(adb: Adb, serial: string, sock: string): Promise<string>
  waitForLocalSocket(adb: Adb, serial: string, sock: string): Promise<LocalSocket>
  listPidsByComm(
    adb: Adb
  , serial: string
  , comm: string
  , bin: string
  , mode?: number
  ): Promise<number[]>
  waitForProcsToDie(
    adb: Adb
  , serial: string
  , comm: string
  , bin: string
  , signal?: AbortSignal
  ): Promise<void>
  killProcsByComm(adb: Adb, serial: string, comm: string, bin: string, mode?: number): Promise<void>
  makeIdentity(serial: string, properties: Properties): Identity
}

var devutil: DevUtil = Object.create(null)

function closedError(err: Error) {
  return err.message.indexOf('closed') !== -1
}

devutil.ensureUnusedLocalSocket = function(adb: Adb, serial: string, sock: string) {
  return adb.openLocal(serial, sock)
    .then(function(conn) {
      conn.end()
      throw new Error(util.format('Local socket "%s" should be unused', sock))
    })
    .catch(function(err) {
      if (closedError(err)) {
        return sock
      }
      throw err
    })
}

devutil.waitForLocalSocket = function(
  adb: Adb
, serial: string
, sock: string
): Promise<LocalSocket> {
  return adb.openLocal(serial, sock)
    .then(function(conn) {
      (conn as LocalSocket).sock = sock
      return conn as LocalSocket
    })
    .catch(function(err) {
      if (!closedError(err)) {
        throw err
      }
      return delay(100)
        .then(function() {
          return devutil.waitForLocalSocket(adb, serial, sock)
        })
    })
}

devutil.listPidsByComm = function(adb: Adb, serial: string, comm: string, bin: string) {
  var users: Record<string, boolean> = {
    shell: true
  }

  var findProcess = function(out: Readable) {
    return new Promise<ProcessList>(function(resolve) {
      var header = true
      var pids: number[] = []
      var showTotalPid = false

      out.pipe(split())
        .on('data', function(chunk: Buffer | string) {
          if (header) {
            header = false
          }
          else {
            var cols = chunk.toString().split(/\s+/)
            if (!showTotalPid && cols[0] === 'root') {
              showTotalPid = true
            }

            // last column of output would be command name containing absolute path like '/data/local/tmp/minicap'
            // or just binary name like 'minicap', it depends on device/ROM
            var lastCol = cols.pop()
            if ((lastCol === comm || lastCol === bin) && users[cols[0]!]) {
              pids.push(Number(cols[1]))
            }
          }
        })
        .on('end', function() {
          resolve({showTotalPid: showTotalPid, pids: pids})
        })
    })
  }

  return adb.shell(serial, 'ps 2>/dev/null')
     .then(findProcess)
     .then(function(res) {
       // return pids if process can be found in the output of 'ps' command
       // or 'ps' command has already displayed all the processes including processes launched by root user
       if (res.showTotalPid || res.pids.length > 0) {
         return res.pids
       }
       // otherwise try to run 'ps -elf'
       else {
         return adb.shell(serial, 'ps -lef 2>/dev/null')
           .then(findProcess)
           .then(function(res) {
              return res.pids
           })
       }
     })
}

devutil.waitForProcsToDie = async function(
  adb: Adb
, serial: string
, comm: string
, bin: string
, signal?: AbortSignal
) {
  while (!signal?.aborted && (await devutil.listPidsByComm(adb, serial, comm, bin)).length) {
    await delay(100)
  }
}

devutil.killProcsByComm = function(
  adb: Adb
, serial: string
, comm: string
, bin: string
, mode?: number
): Promise<void> {
  return devutil.listPidsByComm(adb, serial, comm, bin, mode)
    .then(function(pids) {
      if (!pids.length) {
        return Promise.resolve()
      }
      // Otherwise the wait would go on beside the next attempt
      const givenUp = new AbortController()
      return withTimeout(adb.shell(serial, ['kill', mode || -15].concat(pids))
        .then(function(out) {
          return new Promise<void>(function(resolve) {
            out.on('end', resolve)
          })
        })
        .then(function() {
          return devutil.waitForProcsToDie(adb, serial, comm, bin, givenUp.signal)
        }), 2000)
        .catch(function() {
          givenUp.abort()
          return devutil.killProcsByComm(adb, serial, comm, bin, -9)
        })
    })
}

devutil.makeIdentity = function(serial: string, properties: Properties) {
  var model = properties['ro.product.model'] || ''
  var brand = properties['ro.product.brand']
  var manufacturer = properties['ro.product.manufacturer'] || ''
  var operator = properties['gsm.sim.operator.alpha'] ||
        properties['gsm.operator.alpha']
  var version = properties['ro.build.version.release']
  var sdk = properties['ro.build.version.sdk']
  var abi = properties['ro.product.cpu.abi']
  var product = properties['ro.product.name']
  var cpuPlatform = properties['ro.board.platform']
  var openGLESVersion: string | number = properties['ro.opengles.version']!
  var deviceName = properties['ro.product.device']
  var liveMarketName = properties['ro.product.marketname']
  var customMarketName = properties['debug.stf.product.device']
  var marketName: string | null = null

  openGLESVersion = parseInt(openGLESVersion, 10)
  if (isNaN(openGLESVersion)) {
    openGLESVersion = '0.0'
  }
  else {
    var openGLESVersionMajor = (openGLESVersion & 0xffff0000) >> 16
    var openGLESVersionMinor = (openGLESVersion & 0xffff)
    openGLESVersion = openGLESVersionMajor + '.' + openGLESVersionMinor
  }

  // Remove brand prefix for consistency. Note that some devices (e.g. TPS650)
  // do not expose the brand property.
  if (brand && model.substr(0, brand.length) === brand) {
    model = model.substr(brand.length)
  }

  // Remove manufacturer prefix for consistency
  if (model.substr(0, manufacturer.length) === manufacturer) {
    model = model.substr(manufacturer.length)
  }

  if (customMarketName && customMarketName.trim()) {
    marketName = customMarketName.trim()
  }
  else if (liveMarketName &&
           liveMarketName.trim() &&
           liveMarketName.trim().toLowerCase() !== 'unknown') {
    marketName = liveMarketName.trim()
  }
  else {
    var dbMatch = deviceData.find({
      model: model
    , name: product || deviceName
    , brand: brand
    , manufacturer: manufacturer
    })
    if (dbMatch && (dbMatch.marketName || (dbMatch.name && dbMatch.name.id))) {
      marketName = dbMatch.marketName || dbMatch.name.id
    }
    else {
      var catalog = findCatalogDevice({
        platform: 'Android'
      , manufacturer: manufacturer || brand || null
      , model: model
      , product: product || deviceName || null
      })
      if (catalog && catalog.name) {
        marketName = catalog.name
      }
    }
  }

  // Clean up remaining model name
  // model = model.replace(/[_ ]/g, '')
  return {
    serial: serial
  , platform: 'Android'
  , manufacturer: manufacturer.toUpperCase()
  , operator: operator || null
  , model: model
  , version: version
  , abi: abi
  , sdk: sdk
  , product: product
  , cpuPlatform: cpuPlatform
  , openGLESVersion: openGLESVersion
  , marketName: marketName
  }
}

export default devutil
