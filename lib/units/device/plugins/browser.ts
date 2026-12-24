import syrup from '@devicefarmer/stf-syrup'

import browsers from '../../../util/browsers.js'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import type {DeviceBrowserAppMessageFields} from '../../../types/wire.js'
import type {BrowserApp, BrowserPackageEventFields} from '../../../types/stfservice-wire.js'
import type {
  Adb
, DevicePluginOptions
, GroupPlugin
, Router
, ServicePlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import adbSyrup from '../support/adb.js'
import serviceSyrup from './service.js'
import groupSyrup from './group.js'
import {followSession} from './util/session.js'

export default syrup.serial()
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(adbSyrup)
  .dependency(serviceSyrup)
  .dependency(groupSyrup)
  .define(function(
    options: DevicePluginOptions
  , router: Router
  , push: ZmqSocket
  , adb: Adb
  , service: ServicePlugin
  , group: GroupPlugin
  ) {
    var log = logger.createLogger('device:plugins:browser')
    const session = followSession(group)

    function pkg(component: string) {
      return component.split('/', 1)[0]!
    }

    function appReducer(acc: DeviceBrowserAppMessageFields[], app: BrowserApp) {
      var packageName = pkg(app.component)
      var browser = browsers[packageName]

      if (!browser) {
        log.warn('Unmapped browser "%s"', packageName)
      }

      acc.push({
        id: app.component
      , type: browser?.icon || 'default'
      , name: browser?.name || app.name || packageName
      , selected: app.selected
      , system: app.system
      })

      return acc
    }

    function compareIgnoreCase(a: string | null, b: string | null) {
      var la = (a || '').toLowerCase()
      var lb = (b || '').toLowerCase()

      if (la === lb) {
        return 0
      }
      else if (la < lb) {
        return -1
      }
      else {
        return 1
      }
    }

    function updateBrowsers(data: BrowserPackageEventFields) {
      log.info('Updating browser list')
      push.send([
        wireutil.global
      , wireutil.envelope(new wire.DeviceBrowserMessage(
          options.serial
        , data.selected
        , data.apps.reduce(appReducer, []).sort(function(appA, appB) {
            return compareIgnoreCase(appA.name, appB.name)
          })
        ))
      ])
    }

    function loadBrowsers() {
      log.info('Loading browser list')
      return service.getBrowsers()
        .then(updateBrowsers)
    }

    function ensureHttpProtocol(url: string) {
      // Check for '://' because a protocol-less URL might include
      // a username:password combination.
      return (url.indexOf('://') === -1 ? 'http://' : '') + url
    }

    async function open(url: string, browser: string | null) {
      session().throwIfAborted()
      await adb.startActivity(options.serial, {
        action: 'android.intent.action.VIEW'
      , component: browser as string
      , data: url
      })
    }

    async function clear(browser: string) {
      session().throwIfAborted()
      await adb.clear(options.serial, pkg(browser))
    }

    service.on('browserPackageChange', updateBrowsers)

    router.on(wire.BrowserOpenMessage, function(channel, message) {
      const url = ensureHttpProtocol(message.url)
      const browser = message.browser || 'the default browser'

      // The address can include a password or a token, so it is not logged
      log.info('Opening a page in "%s"', browser)

      var reply = wireutil.reply(options.serial)
      open(url, message.browser)
        .then(function() {
          push.send([
            channel
          , reply.okay()
          ])
        })
        .catch(function(err) {
          // Android prints the address in its own way, as the first part of the intent
          log.error('Failed to open a page in "%s"', browser
          , err.stack.replaceAll(url, '<url>').replace(/ dat=.*/, ' ...'))
          push.send([
            channel
          , reply.fail()
          ])
        })
    })

    router.on(wire.BrowserClearMessage, function(channel, message) {
      log.info('Clearing "%s"', message.browser)
      var reply = wireutil.reply(options.serial)
      clear(message.browser!)
        .then(function() {
          push.send([
            channel
          , reply.okay()
          ])
        })
        .catch(function(err) {
          log.error('Failed to clear "%s"', message.browser, err.stack)
          push.send([
            channel
          , reply.fail()
          ])
        })
    })

    return loadBrowsers()
  })
