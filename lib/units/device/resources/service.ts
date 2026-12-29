/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import util from 'util'

import syrup from '@devicefarmer/stf-syrup'
import semver from 'semver'

import protobuf from '../../../wire/protobuf.js'
import pathutil from '../../../util/pathutil.js'
import streamutil from '../../../util/streamutil.js'
import logger from '../../../util/logger.js'
import {openWithTimeout, withTimeout} from '../../../util/timeout.js'
import type {
  Adb
, DeviceOptions
, Sdk
, StfService
, StfServiceProtoRoot
} from '../../../types/device.js'
import adbSyrup from '../support/adb.js'
import sdkSyrup from '../support/sdk.js'

var require = createRequire(import.meta.url)
var stfServicePkg = require('@devicefarmer/stfservice-prebuilt/package.json')

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(sdkSyrup)
  .define(async function(options: DeviceOptions, adb: Adb, sdk: Sdk): Promise<StfService> {
    var log = logger.createLogger('device:resources:service')
    var builder = protobuf.load(pathutil.module(
      '@devicefarmer/stfservice-prebuilt/prebuilt/noarch/wire.proto'))

    var resource = {
      requiredVersion: stfServicePkg.version
    , pkg: 'jp.co.cyberagent.stf'
    , main: 'jp.co.cyberagent.stf.Agent'
    , apk: pathutil.module(
        '@devicefarmer/stfservice-prebuilt/prebuilt/noarch/STFService.apk')
    , wire: (protobuf.build(builder) as unknown as StfServiceProtoRoot).jp.co.cyberagent.stf.proto
    , builder: builder
    , startIntent: {
        action: 'jp.co.cyberagent.stf.ACTION_START'
      , component: 'jp.co.cyberagent.stf/.Service'
      }
    } as StfService

    async function getPath(): Promise<string> {
      const out = await openWithTimeout(
        adb.shell(options.serial, ['pm', 'path', resource.pkg]), 10000)
      const line = await withTimeout(streamutil.findLine(out, (/^package:/)), 15000)
      return line.substr(8)
    }

    // Fails unless the required version is installed
    async function checkInstalled(): Promise<string> {
      const installedPath = await getPath()
      log.info('Running version check')
      const out = await openWithTimeout(adb.shell(options.serial, util.format(
        "export CLASSPATH='%s';" +
        " exec app_process /system/bin '%s' --version 2>/dev/null"
      , installedPath
      , resource.main
      )), 10000)
      const version = (await withTimeout(streamutil.readAll(out), 10000)).toString()
      if (!semver.satisfies(version, resource.requiredVersion)) {
        throw new Error(util.format('Incompatible version %s', version))
      }
      return installedPath
    }

    async function install(): Promise<string> {
      log.info('Checking whether we need to install STFService')
      try {
        return await checkInstalled()
      }
      catch {
        log.info('Installing STFService')
        // Uninstall first to make sure we don't have any certificate
        // issues.
        await withTimeout(adb.uninstall(options.serial, resource.pkg), 15000)
        await withTimeout(adb.install(options.serial, resource.apk), 65000)
        return getPath()
      }
    }

    async function grantPermission(permission: string, minSdk?: number) {
      if (minSdk && sdk.level < minSdk) {
        log.warn('SDK version (%d) is lower than %d, permission %s not supported',
          sdk.level, minSdk, permission)
        return
      }
      log.info('Granting permission to STFService: ' + permission)
      try {
        await withTimeout(adb.shell(options.serial, [
          'pm', 'grant', resource.pkg, permission]).then(adb.util.readAll), 15000)
        log.info('Permission granted %s', permission)
      }
      catch (err) {
        log.error('Failed to grant permission %s: %s', permission, err)
        throw err
      }
    }

    const path = await install()
    // https://developer.android.com/reference/android/Manifest.permission#BLUETOOTH_CONNECT
    // permission added in SDK 31 and above
    await grantPermission('android.permission.BLUETOOTH_CONNECT', 31)
    await grantPermission('android.permission.SYSTEM_ALERT_WINDOW')

    log.info('STFService up to date')
    resource.path = path
    return resource
  })
