import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import {delay, withTimeout} from '../../../util/timeout.js'
import type {
  Adb
, DeviceIdentity
, DevicePluginOptions
, Router
, ServicePlugin
, TouchPlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import serviceSyrup from './service.js'
import identitySyrup from './util/identity.js'
import touchSyrup from './touch/index.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import adbSyrup from '../support/adb.js'

export default syrup.serial()
  .dependency(serviceSyrup)
  .dependency(identitySyrup)
  .dependency(touchSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(adbSyrup)
  .define(function(
    options: DevicePluginOptions
  , service: ServicePlugin
  , identity: DeviceIdentity
  , touch: TouchPlugin
  , router: Router
  , push: ZmqSocket
  , adb: Adb
  ) {
    var log = logger.createLogger('device:plugins:account')

    function checkAccount(type: string, account: string) {
      return withTimeout(service.getAccounts({type: type}), 30000)
        .then(function(accounts) {
          if (accounts.indexOf(account) >= 0) {
            return true
          }
          throw new Error('The account is not added')
        })
    }

    router.on(wire.AccountCheckMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)

      log.info('Checking if account "%s" is added', message.account)
      checkAccount(message.type, message.account)
        .then(function() {
            push.send([
              channel
            , reply.okay()
            ])
        })
        .catch(function(err) {
          log.error('Account check failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    router.on(wire.AccountGetMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)

      log.info('Getting account(s)')

      withTimeout(service.getAccounts(message), 30000)
        .then(function(accounts) {
          push.send([
            channel
          , reply.okay('success', accounts)
          ])
        })
        .catch(function(err) {
          log.error('Account get failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    router.on(wire.AccountRemoveMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)

      log.info('Removing "%s" account(s)', message.type)

      withTimeout(service.removeAccount(message), 30000)
        .then(function() {
          push.send([
            channel
          , reply.okay()
          ])
        })
        .catch(function(err) {
          log.error('Account removal failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    router.on(wire.AccountAddMenuMessage, function(channel) {
      var reply = wireutil.reply(options.serial)

      log.info('Showing add account menu for Google Account')

      withTimeout(service.addAccountMenu(), 30000)
        .then(function() {
          push.send([
            channel
          , reply.okay()
          ])
        })
        .catch(function(err) {
          log.error('Add account menu failed', err.stack)
          push.send([
            channel
          , reply.fail(err.message)
          ])
        })
    })

    router.on(wire.AccountAddMessage, function(channel, message) {
      var reply = wireutil.reply(options.serial)
      var type = 'com.google'
      var account = message.user + '@gmail.com'

      log.info('Adding Google Account automatedly')

      var version = identity.version!.substring(0, 3)

      async function automation() {
        switch (version) {
          case '2.3': // tested: 2.3.3-2.3.6
            await service.pressKey('dpad_down')
            await delay(1000)
            await service.pressKey('dpad_down')
            await delay(1000)
            await service.pressKey('enter')
            await delay(2000)
            await service.pressKey('dpad_down')
            await delay(2000)
            await service.pressKey('enter')
            await delay(2000)
            service.type(message.user)
            await delay(1000)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('enter')
            await delay(1000)
            service.type(message.password)
            await delay(1000)
            await service.pressKey('enter')
            return
          case '4.0': // tested: 4.0.3 and 4.0.4
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('enter')
            await delay(2000)
            service.type(message.user)
            await delay(1000)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('enter')
            await delay(1000)
            service.type(message.password)
            await delay(1000)
            await service.pressKey('enter')
            return
          case '4.1': // tested: 4.1.1 and 4.1.2
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('enter')
            await delay(2000)
            service.type(message.user)
            await delay(1000)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('enter')
            await delay(1000)
            service.type(message.password)
            await delay(1000)
            await service.pressKey('enter')
            return
          case '4.2': // tested: 4.2.2
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('enter')
            await delay(2000)
            service.type(message.user)
            await delay(1000)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('enter')
            await delay(1000)
            service.type(message.password)
            await delay(1000)
            await service.pressKey('enter')
            await delay(1000)
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('enter')
            return
          // case '4.3': // tested: 4.3
          // case '4.4': // tested: 4.4.2
          default:
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('enter')
            await delay(2000)
            service.type(message.user)
            await delay(1000)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('switch_charset')
            await delay(100)
            await service.pressKey('enter')
            await delay(1000)
            service.type(message.password)
            await delay(1000)
            await service.pressKey('enter')
            await delay(1000)
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('tab')
            await delay(1000)
            await service.pressKey('enter')
            return
        }
      }

      async function addAccount() {
        try {
          await adb.clear(options.serial, 'com.google.android.gsf.login')
        }
        catch {
          // The package name is different in 2.3, so let's try the old name
          // if the new name fails.
          await adb.clear(options.serial, 'com.google.android.gsf')
        }
        await service.addAccountMenu()
        await delay(5000)
        // Just in case the add account menu has any button focused
        await touch.tap({x: 0, y: 0.9})
        await delay(500)
        await automation()
        await delay(3000)
        await service.pressKey('home')
        await checkAccount(type, account)
      }

      // First check if the account is already added so we don't continue
      return checkAccount(type, account)
        .then(function() {
          push.send([
            channel
          , reply.fail('Add account failed: account was already added')
          ])
        })
        .catch(function() {
          return addAccount()
            .then(function() {
              push.send([
                channel
              , reply.okay()
              ])
            })
            .catch(function(err) {
              log.error('Add account failed', err.stack)
              push.send([
                channel
              , reply.fail('Add account failed: ' + err.message)
              ])
            })
        })
    })
  })
