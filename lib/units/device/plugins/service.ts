import util from 'util'
import events from 'events'

import syrup from '@devicefarmer/stf-syrup'

import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import devutil from '../../../util/devutil.js'
import keyutil from '../../../util/keyutil.js'
import streamutil from '../../../util/streamutil.js'
import logger from '../../../util/logger.js'
import ms from '../../../wire/messagestream.js'
import lifecycle from '../../../util/lifecycle.js'
import {delay, openWithTimeout, withTimeout} from '../../../util/timeout.js'
import {computeDisplaySize} from '../../../util/displayutil.js'
import type {Duplex, Transform} from 'stream'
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

    // Off from the start of a release until the next owner has the device
    let inputEnabled = true
    let inputReservation: string | null = null
    const heldKeys = new Set<number>()

    plugin.setRotationHandler = handler => {
      rotationHandler = handler
    }

    plugin.setInputEnabled = (enabled, reservationId) => {
      inputEnabled = enabled
      inputReservation = reservationId ?? null
      if (!enabled) {
        // Their key up would come too late
        for (const keyCode of heldKeys) {
          keyEvent({event: apk.wire.KeyEvent.UP, keyCode})
        }
        heldKeys.clear()
      }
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

    // Resolves with the line in which `am` reports an error, or null if there is none.
    async function findError(out: Duplex) {
      try {
        return await withTimeout(streamutil.findLine(out, /^Error/), 10000)
      }
      catch (err) {
        if (err instanceof streamutil.NoSuchLineError) {
          return null
        }
        throw err
      }
      finally {
        out.end()
      }
    }

    async function callService(intent: string) {
      var startServiceCmd = (sdk.level < 26) ? 'startservice' : 'start-foreground-service'
      log.info('using \'%s\' command for API %s', startServiceCmd, sdk.level)
      const out = await withTimeout(adb.shell(options.serial, util.format(
        'am %s --user 0 %s'
        , startServiceCmd, intent
        )), 15000)
      let line = await findError(out)
      if (line !== null && line.indexOf('--user') !== -1) {
        line = await findError(await withTimeout(adb.shell(options.serial, util.format(
          'am %s %s'
          , startServiceCmd, intent
          )), 15000))
      }
      if (line !== null) {
        throw new Error(util.format('Service had an error: "%s"', line))
      }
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
        var relaunch = serviceRelaunch = withTimeout(openService(), 5000)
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
    async function openService() {
      log.info('Launching service')
      await callService(util.format(
        "-a '%s' -n '%s'"
        , apk.startIntent.action
        , apk.startIntent.component
      ))
      const conn = await withTimeout(
        devutil.waitForLocalSocket(adb, options.serial, service.sock), 15000)
      service.socket = conn
      service.reader = conn.pipe(new ms.DelimitedStream()) as Transform
      service.reader.on('data', handleEnvelope)
      service.writer = new ms.DelimitingStream() as Transform
      service.writer.pipe(conn)
      prepareForServiceDeath(conn)
    }

    // openAgent() bounds each of its steps on its own: stopAgent 15s, the
    // unused socket check 10s, the shell 10s and the socket wait 10s, 45s in
    // the worst case. The overall limit sits just above that sum so a slow
    // but working relaunch is not cut short, while a stuck one still fails.
    var agentRelaunchTimeout = 50000
    let agentRelaunch: Promise<void> | null = null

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
        agentRelaunch = withTimeout(openAgent(), agentRelaunchTimeout)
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

    async function openAgent() {
      log.info('Launching agent')
      await withTimeout(stopAgent(), 15000)
      await withTimeout(devutil.ensureUnusedLocalSocket(adb, options.serial, agent.sock), 10000)
      const out = await openWithTimeout(adb.shell(options.serial, util.format(
        "export CLASSPATH='%s'; exec app_process /system/bin '%s'"
      , apk.path
      , apk.main
      )), 10000)
      streamutil.talk(log, 'Agent says: "%s"', out)
      const conn = await openWithTimeout(
        devutil.waitForLocalSocket(adb, options.serial, agent.sock), 10000)
      agent.socket = conn
      agent.reader = conn.pipe(new ms.DelimitedStream()) as Transform
      agent.reader.on('data', handleEnvelope)
      agent.writer = new ms.DelimitingStream() as Transform
      agent.writer.pipe(conn)
      prepareForAgentDeath(conn)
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

    // Input that names its reservation is only for that one
    function acceptsInput(reservationId?: string | null) {
      return inputEnabled && (!reservationId || reservationId === inputReservation)
    }

    function ownerKey(event: number, key: string, reservationId?: string | null) {
      if (!acceptsInput(reservationId)) {
        return
      }
      try {
        const keyCode = keyutil.namedKey(key)
        keyEvent({event, keyCode})
        if (event === apk.wire.KeyEvent.DOWN) {
          heldKeys.add(keyCode)
        }
        else {
          heldKeys.delete(keyCode)
        }
      }
      catch (e) {
        log.warn((e as Error).message)
      }
    }

    plugin.type = function(text) {
      return runAgentCommand(
        apk.wire.MessageType.DO_TYPE
      , new apk.wire.DoTypeRequest(text)
      )
    }

    plugin.paste = async function(text, signal) {
      await plugin.setClipboard(text, signal)
      await delay(500) // Give it a little bit of time to settle.
      signal?.throwIfAborted()
      keyEvent({
        event: apk.wire.KeyEvent.PRESS
      , keyCode: adb.Keycode.KEYCODE_V
      , ctrlKey: true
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

    function runServiceCommand(
      type: number
    , cmd: ServiceRequest
    , timeout: number
    , signal?: AbortSignal
    ) {
      async function run() {
        if (serviceRelaunch) {
          await serviceRelaunch
        }
        signal?.throwIfAborted()
        return runRequest(service.writer!, type, cmd)
      }
      return withTimeout(run(), timeout)
    }

    // Unlike runAgentCommand(), this is for the requests the agent answers.
    function runAgentRequest(type: number, cmd: ServiceRequest, timeout: number) {
      async function run() {
        if (!agent.writer) {
          throw new Error('Agent is not connected')
        }
        return runRequest(agent.writer, type, cmd)
      }
      return withTimeout(run(), timeout)
    }

    plugin.getDisplay = function(id) {
      return runServiceCommand(
          apk.wire.MessageType.GET_DISPLAY
        , new apk.wire.GetDisplayRequest(id)
        , 10000
        )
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

    // Unlocking makes Android write back the rotation it has in memory, which it only refreshes
    // some time after a lock. Unlocked at once, the screen often returns to the old rotation. On a
    // busy device that also happens after a while, so check it, and lock once more for longer. All
    // of it has to be over before a stopping worker gives up waiting, or the device stays locked.
    const unlockDelayMs = 200
    const rotationCheckDelayMs = 300
    const rotationCheckTimeoutMs = 400
    const retryUnlockDelayMs = 800
    let rotationSettled = Promise.resolve()
    let rotationRequests = 0

    async function wasRotationLost(rotation: number) {
      try {
        const output = await rotationShell('settings get system user_rotation'
        , AbortSignal.timeout(rotationCheckTimeoutMs))
        return /^[0-3]$/.test(output.trim()) && Number(output) * 90 !== rotation
      }
      catch (err) {
        log.debug('Unable to check the rotation', err)
        return false
      }
    }

    // A newer rotation replaces what is left of an older one. One that comes while the agent is
    // relaunched is sent afterwards, or the device could stay locked or keep a wrong rotation.
    function setRotation(rotation: number, lock: boolean) {
      const id = ++rotationRequests

      async function send(locked: boolean) {
        if (!agent.writer) {
          await agentRelaunch
        }
        if (id === rotationRequests) {
          runAgentCommand(
            apk.wire.MessageType.SET_ROTATION
          , new apk.wire.SetRotationRequest(rotation, locked)
          )
        }
      }

      async function run() {
        await send(true)
        if (lock) {
          return
        }
        await delay(unlockDelayMs)
        await send(false)
        await delay(rotationCheckDelayMs)
        if (await wasRotationLost(rotation) && id === rotationRequests) {
          await send(true)
          await delay(retryUnlockDelayMs)
          await send(false)
        }
      }

      rotationSettled = run()
    }

    plugin.rotate = function(rotation) {
      setRotation(rotation, options.lockRotation || false)
    }

    plugin.freezeRotation = function(rotation) {
      setRotation(rotation, true)
    }

    // STFService freezes at the rotation before thawing, so it is also what user_rotation keeps
    plugin.thawRotation = function(rotation = 0) {
      setRotation(rotation, false)
    }

    plugin.waitForRotation = async function() {
      let settled
      while (settled !== rotationSettled) {
        settled = rotationSettled
        await settled
      }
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

    plugin.getRotationState = async function(signal) {
      return parseRotationSettingsOutput(await rotationShell(rotationSettingsCommand, signal))
    }

    plugin.persistRotationBaseline = async function(state, signal) {
      const output = await rotationShell(persistRotationBaselineCommand(state), signal)
      if (output.trim() !== 'ok') {
        throw new Error(output.trim() || 'Unable to save the rotation settings')
      }
    }

    plugin.clearRotationBaseline = async function(state, signal) {
      // The settings can match for a moment before the restore has changed them
      await plugin.waitForRotation()
      const output = await rotationShell(clearRotationBaselineCommand(state), signal)
      if (output.trim() !== 'ok') {
        throw new Error(output.trim() || 'Unable to remove the saved rotation settings')
      }
    }

    plugin.version = function() {
      return runServiceCommand(
          apk.wire.MessageType.GET_VERSION
        , new apk.wire.GetVersionRequest()
        , 10000
        )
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
        , 10000
        )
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
        , 10000
        )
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
        , 10000
        )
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
        , 10000
        )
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
        , 10000
        )
        .then(function(data) {
          var response = apk.wire.DoIdentifyResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to identify device')
          }
        })
    }

    plugin.setClipboard = function(text, signal) {
      return runServiceCommand(
          apk.wire.MessageType.SET_CLIPBOARD
        , new apk.wire.SetClipboardRequest(
            apk.wire.ClipboardType.TEXT
          , text
          )
        , 10000
        , signal
        )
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
        , 10000
        )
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
        , 5000
        )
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
        , 15000
        )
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
        , 15000
        )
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

    plugin.getAccounts = function(data, signal) {
      return runServiceCommand(
        apk.wire.MessageType.GET_ACCOUNTS
      , new apk.wire.GetAccountsRequest({type: data.type})
      , 15000
      , signal
      )
      .then(function(data) {
        var response = apk.wire.GetAccountsResponse.decode(data)
        if (response.success) {
          return response.accounts
        }
        throw new Error('No accounts returned')
      })
    }

    plugin.removeAccount = function(data, signal) {
      return runServiceCommand(
        apk.wire.MessageType.DO_REMOVE_ACCOUNT
      , new apk.wire.DoRemoveAccountRequest({
          type: data.type
        , account: data.account
        })
      , 15000
      , signal
      )
      .then(function(data) {
        var response = apk.wire.DoRemoveAccountResponse.decode(data)
        if (response.success) {
          return true
        }
        throw new Error('Unable to remove account')
      })
    }

    plugin.addAccountMenu = function(signal) {
      return runServiceCommand(
        apk.wire.MessageType.DO_ADD_ACCOUNT_MENU
      , new apk.wire.DoAddAccountMenuRequest()
      , 15000
      , signal
      )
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
        , 15000
      )
        .then(function(data) {
          var response = apk.wire.DoCleanBluetoothBondedDevicesResponse.decode(data)
          if (response.success) {
            return true
          }
          throw new Error('Unable to clean bluetooth bonded devices')
        })
    }

    async function shellOutput(command: string) {
      const out = await withTimeout(adb.shell(options.serial, command), 10000)
      try {
        return (await withTimeout(streamutil.readAll(out), 10000)).toString()
      }
      finally {
        out.end()
      }
    }

    // Changes made from the shell, one at a time: separate shells may run their commands in any
    // order, and one still waiting for the state an older one asked for would wait in vain.
    //
    // A change gives up in CHANGE_TIMEOUT from the request, under the 30 s the plugins calling this
    // wait, so that a change the user was told failed does not run later, maybe for the next owner:
    // one still waiting for the change before it is skipped, and one under way gets the deadline to
    // start no further step after it.
    //
    // The same goes for a change whose signal aborts, except that one under way is still waited for:
    // the change after it must not start while the device goes on with this one.
    var CHANGE_TIMEOUT = 25000

    function changeQueue(late: string) {
      var last: Promise<void> = Promise.resolve()

      return function(
        run: (inTime: () => void, deadline: number) => Promise<void>
      , signal?: AbortSignal
      ) {
        var deadline = Date.now() + CHANGE_TIMEOUT

        function inTime() {
          signal?.throwIfAborted()
          if (Date.now() >= deadline) {
            throw new Error(late)
          }
        }

        var change = last
          .catch(function() {
            // A failed change does not stop the next one
          })
          .then(function() {
            inTime()
            return run(inTime, deadline)
          })
        last = change
        return withTimeout(change, CHANGE_TIMEOUT, late)
      }
    }

    // Since Android 7 an app needs Do Not Disturb access to switch the ringer to or from
    // silent, and STFService has none, so the service fails such a request. Where the shell
    // has a command for the ringer mode, it is used, as it needs no access. Elsewhere the
    // shell grants the service the access.
    var ringerModeSetter: Promise<'shell' | 'service'> | null = null
    var changeRingerMode = changeQueue('Unable to set ringer mode in time')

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
    async function setRingerModeFromShell(mode: number, changeDeadline: number) {
      const name = apk.builder.lookupEnum('jp.co.cyberagent.stf.proto.RingerMode').valuesById[mode]
      await shellOutput(util.format('cmd audio set-ringer-mode %s', name))
      const deadline = Math.min(Date.now() + 5000, changeDeadline)
      while (await plugin.getRingerMode() !== name) {
        if (Date.now() >= deadline) {
          throw new Error('Unable to set ringer mode')
        }
        await delay(250)
      }
    }

    function setRingerModeFromService(mode: number, signal?: AbortSignal) {
      return runServiceCommand(
          apk.wire.MessageType.SET_RINGER_MODE
        , new apk.wire.SetRingerModeRequest(mode)
        , 10000
        , signal
        )
        .then(function(data) {
          var response = apk.wire.SetRingerModeResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set ringer mode')
          }
        })
    }

    plugin.setRingerMode = function(mode, signal) {
      return changeRingerMode(async function(inTime, deadline) {
        const setter = await getRingerModeSetter()
        inTime()
        await (setter === 'shell' ?
          setRingerModeFromShell(mode, deadline) :
          setRingerModeFromService(mode, signal))
      }, signal)
    }

    plugin.getRingerMode = function() {
      return runServiceCommand(
          apk.wire.MessageType.GET_RINGER_MODE
        , new apk.wire.GetRingerModeRequest()
        , 10000
        )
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
    plugin.setWifiEnabled = function(enabled, signal) {
      if (sdk.level >= 29) {
        return setWifiEnabledFromShell(enabled, signal)
      }
      return runServiceCommand(
          apk.wire.MessageType.SET_WIFI_ENABLED
        , new apk.wire.SetWifiEnabledRequest(enabled)
        , 10000
        , signal
        )
        .then(function(data) {
          var response = apk.wire.SetWifiEnabledResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set Wi-Fi')
          }
        })
    }

    function shellToggler(
      radio: string
    , getStatus: () => Promise<boolean>
    , failure: string
    ) {
      var change = changeQueue(failure + ' in time')

      return function(enabled: boolean, signal?: AbortSignal) {
        return change(async function(inTime, changeDeadline) {
          await shellOutput(util.format('svc %s %s', radio, enabled ? 'enable' : 'disable'))
          // svc exits with 0 whatever happens, so the state it leaves is what tells
          const deadline = Math.min(Date.now() + 10000, changeDeadline)
          while (await getStatus() !== enabled) {
            if (Date.now() >= deadline) {
              throw new Error(failure)
            }
            await delay(500)
          }
        }, signal)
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
      , 10000
      )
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
    // Requests to turn Bluetooth on, and how many of them were followed by turning it off
    let bluetoothRequests = 0
    let bluetoothRequestsUndone = 0
    plugin.setBluetoothEnabled = function(enabled, signal) {
      if (sdk.level >= 31) {
        return setBluetoothEnabledFromShell(enabled, signal)
      }
      if (enabled) {
        bluetoothRequests++
      }
      const requests = bluetoothRequests
      return runServiceCommand(
        apk.wire.MessageType.SET_BLUETOOTH_ENABLED
        , new apk.wire.SetBluetoothEnabledRequest(enabled)
        , 10000
        , signal
      )
        .then(function(data) {
          var response = apk.wire.SetBluetoothEnabledResponse.decode(data)
          if (!response.success) {
            throw new Error('Unable to set Bluetooth')
          }
          if (!enabled) {
            bluetoothRequestsUndone = requests
          }
        })
    }

    plugin.disableBluetooth = async function(signal) {
      // The status is no reason to skip it after a request to turn Bluetooth on: it says off until
      // that is done. Where the shell does it, the change waits for the ones before it.
      if (sdk.level < 31 && bluetoothRequests === bluetoothRequestsUndone &&
          !await plugin.getBluetoothStatus()) {
        return
      }
      await plugin.setBluetoothEnabled(false, signal)
    }

    plugin.cleanBluetoothBonds = function() {
      return runServiceCommand(
        apk.wire.MessageType.DO_CLEAN_BLUETOOTH_BONDED_DEVICES
        , new apk.wire.DoCleanBluetoothBondedDevicesRequest()
        , 10000
      )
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
        , 10000
      )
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
      , 10000
      )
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
        , 10000
        )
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
            ownerKey(apk.wire.KeyEvent.DOWN, message.key)
          })
          .on(wire.KeyUpMessage, function(channel, message) {
            ownerKey(apk.wire.KeyEvent.UP, message.key)
          })
          .on(wire.KeyPressMessage, function(channel, message) {
            ownerKey(apk.wire.KeyEvent.PRESS, message.key, message.reservationId)
          })
          .on(wire.TypeMessage, function(channel, message) {
            if (acceptsInput(message.reservationId)) {
              plugin.type(message.text)
            }
          })
          .on(wire.RotateMessage, function(channel, message) {
            if (!inputEnabled) {
              return
            }
            if (rotationHandler) {
              rotationHandler(message.rotation, message.requester, message.reservationId)
            }
            else {
              plugin.rotate(message.rotation)
            }
          })
      })
      .then(function() {
        return plugin
      })
  })
