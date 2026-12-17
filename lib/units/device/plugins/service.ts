import util from 'util'
import events from 'events'

import syrup from '@devicefarmer/stf-syrup'
import Promise from 'bluebird'

import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import devutil from '../../../util/devutil.js'
import keyutil from '../../../util/keyutil.js'
import streamutil from '../../../util/streamutil.js'
import logger from '../../../util/logger.js'
import ms from '../../../wire/messagestream.js'
import lifecycle from '../../../util/lifecycle.js'
import {computeDisplaySize} from '../../../util/displayutil.js'
import type {Transform} from 'stream'
import type {
  Adb
, DevicePluginOptions
, LocalSocket
, NonNullableFields
, Router
, SdkInfo
, ServicePlugin
, StfServiceResource
, ZmqSocket
} from '../../../types/device-plugins.js'
import type {
  GetDisplayResponse
, KeyEventRequestFields
} from '../../../types/stfservice-wire.js'
import adbSyrup from '../support/adb.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import sdkSyrup from '../support/sdk.js'
import serviceSyrup from '../resources/service.js'
import {
  clearRotationBaselineCommand, parseRotationSettingsOutput, persistRotationBaselineCommand
, rotationSettingsCommand
} from './util/rotation-state.js'

interface PendingCommand {
  resolve: (value: Buffer) => void
  reject: (reason: Error) => void
  promise: Promise<Buffer>
  // The connection the request went out on
  writer: Transform
}

interface ServiceRequest {
  encodeNB(): Buffer
}

class MessageResolver {
  declare resolvers: Record<number, PendingCommand>
  declare await: (id: number, pending: PendingCommand) => Promise<Buffer>
  declare resolve: (id: number, value: Buffer) => Promise<Buffer>
  declare rejectAll: (writer: Transform, reason: Error) => void

  constructor() {
    this.resolvers = Object.create(null)

    this.await = function(this: MessageResolver, id, pending) {
      this.resolvers[id] = pending
      return pending.promise
    }

    this.resolve = function(this: MessageResolver, id, value) {
      var pending = this.resolvers[id]
      if (!pending) {
        // A reply nobody waits for, such as a duplicate one.
        return Promise.resolve(value)
      }
      delete this.resolvers[id]
      pending.resolve(value)
      return pending.promise
    }

    // The requests that went out on a connection that is gone will never be
    // answered.
    this.rejectAll = function(this: MessageResolver, writer, reason) {
      for (var id of Object.keys(this.resolvers)) {
        var pending = this.resolvers[Number(id)]!
        if (pending.writer === writer) {
          delete this.resolvers[Number(id)]
          pending.reject(reason)
        }
      }
    }
  }
}

export default syrup.serial()
  .dependency(adbSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(sdkSyrup)
  .dependency(serviceSyrup)
  .define(function(
    options: DevicePluginOptions
  , adb: Adb
  , router: Router
  , push: ZmqSocket
  , sdk: SdkInfo
  , apk: StfServiceResource
  ) {
    var log = logger.createLogger('device:plugins:service')
    var messageResolver = new MessageResolver()
    var plugin = new events.EventEmitter() as ServicePlugin
    let rotationHandler: Parameters<ServicePlugin['setRotationHandler']>[0] | null = null

    plugin.setRotationHandler = handler => {
      rotationHandler = handler
    }

    var agent = {
      socket: null as LocalSocket | null
    , writer: null as Transform | null
    , reader: null as Transform | null
    , sock: 'localabstract:stfagent'
    }

    // Since Android 10 the service may not read the clipboard unless it has
    // focus, while the agent, having the shell uid, still may. We cannot ask
    // the agent whether it handles the request: one that does not know the
    // type (STFService up to 2.5.9) stops reading from the connection for
    // good, which would also silence every key event sent after it. The APK
    // on the device always has the version of the package that the wire
    // definition comes from though (see resources/service), so if the
    // definition has the request type, the agent on the device answers it.
    var agentClipboardType = sdk.level >= 29 ?
      (apk.wire.MessageType as {AGENT_GET_CLIPBOARD?: number}).AGENT_GET_CLIPBOARD ?? null :
      null

    var service = {
      socket: null as LocalSocket | null
    , writer: null as Transform | null
    , reader: null as Transform | null
    , sock: 'localabstract:stfservice'
    }

    function stopAgent() {
      return devutil.killProcsByComm(
        adb
        , options.serial
        , 'stf.agent'
        , 'stf.agent'
      )
    }

    function callService(intent: string) {
      var startServiceCmd = (sdk.level < 26) ? 'startservice' : 'start-foreground-service'
      log.info('using \'%s\' command for API %s', startServiceCmd, sdk.level)
      return adb.shell(options.serial, util.format(
        'am %s --user 0 %s'
        , startServiceCmd, intent
        ))
        .timeout(15000)
        .then(function(out) {
          return streamutil.findLine(out, /^Error/)
            .finally(function() {
              out.end()
            })
            .timeout(10000)
            .then(function(line) {
              if (line.indexOf('--user') !== -1) {
                return adb.shell(options.serial, util.format(
                  'am %s %s'
                  , startServiceCmd, intent
                  ))
                  .timeout(15000)
                  .then(function() {
                    return streamutil.findLine(out, /^Error/)
                      .finally(function() {
                        out.end()
                      })
                      .timeout(10000)
                      .then(function(line) {
                        throw new Error(util.format(
                          'Service had an error: "%s"'
                          , line
                        ))
                      })
                      .catch(streamutil.NoSuchLineError, function() {
                        return true
                      })
                  })
              }
              else {
                throw new Error(util.format(
                  'Service had an error: "%s"'
                  , line
                ))
              }
            })
            .catch(streamutil.NoSuchLineError, function() {
              return true
            })
        })
    }

    // Set while the service is being relaunched: what is written to the old
    // connection is lost.
    var serviceRelaunch: Promise<void> | null = null

    function prepareForServiceDeath(conn: LocalSocket) {
      var writer = service.writer!

      function endListener() {
        var startTime = Date.now()
        log.important('Service connection ended, attempting to relaunch')

        // The service drops the connection when it fails to handle a request,
        // so the requests still waiting would only time out.
        messageResolver.rejectAll(writer, new Error(
          'The service on the device closed the connection without answering'))

        /* eslint no-use-before-define: 0 */
        var relaunch = serviceRelaunch = openService()
          .timeout(5000)
          .then(function() {
            log.important('Service relaunched in %dms', Date.now() - startTime)
          })
          .finally(function() {
            if (serviceRelaunch === relaunch) {
              serviceRelaunch = null
            }
          })
        relaunch.catch(function(err) {
          log.fatal('Service connection could not be relaunched', err.stack)
          lifecycle.fatal()
        })
      }

      conn.once('end', endListener)

      conn.on('error', function(err: Error) {
        log.fatal('Service connection had an error', err.stack)
        lifecycle.fatal()
      })
    }

    function handleEnvelope(data: Buffer) {
      var envelope = apk.wire.Envelope.decode(data)
      var message
      if (envelope.id !== null) {
        messageResolver.resolve(envelope.id, envelope.message)
      }
      else {
        switch (envelope.type) {
          case apk.wire.MessageType.EVENT_AIRPLANE_MODE:
            message = apk.wire.AirplaneModeEvent.decode(envelope.message)
            push.send([
              wireutil.global
              , wireutil.envelope(new wire.AirplaneModeEvent(
                options.serial
                , message.enabled
              ))
            ])
            plugin.emit('airplaneModeChange', message)
            break
          case apk.wire.MessageType.EVENT_BATTERY:
            message = apk.wire.BatteryEvent.decode(envelope.message)
            push.send([
              wireutil.global
              , wireutil.envelope(new wire.BatteryEvent(
                options.serial
                , message.status
                , message.health
                , message.source
                , message.level
                , message.scale
                , message.temp
                , message.voltage
              ))
            ])
            plugin.emit('batteryChange', message)
            break
          case apk.wire.MessageType.EVENT_BROWSER_PACKAGE:
            message = apk.wire.BrowserPackageEvent.decode(envelope.message)
            plugin.emit('browserPackageChange', message)
            break
          case apk.wire.MessageType.EVENT_CONNECTIVITY:
            message = apk.wire.ConnectivityEvent.decode(envelope.message)
            push.send([
              wireutil.global
              , wireutil.envelope(new wire.ConnectivityEvent(
                options.serial
                , message.connected
                , message.type
                , message.subtype
                , message.failover
                , message.roaming
              ))
            ])
            plugin.emit('connectivityChange', message)
            break
          case apk.wire.MessageType.EVENT_PHONE_STATE:
            message = apk.wire.PhoneStateEvent.decode(envelope.message)
            push.send([
              wireutil.global
              , wireutil.envelope(new wire.PhoneStateEvent(
                options.serial
                , message.state
                , message.manual
                , message.operator
              ))
            ])
            plugin.emit('phoneStateChange', message)
            break
          case apk.wire.MessageType.EVENT_ROTATION:
            message = apk.wire.RotationEvent.decode(envelope.message)
            push.send([
              wireutil.global
              , wireutil.envelope(new wire.RotationEvent(
                options.serial
                , message.rotation
              ))
            ])
            plugin.emit('rotationChange', message)
            break
        }
      }
    }

    // The APK should be up to date at this point. If it was reinstalled, the
    // service should have been automatically stopped while it was happening.
    // So, we should be good to go.
    function openService() {
      log.info('Launching service')
      return callService(util.format(
        "-a '%s' -n '%s'"
        , apk.startIntent.action
        , apk.startIntent.component
      ))
        .then(function() {
          return devutil.waitForLocalSocket(adb, options.serial, service.sock)
            .timeout(15000)
        })
        .then(function(conn) {
          service.socket = conn
          service.reader = conn.pipe(new ms.DelimitedStream()) as Transform
          service.reader.on('data', handleEnvelope)
          service.writer = new ms.DelimitingStream() as Transform
          service.writer.pipe(conn)
          return prepareForServiceDeath(conn)
        })
    }

    // openAgent() bounds each of its steps on its own: stopAgent 15s, the
    // unused socket check 10s, the shell 10s and the socket wait 10s, 45s in
    // the worst case. The overall limit sits just above that sum so a slow
    // but working relaunch is not cut short, while a stuck one still fails.
    var agentRelaunchTimeout = 50000

    function prepareForAgentDeath(conn: LocalSocket) {
      var writer = agent.writer
      var ended = false

      // 'end' is listened to with once(), so this runs at most once per
      // connection, and agent.socket is still this connection when it does:
      // openAgent() is the only thing that replaces it, and only runs below.
      function endListener() {
        ended = true
        // Nothing may be written to the old connection any more: writing to a
        // socket the agent closed emits an error, which would be fatal below.
        if (writer) {
          writer.unpipe(conn)
          writer.end()
        }
        agent.socket = null
        agent.writer = null

        var startTime = Date.now()
        log.important('Agent connection ended, attempting to relaunch')
        openAgent()
          .timeout(agentRelaunchTimeout)
          .then(function() {
            log.important('Agent relaunched in %dms', Date.now() - startTime)
          })
          .catch(function(err) {
            log.fatal('Agent connection could not be relaunched', err.stack)
            lifecycle.fatal()
          })
      }

      conn.once('end', endListener)

      conn.on('error', function(err: Error) {
        if (ended) {
          // The connection has already been replaced (or is being replaced).
          log.warn('Ended agent connection had an error', err.message)
          return
        }
        log.fatal('Agent connection had an error', err.stack)
        lifecycle.fatal()
      })
    }

    function openAgent() {
      log.info('Launching agent')
      return stopAgent()
        .timeout(15000)
        .then(function() {
          return devutil.ensureUnusedLocalSocket(adb, options.serial, agent.sock)
            .timeout(10000)
        })
        .then(function() {
          return adb.shell(options.serial, util.format(
              "export CLASSPATH='%s'; exec app_process /system/bin '%s'"
            , apk.path
            , apk.main
            ))
            .timeout(10000)
        })
        .then(function(out) {
          streamutil.talk(log, 'Agent says: "%s"', out)
        })
        .then(function() {
          return devutil.waitForLocalSocket(adb, options.serial, agent.sock)
            .timeout(10000)
        })
        .then(function(conn) {
          agent.socket = conn
          agent.reader = conn.pipe(new ms.DelimitedStream()) as Transform
          agent.reader.on('data', handleEnvelope)
          agent.writer = new ms.DelimitingStream() as Transform
          agent.writer.pipe(conn)
          return prepareForAgentDeath(conn)
        })
    }

    function runAgentCommand(type: number, cmd: ServiceRequest) {
      if (!agent.writer) {
        // The agent is being relaunched, usually for a second or two; there is
        // nowhere to send this. The command is dropped, not queued, and the
        // callers (pressKey, paste, ...) still report success to the client.
        log.warn('Agent is not connected, dropping command of type %d', type)
        return
      }
      agent.writer.write(new apk.wire.Envelope(
        null
        , type
        , cmd.encodeNB()
      ).encodeNB())
    }

    function keyEvent(data: Partial<KeyEventRequestFields>) {
      return runAgentCommand(
        apk.wire.MessageType.DO_KEYEVENT
      , new apk.wire.KeyEventRequest(data)
      )
    }

    plugin.type = function(text) {
      return runAgentCommand(
        apk.wire.MessageType.DO_TYPE
      , new apk.wire.DoTypeRequest(text)
      )
    }

    plugin.paste = function(text) {
      return plugin.setClipboard(text)
        .delay(500) // Give it a little bit of time to settle.
        .then(function() {
          keyEvent({
            event: apk.wire.KeyEvent.PRESS
          , keyCode: adb.Keycode.KEYCODE_V
          , ctrlKey: true
          })
        })
    }

    plugin.copy = function() {
      // @TODO Not sure how to force the device to copy the current selection
      // yet.
      return plugin.getClipboard()
    }

    function runRequest(writer: Transform, type: number, cmd: ServiceRequest) {
      var resolve_!: (value: Buffer) => void, reject_!: (reason: Error) => void
      var promise = new Promise<Buffer>(function(resolve, reject) {
        resolve_ = resolve
        reject_ = reject
      })
      var id = Math.floor(Math.random() * 0xFFFFFF)
      writer.write(new apk.wire.Envelope(
        id
        , type
        , cmd.encodeNB()
      ).encodeNB())
      return messageResolver.await(id, {
        resolve: resolve_
      , reject: reject_
      , promise: promise
      , writer: writer
      })
    }

    function runServiceCommand(type: number, cmd: ServiceRequest) {
      if (serviceRelaunch) {
        return serviceRelaunch.then(function() {
          return runRequest(service.writer!, type, cmd)
        })
      }
      return runRequest(service.writer!, type, cmd)
    }

    // Unlike runAgentCommand(), this is for the requests the agent answers.
    function runAgentRequest(type: number, cmd: ServiceRequest) {
      return runRequest(agent.writer!, type, cmd)
    }

    plugin.getDisplay = function(id) {
      return runServiceCommand(
          apk.wire.MessageType.GET_DISPLAY
        , new apk.wire.GetDisplayRequest(id)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.GetDisplayResponse.decode(data) as
            NonNullableFields<GetDisplayResponse>
          if (response.success) {
            var size = computeDisplaySize(
              response.width
            , response.height
            , response.xdpi
            , response.ydpi
            )
            return {
              id: id
            , width: response.width
            , height: response.height
            , xdpi: response.xdpi
            , ydpi: response.ydpi
            , fps: response.fps
            , density: response.density
            , rotation: response.rotation
            , secure: response.secure
            , ...(size === undefined ? {} : {size: size})
            }
          }
          throw new Error('Unable to retrieve display information')
        })
    }

    plugin.wake = function() {
      return runAgentCommand(
        apk.wire.MessageType.DO_WAKE
      , new apk.wire.DoWakeRequest()
      )
    }

    plugin.rotate = function(rotation) {
      return runAgentCommand(
        apk.wire.MessageType.SET_ROTATION
      , new apk.wire.SetRotationRequest(rotation, options.lockRotation || false)
      )
    }

    plugin.freezeRotation = function(rotation) {
      return runAgentCommand(
        apk.wire.MessageType.SET_ROTATION
      , new apk.wire.SetRotationRequest(rotation, true)
      )
    }

    // STFService freezes at the rotation before thawing, so it is also what user_rotation keeps
    plugin.thawRotation = function(rotation = 0) {
      return runAgentCommand(
        apk.wire.MessageType.SET_ROTATION
      , new apk.wire.SetRotationRequest(rotation, false)
      )
    }

    async function rotationShell(command: string, signal: AbortSignal) {
      const stream = await adb.client.getDevice(options.serial).shell(command, {signal})
      try {
        return (await streamutil.readAll(stream)).toString()
      }
      finally {
        stream.destroy()
      }
    }

    plugin.getRotationState = async function(signal, savedOnly = false) {
      return parseRotationSettingsOutput(
        await rotationShell(rotationSettingsCommand, signal), savedOnly)
    }

    plugin.persistRotationBaseline = async function(state, signal) {
      const output = await rotationShell(persistRotationBaselineCommand(state), signal)
      if (output.trim() !== 'ok') {
        throw new Error(output.trim() || 'Unable to save the rotation settings')
      }
    }

    plugin.clearRotationBaseline = async function(state, signal) {
      const output = await rotationShell(clearRotationBaselineCommand(state), signal)
      if (output.trim() !== 'ok') {
        throw new Error(output.trim() || 'Unable to remove the saved rotation settings')
      }
    }

    plugin.version = function() {
      return runServiceCommand(
          apk.wire.MessageType.GET_VERSION
        , new apk.wire.GetVersionRequest()
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.GetVersionResponse.decode(data)
          if (response.success) {
            return response.version
          }
          throw new Error('Unable to retrieve version')
        })
    }

    plugin.unlock = function() {
      return runServiceCommand(
          apk.wire.MessageType.SET_KEYGUARD_STATE
        , new apk.wire.SetKeyguardStateRequest(false)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetKeyguardStateResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to unlock device')
          }
        })
    }

    plugin.lock = function() {
      return runServiceCommand(
          apk.wire.MessageType.SET_KEYGUARD_STATE
        , new apk.wire.SetKeyguardStateRequest(true)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetKeyguardStateResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to lock device')
          }
        })
    }

    plugin.acquireWakeLock = function() {
      return runServiceCommand(
          apk.wire.MessageType.SET_WAKE_LOCK
        , new apk.wire.SetWakeLockRequest(true)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetWakeLockResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to acquire WakeLock')
          }
        })
    }

    plugin.releaseWakeLock = function() {
      return runServiceCommand(
          apk.wire.MessageType.SET_WAKE_LOCK
        , new apk.wire.SetWakeLockRequest(false)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetWakeLockResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to release WakeLock')
          }
        })
    }

    plugin.identity = function() {
      return runServiceCommand(
          apk.wire.MessageType.DO_IDENTIFY
        , new apk.wire.DoIdentifyRequest(options.serial)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.DoIdentifyResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to identify device')
          }
        })
    }

    plugin.setClipboard = function(text) {
      return runServiceCommand(
          apk.wire.MessageType.SET_CLIPBOARD
        , new apk.wire.SetClipboardRequest(
            apk.wire.ClipboardType.TEXT
          , text
          )
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetClipboardResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set clipboard')
          }
        })
    }

    // The reply was a success that carries no text, so there is nothing the
    // service could add to it.
    class ClipboardNotTextError extends Error {}

    function readClipboardResponse(data: Buffer) {
      var response = apk.wire.GetClipboardResponse.decode(data)
      if (response.success && response.type === apk.wire.ClipboardType.TEXT) {
        return response.text
      }
      throw new Error('Unable to get clipboard')
    }

    function readAgentClipboardResponse(data: Buffer) {
      var response = apk.wire.GetClipboardResponse.decode(data)
      if (!response.success) {
        throw new Error('Agent reported a failure')
      }
      if (response.type !== apk.wire.ClipboardType.TEXT) {
        throw new ClipboardNotTextError('Unable to get clipboard')
      }
      return response.text
    }

    function getClipboardFromService() {
      return runServiceCommand(
          apk.wire.MessageType.GET_CLIPBOARD
        , new apk.wire.GetClipboardRequest(
            apk.wire.ClipboardType.TEXT
          )
        )
        .timeout(10000)
        .then(readClipboardResponse)
    }

    plugin.getClipboard = function() {
      if (agentClipboardType === null) {
        return getClipboardFromService()
      }
      return runAgentRequest(
          agentClipboardType
        , new apk.wire.GetClipboardRequest(
            apk.wire.ClipboardType.TEXT
          )
        )
        .timeout(5000)
        .then(readAgentClipboardResponse)
        .catch(function(err) {
          if (err instanceof ClipboardNotTextError) {
            throw err
          }
          log.warn(
            'Could not get the clipboard from the agent, asking the service: %s'
          , err.message
          )
          return getClipboardFromService()
        })
    }

    plugin.getBrowsers = function() {
      return runServiceCommand(
          apk.wire.MessageType.GET_BROWSERS
        , new apk.wire.GetBrowsersRequest()
        )
        .timeout(15000)
        .then(function(data) {
          var response = apk.wire.GetBrowsersResponse.decode(data)
          if (response.success) {
            delete (response as {success?: boolean}).success
            return response
          }
          throw new Error('Unable to get browser list')
        })
    }

    plugin.getProperties = function(properties) {
      return runServiceCommand(
          apk.wire.MessageType.GET_PROPERTIES
        , new apk.wire.GetPropertiesRequest(properties)
        )
        .timeout(15000)
        .then(function(data) {
          var response = apk.wire.GetPropertiesResponse.decode(data)
          if (response.success) {
            var mapped = Object.create(null)
            response.properties.forEach(function(property) {
              mapped[property.name] = property.value
            })
            return mapped
          }
          throw new Error('Unable to get properties')
        })
    }

    plugin.getAccounts = function(data) {
      return runServiceCommand(
        apk.wire.MessageType.GET_ACCOUNTS
      , new apk.wire.GetAccountsRequest({type: data.type})
      )
      .timeout(15000)
      .then(function(data) {
        var response = apk.wire.GetAccountsResponse.decode(data)
        if (response.success) {
          return response.accounts
        }
        throw new Error('No accounts returned')
      })
    }

    plugin.removeAccount = function(data) {
      return runServiceCommand(
        apk.wire.MessageType.DO_REMOVE_ACCOUNT
      , new apk.wire.DoRemoveAccountRequest({
          type: data.type
        , account: data.account
        })
      )
      .timeout(15000)
      .then(function(data) {
        var response = apk.wire.DoRemoveAccountResponse.decode(data)
        if (response.success) {
          return true
        }
        throw new Error('Unable to remove account')
      })
    }

    plugin.addAccountMenu = function() {
      return runServiceCommand(
        apk.wire.MessageType.DO_ADD_ACCOUNT_MENU
      , new apk.wire.DoAddAccountMenuRequest()
      )
      .timeout(15000)
      .then(function(data) {
        var response = apk.wire.DoAddAccountMenuResponse.decode(data)
        if (response.success) {
          return true
        }
        throw new Error('Unable to show add account menu')
      })
    }

    plugin.cleanupBondedBluetoothDevices = function() {
      return runServiceCommand(
        apk.wire.MessageType.DO_CLEAN_BLUETOOTH_BONDED_DEVICES
        , new apk.wire.DoCleanBluetoothBondedDevicesRequest()
      )
        .timeout(15000)
        .then(function(data) {
          var response = apk.wire.DoCleanBluetoothBondedDevicesResponse.decode(data)
          if (response.success) {
            return true
          }
          throw new Error('Unable to clean bluetooth bonded devices')
        })
    }

    function shellOutput(command: string) {
      return adb.shell(options.serial, command)
        .timeout(10000)
        .then(function(out) {
          return Promise.resolve(streamutil.readAll(out))
            .timeout(10000)
            .finally(function() {
              out.end()
            })
        })
        .then(function(output) {
          return output.toString()
        })
    }

    // Since Android 7 an app needs Do Not Disturb access to switch the ringer to or from
    // silent, and STFService has none, so the service fails such a request. Where the shell
    // has a command for the ringer mode, it is used, as it needs no access. Elsewhere the
    // shell grants the service the access.
    var ringerModeSetter: Promise<'shell' | 'service'> | null = null
    var ringerModes: Promise<void> = Promise.resolve()

    function getRingerModeSetter() {
      if (sdk.level < 24) {
        return Promise.resolve('service' as const)
      }
      if (!ringerModeSetter) {
        ringerModeSetter = shellOutput('cmd audio')
          .then(function(help) {
            if (help.indexOf('set-ringer-mode') !== -1) {
              return 'shell' as const
            }
            return shellOutput(util.format('cmd notification allow_dnd %s', apk.pkg))
              .then(function(out) {
                if (out.trim()) {
                  log.warn('Granting Do Not Disturb access to the service said "%s"', out.trim())
                }
                return 'service' as const
              })
          })
          .catch(function(err) {
            // Try again on the next request
            ringerModeSetter = null
            throw err
          })
      }
      return ringerModeSetter
    }

    // The command exits with 0 whatever happens, so the mode it leaves is what tells
    function setRingerModeFromShell(mode: number, changeDeadline: number) {
      var name = apk.builder.lookupEnum('jp.co.cyberagent.stf.proto.RingerMode').valuesById[mode]
      var deadline = 0

      function waitForMode(): Promise<void> {
        return plugin.getRingerMode()
          .then(function(current) {
            if (current === name) {
              return Promise.resolve()
            }
            if (Date.now() >= deadline) {
              throw new Error('Unable to set ringer mode')
            }
            return Promise.delay(250).then(waitForMode)
          })
      }

      return shellOutput(util.format('cmd audio set-ringer-mode %s', name))
        .then(function() {
          deadline = Math.min(Date.now() + 5000, changeDeadline)
          return waitForMode()
        })
    }

    function setRingerModeFromService(mode: number) {
      return runServiceCommand(
          apk.wire.MessageType.SET_RINGER_MODE
        , new apk.wire.SetRingerModeRequest(mode)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetRingerModeResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set ringer mode')
          }
        })
    }

    // One change at a time: separate shells may run their commands in any order.
    //
    // A change gives up in RINGER_CHANGE_TIMEOUT from the request, under the 30 s the ringer
    // plugin waits, so that a change the user was told failed does not run later: one still
    // waiting for the change before it is skipped, and one under way starts no further step.
    // The caller gets a promise of its own, as with cancellation on, a timeout on the one kept
    // in the queue would cancel it, and the cached setter with it.
    var RINGER_CHANGE_TIMEOUT = 25000
    var RINGER_CHANGE_LATE = 'Unable to set ringer mode in time'

    plugin.setRingerMode = function(mode) {
      var deadline = Date.now() + RINGER_CHANGE_TIMEOUT

      function inTime() {
        if (Date.now() >= deadline) {
          throw new Error(RINGER_CHANGE_LATE)
        }
      }

      var change = ringerModes
        .catch(function() {
          // A failed change does not stop the next one
        })
        .then(function() {
          inTime()
          return getRingerModeSetter()
        })
        .then(function(setter) {
          inTime()
          return setter === 'shell' ?
            setRingerModeFromShell(mode, deadline) :
            setRingerModeFromService(mode)
        })
      ringerModes = change

      return new Promise<void>(function(resolve, reject) {
        change.then(resolve, reject)
      })
        .timeout(RINGER_CHANGE_TIMEOUT, RINGER_CHANGE_LATE)
    }

    plugin.getRingerMode = function() {
      return runServiceCommand(
          apk.wire.MessageType.GET_RINGER_MODE
        , new apk.wire.GetRingerModeRequest()
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.GetRingerModeResponse.decode(data)
          // Reflection to decode enums to their string values, otherwise
          // we only get an integer
          var ringerMode = apk.builder.lookupEnum(
            'jp.co.cyberagent.stf.proto.RingerMode')
            .valuesById[response.mode]!
          if (response.success) {
            return ringerMode
          }
          throw new Error('Unable to get ringer mode')
        })
    }

    // Android 10 lets no app targeting it toggle Wi-Fi, and STFService targets it, so its
    // answer is always a failure there. The shell still may.
    plugin.setWifiEnabled = function(enabled) {
      if (sdk.level >= 29) {
        return setWifiEnabledFromShell(enabled)
      }
      return runServiceCommand(
          apk.wire.MessageType.SET_WIFI_ENABLED
        , new apk.wire.SetWifiEnabledRequest(enabled)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetWifiEnabledResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set Wi-Fi')
          }
        })
    }

    // One toggle at a time per radio: separate shells may run their commands in any order, and a
    // toggle still waiting for the state an older one asked for would wait in vain
    function shellToggler(
      radio: string
    , getStatus: () => Promise<boolean>
    , failure: string
    ) {
      var toggles: Promise<void> = Promise.resolve()

      // svc exits with 0 whatever happens, so the state it leaves is what tells
      function toggleFromShell(enabled: boolean) {
        var deadline = 0

        function waitForState(): Promise<void> {
          return getStatus()
            .then(function(status) {
              if (status === enabled) {
                return Promise.resolve()
              }
              if (Date.now() >= deadline) {
                throw new Error(failure)
              }
              return Promise.delay(500).then(waitForState)
            })
        }

        return adb.shell(
          options.serial
        , util.format('svc %s %s', radio, enabled ? 'enable' : 'disable')
        )
          .timeout(10000)
          .then(function(out) {
            return Promise.resolve(streamutil.readAll(out))
              .timeout(10000)
              .finally(function() {
                out.end()
              })
          })
          .then(function() {
            deadline = Date.now() + 10000
            return waitForState()
          })
      }

      return function(enabled: boolean) {
        var toggle = toggles
          .catch(function() {
            // A failed toggle does not stop the next one
          })
          .then(function() {
            return toggleFromShell(enabled)
          })
        toggles = toggle
        return toggle
      }
    }

    var setWifiEnabledFromShell = shellToggler(
      'wifi', () => plugin.getWifiStatus(), 'Unable to set Wi-Fi')
    var setBluetoothEnabledFromShell = shellToggler(
      'bluetooth', () => plugin.getBluetoothStatus(), 'Unable to set Bluetooth')

    plugin.getWifiStatus = function() {
      return runServiceCommand(
        apk.wire.MessageType.GET_WIFI_STATUS
      , new apk.wire.GetWifiStatusRequest()
      )
      .timeout(10000)
      .then(function(data) {
        var response = apk.wire.GetWifiStatusResponse.decode(data)
        if (response.success) {
          return response.status
        }
        throw new Error('Unable to get Wi-Fi status')
      })
    }

    // An app targeting Android 12 needs the BLUETOOTH_CONNECT permission granted at run time to
    // toggle Bluetooth, which some firmware refuses to grant over adb, and one targeting Android 13
    // cannot toggle it at all. STFService targets Android 15, so its answer is a failure on such
    // devices. The shell needs no permission.
    plugin.setBluetoothEnabled = function(enabled) {
      if (sdk.level >= 31) {
        return setBluetoothEnabledFromShell(enabled)
      }
      return runServiceCommand(
        apk.wire.MessageType.SET_BLUETOOTH_ENABLED
        , new apk.wire.SetBluetoothEnabledRequest(enabled)
      )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetBluetoothEnabledResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set Bluetooth')
          }
        })
    }

    plugin.cleanBluetoothBonds = function() {
      return runServiceCommand(
        apk.wire.MessageType.DO_CLEAN_BLUETOOTH_BONDED_DEVICES
        , new apk.wire.DoCleanBluetoothBondedDevicesRequest()
      )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.DoCleanBluetoothBondedDevicesResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to clean Bluetooth bonded devices')
          }
        })
    }

    plugin.getBluetoothStatus = function() {
      return runServiceCommand(
        apk.wire.MessageType.GET_BLUETOOTH_STATUS
        , new apk.wire.GetBluetoothStatusRequest()
      )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.GetBluetoothStatusResponse.decode(data)
          if (response.success) {
            return response.status
          }
          throw new Error('Unable to get Bluetooth status')
        })
    }

    plugin.getSdStatus = function() {
      return runServiceCommand(
        apk.wire.MessageType.GET_SD_STATUS
      , new apk.wire.GetSdStatusRequest()
      )
      .timeout(10000)
      .then(function(data) {
        var response = apk.wire.GetSdStatusResponse.decode(data)
        if (response.success) {
          return response.mounted
        }
        throw new Error('Unable to get SD card status')
      })
    }

    plugin.pressKey = function(key) {
      keyEvent({event: apk.wire.KeyEvent.PRESS, keyCode: keyutil.namedKey(key)})
      return Promise.resolve(true)
    }

    plugin.setMasterMute = function(mode) {
      return runServiceCommand(
          apk.wire.MessageType.SET_MASTER_MUTE
        , new apk.wire.SetMasterMuteRequest(mode)
        )
        .timeout(10000)
        .then(function(data) {
          var response = apk.wire.SetMasterMuteResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set master mute')
          }
        })
    }

    return openAgent()
      .then(openService)
      .then(function() {
        router
          .on(wire.PhysicalIdentifyMessage, function(channel) {
            var reply = wireutil.reply(options.serial)
            plugin.identity()
              .then(function() {
                push.send([
                  channel
                , reply.okay()
                ])
              })
              .catch(function(err: unknown) {
                log.error(
                  'Identify failed'
                , err instanceof Error ? err.stack : String(err)
                )
                push.send([
                  channel
                , reply.fail(err instanceof Error ? err.message : String(err))
                ])
              })
          })
          .on(wire.KeyDownMessage, function(channel, message) {
            try {
              keyEvent({
                event: apk.wire.KeyEvent.DOWN
              , keyCode: keyutil.namedKey(message.key)
              })
            }
            catch (e) {
              log.warn((e as Error).message)
            }
          })
          .on(wire.KeyUpMessage, function(channel, message) {
            try {
              keyEvent({
                event: apk.wire.KeyEvent.UP
                , keyCode: keyutil.namedKey(message.key)
              })
            }
            catch (e) {
              log.warn((e as Error).message)
            }
          })
          .on(wire.KeyPressMessage, function(channel, message) {
            try {
              keyEvent({
                event: apk.wire.KeyEvent.PRESS
                , keyCode: keyutil.namedKey(message.key)
              })
            }
            catch (e) {
              log.warn((e as Error).message)
            }
          })
          .on(wire.TypeMessage, function(channel, message) {
            plugin.type(message.text)
          })
          .on(wire.RotateMessage, function(channel, message) {
            if (rotationHandler) {
              rotationHandler(message.rotation, message.requester, message.reservationId)
            }
            else {
              plugin.rotate(message.rotation)
            }
          })
      })
      .return(plugin)
  })
