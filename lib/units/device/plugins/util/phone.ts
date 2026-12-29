import util from 'util'

import syrup from '@devicefarmer/stf-syrup'

import streamutil from '../../../../util/streamutil.js'
import logger from '../../../../util/logger.js'
import {delay, openWithTimeout, withTimeout} from '../../../../util/timeout.js'
import type {Properties} from '@devicefarmer/adbkit'
import type {
  Adb
, DevicePluginOptions
, PhoneProperties
, RefreshablePhoneProperties
, ServicePlugin
, StfServiceResource
} from '../../../../types/device-plugins.js'
import adbSyrup from '../../support/adb.js'
import serviceResourceSyrup from '../../resources/service.js'
import serviceSyrup from '../service.js'
import propertiesSyrup from '../../support/properties.js'

export var SUBSCRIBER_PROPERTIES = ['imei', 'imsi', 'phoneNumber', 'iccid']
var HANDSET_PROPERTIES = ['imei']
const PHONE_PROPERTIES = [...SUBSCRIBER_PROPERTIES, 'network']
var AGENT_RETRIES = 5
var AGENT_RETRY_DELAY = 1000
// How long after a boot a SIM card can still be loading its records
var SIM_LOADING_SECONDS = 5 * 60
// Android names some network types differently in its properties than STFService does. The other
// names are the same.
const NETWORK_TYPES: Record<string, string> = {
  'CDMA-IS95A': 'CDMA'
, 'CDMA-IS95B': 'CDMA'
, 'EvDo-rev.0': 'EVDO_0'
, 'EvDo-rev.A': 'EVDO_A'
, 'EvDo-rev.B': 'EVDO_B'
, eHRPD: 'EHRPD'
, LTE_CA: 'LTE'
, NR_SA: 'NR'
, 'TD-SCDMA': 'TD_SCDMA'
, Unexpected: 'UNKNOWN'
, Unknown: 'UNKNOWN'
}

// The property has a value for every SIM slot. The first slot with a network counts.
function readNetworkType(deviceProperties: Properties): string | undefined {
  const types = (deviceProperties['gsm.network.type'] || '').split(',')
    .map(slot => slot.trim())
    .filter(Boolean)
    .map(type => NETWORK_TYPES[type] || type)
  return types.find(type => type !== 'UNKNOWN') || types[0]
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(serviceResourceSyrup)
  .dependency(serviceSyrup)
  .dependency(propertiesSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , apk: StfServiceResource
  , service: ServicePlugin
  , deviceProperties: Properties
  ) {
    var log = logger.createLogger('device:plugins:phone')

    function fetch(
      names: string[]
    , readProperties: () => Properties | Promise<Properties>
    ): Promise<PhoneProperties> {
      log.info('Fetching phone info')
      return service.getProperties(names).then(async function(properties: PhoneProperties) {
        // Android 10 to 12 want a permission that the service doesn't have to read the network type,
        // and answer with an error or UNKNOWN. Everyone can read the property.
        if (!properties.network || properties.network === 'UNKNOWN') {
          const network = readNetworkType(await readProperties())
          if (network) {
            properties.network = network
          }
        }
        return properties
      })
    }

    function fetchFromAgent() {
      log.info('Fetching subscriber info from the agent')
      return openWithTimeout(adb.shell(options.serial, util.format(
        "export CLASSPATH='%s';" +
        ' if [ "$(id -u)" = 0 ] && command -v su >/dev/null 2>&1;' +
        ' then set -- su shell; else set --; fi;' +
        ' exec "$@" app_process /system/bin \'%s\' --telephony'
      , apk.path
      , apk.main
      )), 15000)
        .then(function(out) {
          return withTimeout(streamutil.readAll(out), 10000)
            .finally(function() {
              // Or a stuck agent would keep its connection open
              out.destroy()
            })
        })
        .then(function(buffer) {
          var text = buffer.toString()
          var properties: PhoneProperties = Object.create(null)
          text.split('\n').forEach(function(line) {
            var match = /^(imei|imsi|iccid|phoneNumber)=(.+)$/.exec(line.trim())
            if (match) {
              properties[match[1]!] = match[2]!
            }
          })
          return {
            properties: properties
          , unsupported: /unknown argument/i.test(text)
          }
        })
    }

    function hasConfirmedSim(simState: string) {
      if (!simState) {
        return false
      }
      return simState.split(',').some(function(slot) {
        var slotState = slot.trim()
        return slotState === 'READY' || slotState === 'LOADED'
      })
    }

    function hasUsableSim(simState: string) {
      if (!simState) {
        return true
      }
      return hasConfirmedSim(simState)
    }

    // Only a state confirming absence in every slot makes a missing ICCID a
    // removal worth reporting; NOT_READY, UNKNOWN and friends just mean the
    // card could not be read yet.
    function confirmsNoSim(simState: string) {
      if (!simState) {
        return false
      }
      return simState.split(',').every(function(slot) {
        return slot.trim() === 'ABSENT'
      })
    }

    function missingSubscriberInfo(properties: PhoneProperties, simState: string) {
      var wanted = hasUsableSim(simState) ? SUBSCRIBER_PROPERTIES : HANDSET_PROPERTIES
      return wanted.filter(function(name) {
        return !properties[name]
      })
    }

    // The startup snapshot of gsm.sim.state goes stale the moment a SIM card
    // is inserted or removed, so refreshes must read it again to know which
    // properties to expect.
    function readDeviceProperties(): Promise<Properties> {
      return withTimeout(adb.getProperties(options.serial), 10000)
    }

    function readSimState(): Promise<Properties> {
      return readDeviceProperties()
        .catch(function(err: Error) {
          log.warn('Unable to read the SIM state: %s', err.message)
          return {}
        })
    }

    // If it cannot be told, the device counts as just booted
    function isLongAfterBoot(): Promise<boolean> {
      return openWithTimeout(adb.shell(options.serial, 'cat /proc/uptime'), 10000)
        .then(function(out) {
          return withTimeout(streamutil.readAll(out), 10000)
            .finally(function() {
              out.destroy()
            })
        })
        .then(function(output) {
          return parseFloat(output.toString()) > SIM_LOADING_SECONDS
        })
        .catch(function(err: Error) {
          log.warn('Unable to read the uptime: %s', err.message)
          return false
        })
    }

    // Many SIM cards never tell their number, so waiting for one only pays off while the card can
    // still be loading. Any other missing field is worth the wait.
    function canStillLoad(missing: string[]): Promise<boolean> {
      if (missing.some(name => name !== 'phoneNumber')) {
        return Promise.resolve(true)
      }
      return isLongAfterBoot().then(function(longAfterBoot) {
        if (longAfterBoot) {
          log.info('The SIM card has no phone number, going on without it')
        }
        return !longAfterBoot
      })
    }

    function complete(properties: PhoneProperties, simState: string, retries?: number) {
      var maxRetries: number
      if (typeof retries === 'number') {
        maxRetries = retries
      }
      else if (typeof options.phoneRetries === 'number') {
        maxRetries = options.phoneRetries
      }
      else {
        maxRetries = AGENT_RETRIES
      }
      var retryDelay = typeof options.phoneRetryDelay === 'number' ?
        options.phoneRetryDelay :
        AGENT_RETRY_DELAY

      // gsm.sim.state transitions to READY before SIMRecords finishes reading
      // EF_MSISDN (phoneNumber) or SubscriptionDatabaseManager populates the
      // active subscription row on fresh boots. When a SIM is confirmed present
      // and the agent supports --telephony, retry briefly if subscriber fields
      // are still empty.
      function queryAgent(retriesLeft: number): Promise<PhoneProperties> {
        var missing = missingSubscriberInfo(properties, simState)
        if (!missing.length) {
          return Promise.resolve(properties)
        }

        log.info('Missing %s, asking the agent', missing.join(', '))
        return fetchFromAgent()
          .then(function(result) {
            SUBSCRIBER_PROPERTIES.forEach(function(name) {
              if (!properties[name] && result.properties[name]) {
                properties[name] = result.properties[name]
              }
            })
            const stillMissing = missingSubscriberInfo(properties, simState)
            if (
              retriesLeft > 0 &&
              hasConfirmedSim(simState) &&
              !result.unsupported &&
              stillMissing.length > 0
            ) {
              return canStillLoad(stillMissing).then(function(retry) {
                return retry ?
                  delay(retryDelay).then(function() {
                    return queryAgent(retriesLeft - 1)
                  }) :
                  properties
              })
            }
            return properties
          })
          .catch(function(err) {
            log.warn('Unable to fetch subscriber info from the agent: %s', err.message)
            return properties
          })
      }

      return queryAgent(maxRetries)
    }

    // Kept non-enumerable so that the value still copies and serializes as
    // plain phone properties wherever it is consumed.
    function attachRefresh(properties: PhoneProperties): RefreshablePhoneProperties {
      Object.defineProperties(properties, {
        refresh: {value: refresh}
      , readNetwork: {value: readNetwork}
      })
      return properties as RefreshablePhoneProperties
    }

    // Null means the identifiers could not be read conclusively and the poll
    // should be skipped: without an ICCID, only a SIM state confirming
    // absence in every slot is a removal; anything else is a read the next
    // tick can retry, not an event.
    function refresh(): Promise<PhoneProperties | null> {
      return readSimState().then(function(currentProperties) {
        const simState = currentProperties['gsm.sim.state'] || ''
        return fetch(PHONE_PROPERTIES, () => currentProperties)
          .then(function(properties: PhoneProperties) {
            if (properties.network === 'UNKNOWN' && !Object.keys(currentProperties).length) {
              // Not a lost network, only one that could not be read
              delete properties.network
            }
            // The interval does the retrying on refreshes, so a card whose
            // records are still loading is caught by the next tick instead
            // of spinning the agent retry loop every time.
            return complete(properties, simState, 0)
          })
          .then(function(completed: PhoneProperties) {
            if (!completed.iccid && !confirmsNoSim(simState)) {
              return null
            }
            return attachRefresh(completed)
          })
      })
    }

    // Only the network type, without asking for the SIM card
    async function readNetwork(): Promise<string | null> {
      const {network} = await fetch(['network'], readDeviceProperties)
      return network || null
    }

    return fetch(PHONE_PROPERTIES, () => deviceProperties).then(function(properties) {
      return complete(properties, deviceProperties['gsm.sim.state'] || '')
    }).then(function(properties) {
      return attachRefresh(properties)
    })
  })
