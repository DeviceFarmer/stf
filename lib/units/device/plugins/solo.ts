/**
* Copyright © 2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import crypto from 'crypto'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import lifecycle from '../../../util/lifecycle.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import type {
  DeviceData
, DeviceIdentity
, DevicePluginOptions
, PhoneProperties
, RefreshablePhoneProperties
, Router
, ServicePlugin
, SoloPlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import subSyrup from '../support/sub.js'
import pushSyrup from '../support/push.js'
import routerSyrup from '../support/router.js'
import identitySyrup from './util/identity.js'
import phoneSyrup, {SUBSCRIBER_PROPERTIES} from './util/phone.js'
import dataSyrup from './util/data.js'
import serviceSyrup from './service.js'

// Android sends several events when the network changes, and the new type can come after them
const NETWORK_SETTLE_DELAY = 2000
// The type often still changes after a boot, and there is no event if that is all that changes
const NETWORK_CHECKS_AFTER_START = [30 * 1000, 2 * 60 * 1000, 5 * 60 * 1000]

export default syrup.serial()
  .dependency(subSyrup)
  .dependency(pushSyrup)
  .dependency(routerSyrup)
  .dependency(identitySyrup)
  .dependency(phoneSyrup)
  .dependency(dataSyrup)
  .dependency(serviceSyrup)
  .define(function(
    options: DevicePluginOptions
  , sub: ZmqSocket
  , push: ZmqSocket
  , router: Router
  , identity: DeviceIdentity
  , phone: RefreshablePhoneProperties
  , data: DeviceData | null | undefined
  , service: ServicePlugin
  ): SoloPlugin {
    var log = logger.createLogger('device:plugins:solo')

    // The channel should keep the same value between restarts, so that
    // having the client side up to date all the time is not horribly painful.
    function makeChannelId() {
      var hash = crypto.createHash('sha1')
      hash.update(options.serial)
      return hash.digest('base64')
    }

    var channel = makeChannelId()

    function pushIdentity() {
      var cpu = data && data.cpu &&
        (data.cpu.name !== null || data.cpu.cores !== null || data.cpu.freq !== null) ?
        new wire.DeviceCpuMessage(data.cpu) :
        null
      var memory = data && data.memory &&
        (data.memory.ram !== null || data.memory.rom !== null) ?
        new wire.DeviceMemoryMessage(data.memory) :
        null
      var releasedAt = (data && data.date) || null

      push.send([
        wireutil.global
      , wireutil.envelope(new wire.DeviceIdentityMessage(
          options.serial
        , identity.platform
        , identity.manufacturer
        , identity.operator
        , identity.model
        , identity.version
        , identity.abi
        , identity.sdk
        , new wire.DeviceDisplayMessage(identity.display)
        , new wire.DevicePhoneMessage(Object.assign({}, identity.phone))
        , identity.product
        , identity.cpuPlatform
        , identity.openGLESVersion
        , identity.marketName
        , cpu
        , memory
        , releasedAt
        ))
      ])
    }

    log.info('Subscribing to permanent channel "%s"', channel)
    sub.subscribe(channel)

    router.on(wire.ProbeMessage, pushIdentity)

    // One read at a time: adb answers slowly at times, and an overlapping read
    // finishing late could publish an older state over a newer one. A read
    // without a result was inconclusive and changes nothing.
    let lastRead: Promise<void> = Promise.resolve()

    function update(read: () => Promise<PhoneProperties | null>): Promise<void> {
      lastRead = lastRead
        .then(read)
        .then(function(fresh) {
          if (!fresh) {
            return
          }
          if (!fresh.network && identity.phone.network) {
            fresh.network = identity.phone.network
          }
          const changed = [...SUBSCRIBER_PROPERTIES, 'network'].some(function(name) {
            return (identity.phone[name] || null) !== (fresh[name] || null)
          })
          if (changed) {
            log.info('Phone info changed, repushing identity')
            identity.phone = fresh
            pushIdentity()
          }
        })
        .catch(function(err) {
          log.warn('Unable to refresh phone info: %s', err.message)
        })
      return lastRead
    }

    async function readNetwork(): Promise<PhoneProperties | null> {
      const network = await phone.readNetwork()
      return network ? {...identity.phone, network} : null
    }

    let networkQueued = false

    function updateNetwork() {
      if (!networkQueued) {
        networkQueued = true
        update(function() {
          networkQueued = false
          return readNetwork()
        })
      }
    }

    let networkTimer: NodeJS.Timeout | undefined

    function onNetworkEvent() {
      clearTimeout(networkTimer)
      networkTimer = setTimeout(updateNetwork, NETWORK_SETTLE_DELAY)
    }

    service.on('airplaneModeChange', onNetworkEvent)
    service.on('connectivityChange', onNetworkEvent)
    service.on('phoneStateChange', onNetworkEvent)

    const startTimers = NETWORK_CHECKS_AFTER_START.map(function(time) {
      return setTimeout(updateNetwork, time)
    })

    lifecycle.observe(function() {
      clearTimeout(networkTimer)
      startTimers.forEach(clearTimeout)
    })

    // SIM cards are otherwise only read when the device connects, so a card
    // swapped while it stays connected would go unnoticed until it reconnects.
    var refreshInterval = typeof options.simRefreshInterval === 'number' ?
      options.simRefreshInterval : 0

    if (refreshInterval > 0) {
      var refreshing = false
      var timer = setInterval(function() {
        if (refreshing) {
          return
        }
        refreshing = true
        // The network type can be read even if the SIM card cannot
        update(() => phone.refresh().then(fresh => fresh || readNetwork()))
          .finally(function() {
            refreshing = false
          })
      }, refreshInterval)

      lifecycle.observe(function() {
        clearInterval(timer)
      })
    }

    return {
      channel: channel
    , publishIdentity: pushIdentity
    , poke: function() {
        push.send([
          wireutil.global
        , wireutil.envelope(new wire.DeviceReadyMessage(
            options.serial
          , channel
          ))
        ])
      }
    }
  })
