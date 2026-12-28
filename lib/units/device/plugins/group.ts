import events from 'events'
import {randomUUID} from 'node:crypto'

import syrup from '@devicefarmer/stf-syrup'

import logger from '../../../util/logger.js'
import wire from '../../../wire/index.js'
import wireutil from '../../../wire/util.js'
import grouputil, {adbReservationCapability} from '../../../util/grouputil.js'
import lifecycle from '../../../util/lifecycle.js'
import {AutomationLease} from '../../../util/automation-lease.js'
import type {OwnerMessage} from '../../../types/wire.js'
import type {
  Channels
, DeviceIdentity
, DevicePluginOptions
, GroupPlugin
, Router
, ServicePlugin
, SessionGate
, SoloPlugin
, ZmqSocket
} from '../../../types/device-plugins.js'
import soloSyrup from './solo.js'
import identitySyrup from './util/identity.js'
import serviceSyrup from './service.js'
import sessionGateSyrup from './session-gate.js'
import {restoreRotationState, type RotationState} from './util/rotation-state.js'
import {announceStop, saveFarewell} from './util/session-record.js'
import routerSyrup from '../support/router.js'
import pushSyrup from '../support/push.js'
import subSyrup from '../support/sub.js'
import channelsSyrup from '../support/channels.js'

const rotationTimeoutMs = 2000
const baselineClearTimeoutMs = 5000

// Settles with the promise, or rejects once the signal aborts.
function untilAborted<T>(promise: PromiseLike<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const listener = events.addAbortListener(signal, () => reject(signal.reason))
    Promise.resolve(promise).then(resolve, reject).finally(() => listener[Symbol.dispose]())
  })
}

export default syrup.serial()
  .dependency(soloSyrup)
  .dependency(identitySyrup)
  .dependency(serviceSyrup)
  .dependency(routerSyrup)
  .dependency(pushSyrup)
  .dependency(subSyrup)
  .dependency(channelsSyrup)
  .dependency(sessionGateSyrup)
  .define(function(
    options: DevicePluginOptions
  , solo: SoloPlugin
  , ident: DeviceIdentity
  , service: ServicePlugin
  , router: Router
  , push: ZmqSocket
  , sub: ZmqSocket
  , channels: Channels
  , gate: SessionGate
  ) {
    var log = logger.createLogger('device:plugins:group')
    var currentGroup: OwnerMessage | null = null
    let currentUsage: string | null = null
    let currentLeaseId: string | null = null
    let joining: Promise<OwnerMessage> | null = null
    let leaving: Promise<OwnerMessage> | null = null
    let stopping = false
    let restoreManagedRotation: (() => Promise<void>) | null = null
    // The device's own rotation settings from before the current owner took it, if read.
    let savedRotation: RotationState | null = null
    let rotationLocked = false
    // Whether the next worker finds the saved settings on the device, and puts them back unless the
    // owner gets the device back.
    let rotationKept = false
    let restarting = false
    // Removal of the saved baseline after a restore, which polls the device for a while.
    let baselineCleared: Promise<void> | null = null
    const shutdown = new AbortController()
    const beforeJoin: Array<Parameters<GroupPlugin['beforeJoin']>[0]> = []
    const beforeLeave: Array<(owner: OwnerMessage, signal: AbortSignal) => PromiseLike<void>> = []
    const isManualUsage = (usage?: string | null) =>
      (usage ?? 'manual') === 'manual' || usage === 'adb'

    var plugin = new events.EventEmitter() as GroupPlugin
    const automationLease = new AutomationLease(() => {
      plugin.leave('automatic_timeout').catch(log.error.bind(log))
    })

    plugin.get = async function() {
      if (!currentGroup) {
        throw new grouputil.NoGroupError()
      }

      return currentGroup
    }

    plugin.isManualOwner = (requester, reservationId) => !!reservationId &&
      !joining && !leaving && !stopping && currentLeaseId === null && isManualUsage(currentUsage) &&
      currentGroup?.email === requester && currentGroup.reservationId === reservationId

    plugin.beforeJoin = handler => {
      beforeJoin.push(handler)
    }

    plugin.beforeLeave = handler => {
      beforeLeave.push(handler)
    }

    plugin.manageManualRotation = restore => {
      restoreManagedRotation = restore
    }

    // Saves the device's rotation settings so leaving can put them back, and with --lock-rotation
    // keeps the sensors from turning the screen until the owner rotates it. Never fails the join.
    // The settings are also saved on the device, so the next session still finds them if this one
    // is cut off. It then puts them back before it starts.
    // A session that is given back (an autojoin without an identifier) goes on with the rotation it
    // had, and only takes the copy: the live settings may already be the ones the session changed,
    // so without a copy leaving falls back to a thaw.
    async function prepareRotation(restored: boolean) {
      savedRotation = null
      rotationLocked = false
      rotationKept = false
      if (restoreManagedRotation || !(options.screenReset || options.lockRotation)) {
        return
      }
      // A removal still running would delete the baseline this session relies on
      await baselineCleared
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(rotationTimeoutMs)])
      try {
        const {saved, live} = await service.getRotationState(signal)
        savedRotation = saved ?? (restored ? null : live)
        rotationKept = Boolean(saved)
        if (saved && !restored && !signal.aborted) {
          // The copy stays, as this session needs the same one
          log.info('Putting back the rotation settings from before the last session')
          if (options.lockRotation) {
            service.freezeRotation(saved.rotation)
            rotationLocked = true
          }
          else {
            restoreRotationState(service, saved)
          }
          await untilAborted(service.waitForRotation(), signal)
          return
        }
      }
      catch (error) {
        log.warn('Unable to read or put back the rotation settings: %s', error)
      }
      if (!savedRotation || restored || rotationLocked || shutdown.signal.aborted) {
        return
      }
      try {
        await service.persistRotationBaseline(savedRotation,
          AbortSignal.any([shutdown.signal, AbortSignal.timeout(rotationTimeoutMs)]))
        rotationKept = true
      }
      catch (error) {
        log.warn('Unable to save the rotation settings on the device: %s', error)
      }
      if (!options.lockRotation || shutdown.signal.aborted) {
        return
      }
      try {
        const display = await untilAborted(service.getDisplay(0),
          AbortSignal.any([shutdown.signal, AbortSignal.timeout(rotationTimeoutMs)]))
        if (!shutdown.signal.aborted) {
          service.freezeRotation(display.rotation)
          rotationLocked = true
        }
      }
      catch (error) {
        log.warn('Unable to lock the rotation: %s', error)
      }
    }

    // Puts back the saved settings, then removes their copy on the device once they are back.
    function restoreSavedRotation(saved: RotationState, restore = true) {
      if (restore) {
        restoreRotationState(service, saved)
      }
      const cleared: Promise<void> = service.clearRotationBaseline(saved,
        AbortSignal.any([shutdown.signal, AbortSignal.timeout(baselineClearTimeoutMs)]))
        .catch(error => {
          log.warn('Unable to remove the saved rotation settings: %s', error)
        })
        .finally(() => {
          if (baselineCleared === cleared) {
            baselineCleared = null
          }
        })
      baselineCleared = cleared
    }

    function resetRotation(thaw: boolean) {
      const saved = savedRotation
      savedRotation = null
      rotationLocked = false
      if (saved) {
        restoreSavedRotation(saved)
      }
      // Nothing saved: thaw as before, and also after a --lock-rotation session (a rotate froze
      // it). Foldables rotate on their own and never take the lock.
      else if ((options.screenReset || options.lockRotation && !restoreManagedRotation) && thaw) {
        service.thawRotation()
      }
    }

    plugin.restoreRotation = async function() {
      try {
        if (restoreManagedRotation) {
          await restoreManagedRotation()
          return
        }
        if (!(options.screenReset || options.lockRotation)) {
          return
        }
        const {saved} = await service.getRotationState(
          AbortSignal.any([shutdown.signal, AbortSignal.timeout(rotationTimeoutMs)]))
        if (saved) {
          restoreSavedRotation(saved)
        }
      }
      catch (error) {
        log.warn('Unable to put back the rotation settings: %s', error)
      }
    }

    // Puts back what prepareRotation() changed when the join does not happen after all.
    function undoPrepareRotation() {
      if (savedRotation) {
        // Unlocked, the settings are unchanged, but a copy may have been saved on the device
        restoreSavedRotation(savedRotation, rotationLocked)
      }
      savedRotation = null
      rotationLocked = false
    }

    plugin.join = function(
      newGroup: OwnerMessage, timeout, usage, identifier, leaseId, reservationId
    ) {
      if (joining || leaving || stopping) {
        return Promise.reject(new grouputil.AlreadyGroupedError())
      }
      // An autojoin without an identifier gives back a session that was cut off
      const restored = identifier === ''
      if (!gate.admit(newGroup.email, restored)) {
        return Promise.reject(new Error('The last session is still being cleaned up'))
      }
      const operation = plugin.get()
        .then(function() {
          if (currentGroup!.group !== newGroup.group || leaseId) {
            throw new grouputil.AlreadyGroupedError()
          }
          return currentGroup!
        })
        .catch(async function(err) {
          if (!(err instanceof grouputil.NoGroupError)) {
            throw err
          }
          if (stopping) {
            throw new Error('Device worker is stopping')
          }
          // Still locked by the session before, which must not pass for the device's own setting
          await untilAborted(service.waitForRotation(), shutdown.signal)
          if (beforeJoin.length) {
            const manual = !leaseId && isManualUsage(usage)
            for (const prepare of beforeJoin) {
              await prepare(shutdown.signal, manual, {owner: newGroup, restored})
            }
            shutdown.signal.throwIfAborted()
          }
          await prepareRotation(restored)
          let group: OwnerMessage, automationLeaseId: string | null
          try {
            shutdown.signal.throwIfAborted()
            group = new wire.OwnerMessage({
              ...newGroup, reservationId: reservationId ?? randomUUID()
            })
            automationLeaseId = usage === 'automation' ? leaseId || null : null
            if (automationLeaseId) {
              automationLease.start(
                group.email, automationLeaseId, timeout ?? options.groupTimeout
              )
            }
          }
          catch (error) {
            // A join that does not happen leaves the rotation as it found it
            undoPrepareRotation()
            throw error
          }
          currentGroup = group
          currentUsage = usage ?? null
          currentLeaseId = automationLeaseId
          log.important('Now owned by "%s"', currentGroup.email)
          log.info('Subscribing to group channel "%s"', currentGroup.group)
          channels.register(currentGroup.group, {
            timeout: automationLeaseId ? Infinity : timeout || options.groupTimeout
          , alias: solo.channel
          })
          sub.subscribe(currentGroup.group)
          // The requested timeout, not the resolved one, so a restore after a reboot falls back to
          // the provider default just like the original reservation did
          push.send([wireutil.global, wireutil.envelope(new wire.JoinGroupMessage(
            options.serial, currentGroup, usage, leaseId, timeout || null
          ))])
          plugin.emit('join', currentGroup, identifier)
          return currentGroup
        })
      joining = operation
      operation.then(() => gate.settle(true), () => gate.settle(false))
      return operation.finally(function() {
        if (joining === operation) {
          joining = null
        }
      })
    }

    plugin.keepalive = function() {
      if (currentGroup) {
        channels.keepalive(currentGroup.group)
      }
    }

    function runBeforeLeave(group: OwnerMessage) {
      const {signal} = shutdown

      async function runHandlers() {
        for (const handler of beforeLeave) {
          if (signal.aborted) {
            return
          }

          try {
            await handler(group, signal)
          }
          catch (error) {
            if (!signal.aborted) {
              log.warn('Device cleanup before release failed: %s', error)
            }
          }
        }
      }

      let onAbort!: () => void
      const stopped = new Promise<void>(resolve => {
        onAbort = resolve
      })
      const listener = events.addAbortListener(signal, onAbort)

      // Shutdown can arrive after a connected leave has already started.
      return Promise.race([runHandlers(), stopped]).finally(() => listener[Symbol.dispose]())
    }

    function leaveMessage(group: OwnerMessage, reason: string) {
      return wireutil.envelope(new wire.LeaveGroupMessage(
        options.serial, group, reason, reason === 'device_absent' ? null : currentLeaseId
      ))
    }

    plugin.leave = function(reason, reservationId) {
      const managedUngroup = () => reason === 'ungroup_request' && currentLeaseId !== null
      if (managedUngroup()) {
        return Promise.reject(new grouputil.RequirementMismatchError('leaseId'))
      }
      if (leaving) {
        if (reservationId && currentGroup?.reservationId !== reservationId) {
          return Promise.reject(new grouputil.RequirementMismatchError('reservationId'))
        }
        return leaving
      }
      const joined = Promise.resolve(joining).catch(() => null)
      const operation = joined.then(() => plugin.get())
        .then(function(group) {
          if (managedUngroup()) {
            throw new grouputil.RequirementMismatchError('leaseId')
          }
          if (reservationId && group.reservationId !== reservationId) {
            throw new grouputil.RequirementMismatchError('reservationId')
          }
          plugin.emit('leaving', group)
          if (reason === 'device_absent' || shutdown.signal.aborted || !beforeLeave.length) {
            return group
          }

          // The device can go away before it is clean, and take this process with it. The session
          // is over all the same, and the next worker does the cleanup.
          saveFarewell(leaveMessage(group, reason))
          return runBeforeLeave(group).then(() => group)
        })
        .then(function(group) {
          const thawRotation = !restoreManagedRotation || !isManualUsage(currentUsage)
          log.important('No longer owned by "%s" (reason: %s)', group.email, reason)
          log.info('Unsubscribing from group channel "%s"', group.group)
          channels.unregister(group.group)
          sub.unsubscribe(group.group)
          push.send([wireutil.global, leaveMessage(group, reason)])
          saveFarewell(null)
          automationLease.clear()
          currentUsage = null
          currentLeaseId = null
          currentGroup = null
          if (options.screenReset) {
            service.pressKey('home')
          }
          // An owner who gets the device back goes on with the rotation as it is. Only the cleanup of
          // the next worker puts it back otherwise.
          if (reason !== 'device_absent' || !restarting || !rotationKept || !options.cleanup) {
            resetRotation(thawRotation)
          }
          service.releaseWakeLock().catch(function(err) {
            log.warn('Unable to release the wake lock: %s', err)
          })
          plugin.emit('leave', group)
          return group
        })
      const release = operation.finally(function() {
        if (leaving === release) {
          leaving = null
        }
      })
      leaving = release
      return release
    }

    plugin.on('join', function() {
      service.wake()
      service.acquireWakeLock().catch(function(err) {
        log.warn('Unable to acquire the wake lock: %s', err)
      })
    })

    router
      .on(wire.GroupMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        const identity = ident as unknown as Record<string, string | undefined>
        const capabilities = message.usage === 'adb' && message.owner.reservationId ?
          {...identity, [adbReservationCapability.name]: adbReservationCapability.version} :
          identity
        return Promise.resolve(grouputil.match(capabilities, message.requirements))
          .then(function() {
            return plugin.join(
              message.owner, message.timeout, message.usage, undefined, message.leaseId
            , message.usage === 'adb' ? message.owner.reservationId : null
            )
          })
          .then(function(owner) {
            push.send([
              channel
            , reply.okay(null, {owner})
            ])
          })
          .catch(function(err) {
            if (!(err instanceof grouputil.RequirementMismatchError ||
                err instanceof grouputil.AlreadyGroupedError)) {
              throw err
            }
            push.send([
              channel
            , reply.fail(err.message)
            ])
          })
          .catch(function() {
            push.send([channel, reply.fail('Device preparation failed')])
          })
      })
      .on(wire.AutomationLeaseMessage, async function(channel, message) {
        const reply = wireutil.reply(options.serial)

        async function runAction() {
          if (message.serial !== options.serial || currentLeaseId !== message.leaseId ||
              currentGroup?.email !== message.owner.email) {
            throw new Error('Stale automation lease')
          }
          if (message.action === 'renew') {
            return {expiresAt: automationLease.renew(
              message.owner.email, message.leaseId, message.timeout || 0
            )}
          }
          if (message.action === 'release') {
            automationLease.clear()
            await plugin.leave('automation_release', currentGroup.reservationId)
            return null
          }
          throw new Error('Invalid automation lease action')
        }

        try {
          push.send([channel, reply.okay(null, await runAction())])
        }
        catch (error) {
          push.send([channel, reply.fail((error as Error).message)])
        }
      })
      .on(wire.AutoGroupMessage, function(channel, message) {
        // A restore after a reboot carries the usage and timeout of the reservation it replays
        return plugin.join(
          message.owner
        , message.timeout || null
        , message.usage || null
        , message.identifier
        )
          .then(function() {
            plugin.emit('autojoin', message.identifier, true)
          })
          .catch(function(error) {
            if (!(error instanceof grouputil.AlreadyGroupedError)) {
              log.warn('Device preparation for autojoin failed: %s', error)
            }
            plugin.emit('autojoin', message.identifier, false)
          })
      })
      .on(wire.UngroupMessage, function(channel, message) {
        var reply = wireutil.reply(options.serial)
        return Promise.resolve(grouputil.match(
          ident as unknown as Record<string, string | undefined>
        , message.requirements
        ))
          .then(function() {
            return plugin.leave('ungroup_request', message.reservationId)
          })
          .then(function() {
            push.send([
              channel
            , reply.okay()
            ])
          })
          .catch(function(err) {
            if (!(err instanceof grouputil.NoGroupError ||
                err instanceof grouputil.RequirementMismatchError)) {
              throw err
            }
            push.send([
              channel
            , reply.fail(err.message)
            ])
          })
          .catch(function(error) {
            log.warn('Device cleanup failed: %s', error)
            push.send([channel, reply.fail('Device cleanup failed')])
          })
      })

    channels.on('timeout', function(channel) {
      const owner = currentGroup
      if (owner && channel === owner.group) {
        plugin.leave('automatic_timeout', owner.reservationId).catch(error => {
          log.error('Device release after timeout failed: %s', error)
          // The timeout already unregistered this channel. Retry if releasing
          // the reservation failed before its owner was cleared.
          if (currentGroup === owner && !stopping) {
            channels.register(channel, {timeout: 5000, alias: solo.channel})
          }
        })
      }
    })

    lifecycle.observe(async function() {
      stopping = true
      // Before the owner leaves, or the device looks free until this process has ended
      restarting = await announceStop()
      shutdown.abort(new Error('Device worker is stopping'))
      return plugin.leave('device_absent')
        .catch(function(err) {
          if (!(err instanceof grouputil.RequirementMismatchError)) {
            throw err
          }
          // A concurrent leave from a stale reservation may finish without releasing the owner.
          return plugin.leave('device_absent')
        })
        .catch(function(err) {
          if (!(err instanceof grouputil.NoGroupError)) {
            throw err
          }
        })
        // Or the device would stay locked. Limited, as an unplugged device never takes the rotation.
        .finally(() => untilAborted(
          service.waitForRotation(), AbortSignal.timeout(rotationTimeoutMs)
        )
          .catch(error => {
            log.warn('Stopping before the rotation is unlocked: %s', error)
          }))
    })

    return plugin
  })
