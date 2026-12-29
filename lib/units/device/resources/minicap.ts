import util from 'util'
import path from 'path'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import pathutil from '../../../util/pathutil.js'
import devutil from '../../../util/devutil.js'
import {withTimeout} from '../../../util/timeout.js'
import {installResource} from './util/install.js'
import Resource from './util/resource.js'
import type {
  Abi, Adb, DeviceOptions, Minicap, Properties, ScreenGrabber, Sdk
} from '../../../types/device.js'
import adbSyrup from '../support/adb.js'
import propertiesSyrup from '../support/properties.js'
import abiSyrup from '../support/abi.js'
import sdkSyrup from '../support/sdk.js'

// Resolves --screen-grabber for a device. exactLib is whether
// @devicefarmer/minicap-prebuilt ships a native minicap.so for the device's
// exact (preview) SDK level, anyLib whether one matches at all, including the
// base SDK level of a preview build.
export function resolveGrabber(
  requested: string
, exactLib: boolean
, anyLib: boolean
): ScreenGrabber {
  switch (requested) {
  case 'minicap-apk':
    return 'minicap-apk'
  case 'minicap-bin':
    return anyLib ? 'minicap-bin' : 'minicap-apk'
  default:
    return exactLib ? 'minicap-bin' : 'minicap-apk'
  }
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(propertiesSyrup)
  .dependency(abiSyrup)
  .dependency(sdkSyrup)
  .define(async function(
    options: DeviceOptions
  , adb: Adb
  , properties: Properties
  , abi: Abi
  , sdk: Sdk
  ): Promise<Minicap> {
    var log = logger.createLogger('device:resources:minicap')

    var resources = {
      bin: new Resource({
        src: pathutil.requiredMatch(abi.all.map(function(supportedAbi: string) {
          return pathutil.module(util.format(
            '@devicefarmer/minicap-prebuilt/prebuilt/%s/bin/minicap%s'
          , supportedAbi
          , abi.pie ? '' : '-nopie'
          ))
        }))
      , dest: [
          '/data/local/tmp/minicap'
        , '/data/data/com.android.shell/minicap'
        ]
      , comm: 'minicap'
      , mode: 0o755
      })
    , lib: new Resource({
        // @todo The lib ABI should match the bin ABI. Currently we don't
        // have an x86_64 version of the binary while the lib supports it.
        src: pathutil.match(abi.all.reduce(function(all: string[], supportedAbi: string) {
          return all.concat([
            pathutil.module(util.format(
              '@devicefarmer/minicap-prebuilt/prebuilt/%s/lib/android-%s/minicap.so'
            , supportedAbi
            , sdk.previewLevel
            ))
          , pathutil.module(util.format(
              '@devicefarmer/minicap-prebuilt/prebuilt/%s/lib/android-%s/minicap.so'
            , supportedAbi
            , sdk.level
            ))
          ])
        }, []))
      , dest: [
          '/data/local/tmp/minicap.so'
        , '/data/data/com.android.shell/minicap.so'
        ]
      , comm: 'minicap.so' // Not actually used for anything but log output
      , mode: 0o755
      })
    , apk: new Resource({
        src: pathutil.match([pathutil.module(
          '@devicefarmer/minicap-prebuilt/prebuilt/noarch/minicap.apk')])
      , dest: ['/data/local/tmp/minicap.apk']
      , comm: 'minicap.apk'
      , mode: 0o755
      })
    }

    // minicap-prebuilt ships a native minicap.so only up to android-30, so
    // auto picks the apk wherever there is none for the exact SDK level.
    var exactLib = pathutil.match(abi.all.map(function(supportedAbi: string) {
      return pathutil.module(util.format(
        '@devicefarmer/minicap-prebuilt/prebuilt/%s/lib/android-%s/minicap.so'
      , supportedAbi
      , sdk.previewLevel
      ))
    }))
    var grabber = resolveGrabber(
      options.screenGrabber
    , !!exactLib
    , !!resources.lib.src
    )
    if (options.screenGrabber === 'minicap-bin' && grabber !== 'minicap-bin') {
      log.warn(
        'No native minicap library for SDK %s, using minicap-apk instead'
      , sdk.previewLevel
      )
    }

    await withTimeout(devutil.killProcsByComm(
      adb
    , options.serial
    , resources.bin.comm
    , resources.bin.dest
    ), 15000)

    var needed = grabber === 'minicap-bin' ? [resources.bin, resources.lib] : []
    if (resources.apk.src) {
      needed.push(resources.apk)
    }
    await Promise.all(needed.map(res => installResource(adb, options.serial, log, res)))

    log.info('Using the %s screen grabber', grabber)
    return {
      bin: resources.bin.dest
    , lib: resources.lib.dest
    , apk: resources.apk.dest
    , grabber: grabber
    , run: function(mode: string, cmd: string) {
        var runCmd
        if(mode === 'minicap-bin' && grabber === 'minicap-bin') {
          runCmd = util.format(
            'LD_LIBRARY_PATH=%s exec %s %s'
          , path.dirname(resources.lib.dest)
          , resources.bin.dest
          , cmd
          )
        }
        else if(mode === 'minicap-apk' && resources.apk.src) {
          runCmd = util.format(
            'CLASSPATH=%s app_process /system/bin io.devicefarmer.minicap.Main %s'
          , resources.apk.dest
          , cmd
          )
        }
        else {
          log.error('Missing resources/unknown minicap grabber: %s', mode)
        }
        log.info(runCmd)
        return adb.shell(options.serial, runCmd as string)
      }
    }
  })
