import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import {delay, withTimeout} from '../../../util/timeout.js'
import type {
  Adb
, DeviceIdentity
, DevicePluginOptions
, GroupPlugin
, Router
, ServicePlugin
, TouchPlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import groupSyrup from './group.js'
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
  .dependency(groupSyrup)
  .define(function(
    options: DevicePluginOptions
  , service: ServicePlugin
  , identity: DeviceIdentity
  , touch: TouchPlugin
  , router: Router
  , push: ZmqSocket
  , adb: Adb
  , group: GroupPlugin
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
      var accountType = 'com.google'
      var account = message.user + '@gmail.com'

      log.info('Adding Google Account automatedly')

      var version = identity.version!.substring(0, 3)

      // The steps belong to the owner who asked for them. Once a release begins or somebody else
      // has the device, none of them may run any more.
      var ended = false

      function endSession() {
        ended = true
      }

      function inSession() {
        if (ended) {
          throw new Error('The device was released')
        }
      }

      async function press(key: string) {
        inSession()
        await service.pressKey(key)
      }

      function type(text: string) {
        inSession()
        service.type(text)
      }

      async function automation() {
        switch (version) {
          case '2.3': // tested: 2.3.3-2.3.6
            await press('dpad_down')
            await delay(1000)
            await press('dpad_down')
            await delay(1000)
            await press('enter')
            await delay(2000)
            await press('dpad_down')
            await delay(2000)
            await press('enter')
            await delay(2000)
            type(message.user)
            await delay(1000)
            await press('switch_charset')
            await delay(100)
            await press('switch_charset')
            await delay(100)
            await press('enter')
            await delay(1000)
            type(message.password)
            await delay(1000)
            await press('enter')
            return
          case '4.0': // tested: 4.0.3 and 4.0.4
            await press('tab')
            await delay(1000)
            await press('enter')
            await delay(2000)
            type(message.user)
            await delay(1000)
            await press('switch_charset')
            await delay(100)
            await press('switch_charset')
            await delay(100)
            await press('enter')
            await delay(1000)
            type(message.password)
            await delay(1000)
            await press('enter')
            return
          case '4.1': // tested: 4.1.1 and 4.1.2
            await press('tab')
            await delay(1000)
            await press('enter')
            await delay(2000)
            type(message.user)
            await delay(1000)
            await press('switch_charset')
            await delay(100)
            await press('switch_charset')
            await delay(100)
            await press('enter')
            await delay(1000)
            type(message.password)
            await delay(1000)
            await press('enter')
            return
          case '4.2': // tested: 4.2.2
            await press('tab')
            await delay(1000)
            await press('enter')
            await delay(2000)
            type(message.user)
            await delay(1000)
            await press('switch_charset')
            await delay(100)
            await press('switch_charset')
            await delay(100)
            await press('enter')
            await delay(1000)
            type(message.password)
            await delay(1000)
            await press('enter')
            await delay(1000)
            await press('tab')
            await delay(1000)
            await press('tab')
            await delay(1000)
            await press('tab')
            await delay(1000)
            await press('enter')
            return
          // case '4.3': // tested: 4.3
          // case '4.4': // tested: 4.4.2
          default:
            await press('tab')
            await delay(1000)
            await press('enter')
            await delay(2000)
            type(message.user)
            await delay(1000)
            await press('switch_charset')
            await delay(100)
            await press('switch_charset')
            await delay(100)
            await press('enter')
            await delay(1000)
            type(message.password)
            await delay(1000)
            await press('enter')
            await delay(1000)
            await press('tab')
            await delay(1000)
            await press('tab')
            await delay(1000)
            await press('enter')
            return
        }
      }

      async function addAccount() {
        inSession()
        try {
          await adb.clear(options.serial, 'com.google.android.gsf.login')
        }
        catch {
          // The package name is different in 2.3, so let's try the old name
          // if the new name fails.
          inSession()
          await adb.clear(options.serial, 'com.google.android.gsf')
        }
        inSession()
        await service.addAccountMenu()
        await delay(5000)
        inSession()
        // Just in case the add account menu has any button focused
        await touch.tap({x: 0, y: 0.9})
        await delay(500)
        await automation()
        await delay(3000)
        await press('home')
        await checkAccount(accountType, account)
      }

      async function addMissingAccount() {
        // A request may arrive when the device has just been released
        await group.get()
        const known = await checkAccount(accountType, account).catch(() => false)
        if (known) {
          throw new Error('account was already added')
        }
        await addAccount()
      }

      group.on('leaving', endSession)
      group.on('join', endSession)

      return addMissingAccount()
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
        .finally(function() {
          group.removeListener('leaving', endSession)
          group.removeListener('join', endSession)
        })
    })
  })
