import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import sinon from 'sinon'
import plugin, {FoldablePosture} from '../../lib/units/device/plugins/foldable-posture.js'
import groupPlugin from '../../lib/units/device/plugins/group.js'
import type {FoldablePostureMode} from '../../lib/types/android-display.js'
import type {GroupPlugin} from '../../lib/types/device-plugins.js'
import lifecycle from '../../lib/util/lifecycle.js'
import wire from '../../lib/wire/index.js'

const manualOwner = 'operator@example.test'
const reservation = 'current-reservation'
const names = ['CLOSED', 'TENT', 'HALF_OPENED', 'OPENED', 'CONCURRENT_INNER', 'CONCURRENT_OUTER']
const postureMarkerPath = '/data/local/tmp/stf-fold4-posture-v1'
const rotationMarkerPath = '/data/local/tmp/stf-foldable-rotation-v1'

function fakeDevice() {
  const commands: string[][] = []
  const hardware = {
    marker: null as string | null
    , rotationMarker: null as string | null
    , override: null as number | null
    , base: 3
    , committed: 3
    , refuseReset: false
    , rotationMode: 'free'
    , fixedRotation: 'default'
    , confirmOverride: true
    , stateNames: names
    , resources: {folded: '', unfolded: ''}
    , beforeOverride: () => Promise.resolve()
    , beforePrintStates: () => {}
    , beforeDump: (_signal?: AbortSignal): void | Promise<void> => {}
    , beforeRotationWrite: (_args: string[], _signal?: AbortSignal): void | Promise<void> => {}
  }
  const record = (id: number) =>
    `DeviceState{identifier=${id}, name='${names[id]}', app_accessible=true}`
  const shell = async(args: string[], signal?: AbortSignal) => {
    signal?.throwIfAborted()
    commands.push(args)
    if (args[0] === 'wm') {
      assert.ok(args[1] === 'user-rotation' || args[1] === 'fixed-to-user-rotation')
      const setting = args[1] === 'user-rotation' ? 'rotationMode' : 'fixedRotation'
      if (args.length === 2) {
        return `${hardware[setting]}\n`
      }
      await hardware.beforeRotationWrite(args, signal)
      hardware[setting] = args.slice(2).join(' ')
      return ''
    }
    if (args[0] === 'sh') {
      const marker = args[4]?.includes('foldable-rotation') ? 'rotationMarker' : 'marker'
      if (args.length === 6) {
        hardware[marker] = args[5]!
        return ''
      }
      const contents = hardware[marker]
      return contents === null ? 'absent' : `present:${contents}:read`
    }
    if (args[0] === 'rm') {
      const marker = args[2]?.includes('foldable-rotation') ? 'rotationMarker' : 'marker'
      hardware[marker] = null
      return ''
    }
    if (args[0] === 'dumpsys') {
      await hardware.beforeDump(signal)
      const base = `mBaseState=Optional[${record(hardware.base)}]`
      const override = hardware.override === null ? 'Optional.empty' :
        `Optional[${record(hardware.override)}]`
      return `  ${base}\n  mOverrideState=${override}\n`
    }
    if (args[0] === 'cmd' && args[1] === 'overlay') {
      assert.deepEqual(args.slice(0, 4), ['cmd', 'overlay', 'lookup', 'android'])
      return args[4] === 'android:array/config_foldedDeviceStates' ?
        hardware.resources.folded : hardware.resources.unfolded
    }
    assert.deepEqual(args.slice(0, 2), ['cmd', 'device_state'])
    switch (args[2]) {
    case 'print-states':
      hardware.beforePrintStates()
      return hardware.stateNames
        .map((name, id) => `DeviceState{identifier=${id}, name='${name}', ...},`)
        .join('\n')
    case 'print-state':
      return `${hardware.committed}\n`
    case 'state':
      if (args[3] === 'reset') {
        if (!hardware.refuseReset) {
          hardware.override = null
          hardware.committed = hardware.base
        }
      }
      else {
        assert.notEqual(hardware.marker, null, 'mark ownership before mutating Android')
        await hardware.beforeOverride()
        hardware.override = Number(args[3])
        if (hardware.confirmOverride) {
          hardware.committed = hardware.override
        }
      }
      return ''
    default:
      throw new Error('Unexpected test ADB command')
    }
  }

  let leaving = false
  const releaseOwner = () => {
    leaving = true
  }
  const errors: unknown[] = []
  const changes: Array<FoldablePostureMode | null> = []
  const posture = new FoldablePosture(shell, (email, id) =>
    email === manualOwner && id === reservation && !leaving, error => errors.push(error))
  posture.on('change', mode => changes.push(mode))
  const set = (mode: FoldablePostureMode) => posture.set(mode, manualOwner, reservation)
  const overrideCommands = () => commands.filter(args => args[2] === 'state').map(args => args[3])
  return {commands, hardware, changes, errors, posture, set, releaseOwner, overrideCommands, shell}
}

async function attachFoldableGroup(
  shell: ReturnType<typeof fakeDevice>['shell'], record: {cleaned: boolean} | null = null
) {
  const options = {serial: 'foldable', groupTimeout: 1000}
  const router = {on: () => router}
  const adb = {client: {getDevice: () => ({
    shell: async(args: string[], {signal}: {signal: AbortSignal}) =>
      Readable.from([Buffer.from(await shell(args, signal))])
  })}}
  const observe = sinon.stub(lifecycle, 'observe')
  try {
    const group = groupPlugin.invoke(options, {channel: 'solo'}, {}, {
      wake() {}, async acquireWakeLock() {}, async releaseWakeLock() {}
      , async waitForRotation() {}
    }, router, {send() {}}, {
      subscribe() {}, unsubscribe() {}
    }, Object.assign(new EventEmitter(), {register() {}, unregister() {}}), {
      admit: () => true, settle() {}
    }) as GroupPlugin
    const posture = await plugin.invoke(options, adb, group, {record}) as FoldablePosture
    return {group, posture}
  }
  finally {
    observe.restore()
  }
}

describe('Android foldable provider posture', function() {
  it('uses the tested commands and verifies sensor control on leave', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    assert.deepEqual(await f.set('folded'), {previous: 3, committed: 0})
    assert.equal(f.hardware.marker, '0')
    assert.deepEqual(await f.set('unfolded'), {previous: 0, committed: 3})
    assert.equal(f.hardware.marker, '3')
    f.releaseOwner()
    await f.posture.release()
    assert.deepEqual(f.overrideCommands(), ['0', '3', 'reset'])
    assert.deepEqual(f.changes, ['sensor', 'folded', 'unfolded', 'sensor'])
    assert.equal(f.hardware.override, null)
    assert.equal(f.hardware.marker, null)
  })

  it('reports the committed state, including intermediate hinge positions', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.set('folded')
    assert.deepEqual(await f.set('sensor'), {previous: 0, committed: 3})
    f.hardware.base = f.hardware.committed = 2
    assert.deepEqual(await f.set('sensor'), {previous: 2, committed: 2})
  })

  it('holds a manual angle and restores the previous lock on release', async function() {
    const f = fakeDevice()
    f.hardware.rotationMode = 'lock 3'
    await f.posture.initialize()
    await f.posture.rotate(0, manualOwner, reservation)
    assert.equal(f.hardware.rotationMode, 'lock 0')
    await f.posture.rotate(90, manualOwner, reservation)
    assert.equal(f.hardware.rotationMode, 'lock 1')
    assert.equal(f.hardware.fixedRotation, 'enabled')
    f.releaseOwner()
    await f.posture.release()
    assert.equal(f.hardware.rotationMode, 'lock 3')
    assert.equal(f.hardware.fixedRotation, 'default')
  })

  it('preserves a rotation preference changed outside STF during the session', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    assert.equal(f.hardware.rotationMode, 'lock 1')
    f.hardware.rotationMode = 'lock 2'
    f.hardware.fixedRotation = 'disabled'
    f.releaseOwner()
    await f.posture.release()
    assert.equal(f.hardware.rotationMode, 'lock 2')
    assert.equal(f.hardware.fixedRotation, 'disabled')
    assert.equal(f.hardware.rotationMarker, null)
    await assert.rejects(f.posture.rotate(0, manualOwner, reservation), /manual reservation/)
  })

  it('restores the original rotation after a failed second command', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    f.hardware.beforeRotationWrite = args => {
      if (args.join(' ') === 'wm user-rotation lock 2') {
        throw new Error('ADB transport closed')
      }
    }
    await assert.rejects(f.posture.rotate(180, manualOwner, reservation), /ADB transport closed/)
    assert.equal(f.hardware.rotationMode, 'lock 1')
    await f.posture.release()
    assert.equal(f.hardware.rotationMode, 'free')
    assert.equal(f.hardware.fixedRotation, 'default')
    assert.equal(f.hardware.rotationMarker, null)
  })

  it('recovers an STF rotation after restarting the worker', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    assert.notEqual(f.hardware.rotationMarker, null)

    const restarted = new FoldablePosture(f.shell, () => true, error => f.errors.push(error))
    await restarted.initialize()
    assert.equal(restarted.mode, 'sensor')
    assert.equal(f.hardware.rotationMode, 'free')
    assert.equal(f.hardware.fixedRotation, 'default')
    assert.equal(f.hardware.rotationMarker, null)
  })

  it('recovers saved rotation when startup cannot detect foldable states', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    assert.equal(f.hardware.marker, null)
    assert.notEqual(f.hardware.rotationMarker, null)
    const timeout = new DOMException('ADB command timed out', 'TimeoutError')
    let attempts = 0
    f.hardware.beforePrintStates = () => {
      attempts++
      throw timeout
    }

    const restarted = new FoldablePosture(f.shell, () => true, error => f.errors.push(error))
    await restarted.initialize()
    assert.equal(attempts, 2)
    assert.equal(restarted.supported, false)
    assert.deepEqual(f.errors, [timeout])
    assert.equal(f.hardware.rotationMode, 'free')
    assert.equal(f.hardware.fixedRotation, 'default')
    assert.equal(f.hardware.rotationMarker, null)
  })

  for (const [kind, contents] of [
    ['malformed JSON', '{garbage']
    , ['an invalid policy', '{"rotation":null,"fixed":"enabled"}']
    , ['an oversized value', ' '.repeat(513)]
    , ['the absence sentinel', 'absent']
  ] as const) {
    it(`keeps hinge control available with ${kind} in the rotation marker`, async function() {
      const f = fakeDevice()
      f.hardware.marker = '0'
      f.hardware.override = f.hardware.committed = 0
      f.hardware.rotationMarker = contents
      f.hardware.rotationMode = 'lock 2'
      f.hardware.fixedRotation = 'enabled'

      await f.posture.initialize()
      await f.posture.prepare(new AbortController().signal)
      assert.equal(f.posture.mode, 'sensor')
      assert.equal(f.hardware.marker, null)
      assert.deepEqual(f.overrideCommands(), ['reset'])
      assert.equal(f.errors.length, 1)
      assert.ok(f.errors[0] instanceof Error)
      assert.ok(f.errors[0].message.includes(rotationMarkerPath))
      await assert.rejects(f.posture.rotate(90, manualOwner, reservation), f.errors[0])

      await f.set('folded')
      f.releaseOwner()
      await f.posture.release()
      assert.deepEqual(f.overrideCommands(), ['reset', '0', 'reset'])
      assert.equal(f.hardware.rotationMarker, contents)
      assert.equal(f.hardware.rotationMode, 'lock 2')
      assert.equal(f.hardware.fixedRotation, 'enabled')
      assert.ok(!f.commands.some(args => args[0] === 'wm'))
    })
  }

  it('surfaces rotation marker read failures separately from a corrupt marker', async function() {
    const f = fakeDevice()
    const disconnected = new Error('ADB transport closed')
    for (const readFailure of [disconnected, 'present:']) {
      const errors: unknown[] = []
      const posture = new FoldablePosture(async(args, signal) => {
        if (args[4] === rotationMarkerPath) {
          if (readFailure instanceof Error) {
            throw readFailure
          }
          return readFailure
        }
        return f.shell(args, signal)
      }, () => true, error => errors.push(error))
      const expected = readFailure === disconnected ? disconnected : {
        message: `Unable to read the STF foldable recovery marker at ${rotationMarkerPath}`
      }
      await assert.rejects(posture.initialize(), expected)
      assert.deepEqual(errors, [])
    }
  })

  it('retries verified rotation cleanup before the next manual reservation', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    const marker = f.hardware.rotationMarker
    assert.notEqual(marker, null)
    f.releaseOwner()

    f.hardware.beforeRotationWrite = args => {
      if (args.join(' ') === 'wm user-rotation free') {
        throw new Error('ADB transport closed')
      }
    }
    await assert.rejects(f.posture.release(), /ADB transport closed/)
    assert.equal(f.hardware.rotationMarker, marker)
    assert.equal(f.hardware.rotationMode, 'lock 1')

    f.hardware.beforeRotationWrite = () => {}
    await f.posture.prepare(new AbortController().signal)
    assert.equal(f.hardware.rotationMarker, null)
    assert.equal(f.hardware.rotationMode, 'free')
    assert.equal(f.hardware.fixedRotation, 'default')
  })

  it('restores state left by a manual owner before granting an automation lease', async function() {
    const f = fakeDevice()
    const {group, posture} = await attachFoldableGroup(f.shell)
    const owner = new wire.OwnerMessage(manualOwner, 'Operator', 'manual')
    const runner = new wire.OwnerMessage('runner@example.test', 'Runner', 'automation')
    const manual = await group.join(owner)
    await posture.set('folded', manual.email, manual.reservationId!)
    await posture.rotate(90, manual.email, manual.reservationId!)
    const fail = () => {
      throw new Error('ADB transport closed')
    }
    f.hardware.beforeDump = fail
    f.hardware.beforeRotationWrite = fail

    await group.leave('ungroup_request', manual.reservationId)
    assert.equal(f.hardware.override, 0)
    assert.equal(f.hardware.rotationMode, 'lock 1')
    await assert.rejects(group.join(runner, 10000, 'automation', 'job', 'lease'),
      /Unable to confirm Follow hinge/)
    await assert.rejects(group.get())

    f.hardware.beforeDump = () => {}
    f.hardware.beforeRotationWrite = () => {}
    group.once('join', () => {
      assert.equal(f.hardware.override, null)
      assert.equal(f.hardware.marker, null)
      assert.equal(f.hardware.rotationMode, 'free')
      assert.equal(f.hardware.fixedRotation, 'default')
      assert.equal(f.hardware.rotationMarker, null)
    })
    const lease = await group.join(runner, 10000, 'automation', 'job', 'lease')
    await group.leave('automation_release', lease.reservationId)

    const commands = f.commands.length
    const next = await group.join(runner, 10000, 'automation', 'job', 'next')
    await group.leave('automation_release', next.reservationId)
    assert.equal(f.commands.length, commands, 'automation does not probe a clean device')
  })

  it('recovers a rotation marker before automation without probing hinge', async function() {
    const f = fakeDevice()
    const {group, posture} = await attachFoldableGroup(f.shell)
    const owner = new wire.OwnerMessage(manualOwner, 'Operator', 'manual')
    const runner = new wire.OwnerMessage('runner@example.test', 'Runner', 'automation')
    const manual = await group.join(owner)
    await posture.rotate(90, manual.email, manual.reservationId!)
    f.hardware.beforeRotationWrite = () => {
      throw new Error('ADB transport closed')
    }

    await group.leave('ungroup_request', manual.reservationId)
    assert.equal(f.hardware.marker, null)
    assert.notEqual(f.hardware.rotationMarker, null)
    f.hardware.beforeRotationWrite = () => {}
    const commands = f.commands.length
    const lease = await group.join(runner, 10000, 'automation', 'job', 'lease')
    assert.equal(f.hardware.rotationMarker, null)
    assert.equal(f.hardware.rotationMode, 'free')
    assert.equal(f.hardware.fixedRotation, 'default')
    assert.ok(!f.commands.slice(commands).some(args => args[0] === 'dumpsys'))
    await group.leave('automation_release', lease.reservationId)
  })

  it('restores rotation on release even if hinge cleanup fails', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    await f.set('folded')
    f.hardware.refuseReset = true
    f.releaseOwner()

    await assert.rejects(f.posture.release(), /sensor restoration could not be verified/)
    assert.equal(f.hardware.marker, '0')
    assert.equal(f.hardware.rotationMarker, null)
    assert.equal(f.hardware.rotationMode, 'free')
    assert.equal(f.hardware.fixedRotation, 'default')
  })

  it('keeps the rotation marker when shutdown interrupts release', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    const marker = f.hardware.rotationMarker
    f.releaseOwner()
    const shutdown = new AbortController()
    let enteredRestore!: () => void
    const entered = new Promise<void>(resolve => {
      enteredRestore = resolve
    })
    f.hardware.beforeRotationWrite = (_args, signal) => new Promise<void>((_resolve, reject) => {
      assert.equal(signal, shutdown.signal)
      signal.addEventListener('abort', () => reject(signal.reason), {once: true})
      enteredRestore()
    })

    const releasing = assert.rejects(f.posture.release(shutdown.signal), {name: 'AbortError'})
    await entered
    shutdown.abort()
    await releasing
    assert.equal(f.hardware.rotationMarker, marker)
    assert.equal(f.hardware.rotationMode, 'lock 1')
    assert.equal(f.hardware.fixedRotation, 'enabled')
  })

  it('preserves an external angle after a confirmed STF change', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.posture.rotate(90, manualOwner, reservation)
    await f.posture.rotate(180, manualOwner, reservation)
    f.hardware.rotationMode = 'lock 1'
    await f.posture.release()
    assert.equal(f.hardware.rotationMode, 'lock 1', 'the earlier STF lock was superseded')
    assert.equal(f.hardware.fixedRotation, 'default')
    assert.equal(f.hardware.rotationMarker, null)
  })

  it('cleans up an override Android accepted but never committed', async function() {
    const f = fakeDevice()
    f.hardware.confirmOverride = false
    await f.posture.initialize()
    await assert.rejects(f.set('folded'), /did not confirm/)
    assert.equal(f.posture.mode, 'sensor')
    assert.equal(f.hardware.marker, null)
    assert.deepEqual(f.overrideCommands(), ['0', 'reset'])
  })

  it('retains the marker on failed restoration and permits a retry', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await f.set('folded')
    f.hardware.refuseReset = true
    f.releaseOwner()
    await assert.rejects(f.posture.release(), /sensor restoration could not be verified/)
    assert.equal(f.hardware.override, 0)
    assert.equal(f.hardware.marker, '0')
    assert.equal(f.posture.mode, null)
    assert.deepEqual(f.overrideCommands(), ['0', 'reset', 'reset'])

    f.hardware.refuseReset = false
    await f.posture.release()
    assert.equal(f.hardware.marker, null)
    assert.equal(f.posture.mode, 'sensor')
  })

  it('waits for an in-flight override before restoring sensor control', async function() {
    let finishOverride!: () => void
      , entered!: () => void
    const ready = new Promise<void>(resolve => {
      finishOverride = resolve
    })
    const begun = new Promise<void>(resolve => {
      entered = resolve
    })
    const f = fakeDevice()
    f.hardware.beforeOverride = () => {
      entered()
      return ready
    }
    await f.posture.initialize()
    const applying = f.set('folded')
    await begun
    await assert.rejects(f.set('unfolded'), /already in progress/)
    f.releaseOwner()
    const leaving = f.posture.release()
    await assert.rejects(f.set('unfolded'), /manual reservation/)
    assert.deepEqual(f.overrideCommands(), ['0'])
    finishOverride()
    await Promise.all([applying, leaving])
    assert.deepEqual(f.overrideCommands(), ['0', 'reset'])
    assert.equal(f.posture.mode, 'sensor')
  })

  it('rejects a wrong user or stale reservation without sending any mutation', async function() {
    const f = fakeDevice()
    await f.posture.initialize()
    await assert.rejects(f.posture.set('folded', 'other-user', reservation), /manual reservation/)
    await assert.rejects(f.posture.set('folded', manualOwner, 'stale'), /manual reservation/)
    assert.deepEqual(f.overrideCommands(), [])
  })

  it('recovers only an override matching the STF marker on startup', async function() {
    const f = fakeDevice()
    f.hardware.marker = '0'
    f.hardware.override = 0
    f.hardware.committed = 0
    await f.posture.initialize()
    assert.deepEqual(f.overrideCommands(), ['reset'])
    assert.equal(f.hardware.marker, null)
    assert.equal(f.posture.mode, 'sensor')

    const external = fakeDevice()
    external.hardware.marker = '3'
    external.hardware.override = 0
    external.hardware.committed = 0
    await assert.rejects(external.posture.initialize(), /sensor restoration could not be verified/)
    assert.deepEqual(external.overrideCommands(), [])
    assert.equal(external.hardware.override, 0)
    assert.equal(external.posture.mode, null)
  })

  it('leaves a preexisting unmarked override untouched', async function() {
    const f = fakeDevice()
    f.hardware.override = 0
    f.hardware.committed = 0
    await f.posture.initialize()
    await f.posture.release()
    assert.equal(f.posture.mode, null)
    assert.deepEqual(f.overrideCommands(), [])
    assert.equal(f.hardware.override, 0)
  })

  for (const contents of ['', '\n', ' \n ']) {
    it(`treats an empty posture marker ${JSON.stringify(contents)} as absent`, async function() {
      const f = fakeDevice()
      f.hardware.marker = contents
      await f.posture.initialize()
      assert.equal(f.posture.mode, 'sensor')
      assert.equal(f.hardware.marker, null)
      assert.deepEqual(f.overrideCommands(), [])
      assert.deepEqual(f.errors, [])

      await f.set('folded')
      assert.equal(f.hardware.marker, '0')
    })
  }

  for (const [kind, contents] of [
    ['garbage', 'not-a-state']
    , ['a duplicate identifier', '0,0']
    , ['an oversized value', '0'.repeat(513)]
  ] as const) {
    it(`reports ${kind} in the posture marker without crashing the worker`, async function() {
      const f = fakeDevice()
      f.hardware.marker = contents
      await f.posture.initialize()
      assert.equal(f.posture.supported, true)
      assert.equal(f.posture.mode, 'sensor')
      assert.deepEqual(f.overrideCommands(), [])
      assert.equal(f.errors.length, 1)
      assert.ok(f.errors[0] instanceof Error)
      assert.equal(f.errors[0].message, 'Invalid STF foldable posture marker at ' +
        `${postureMarkerPath}: ${contents.length > 512 ? 'file is too long' :
          'invalid state identifiers'}`)

      // A verified marker replaces the invalid one.
      await f.set('folded')
      assert.equal(f.hardware.marker, '0')
      f.releaseOwner()
      await f.posture.release()
      assert.equal(f.hardware.marker, null)
      assert.deepEqual(f.overrideCommands(), ['0', 'reset'])
    })
  }

  it('leaves an override in place when the posture marker is empty', async function() {
    const f = fakeDevice()
    f.hardware.marker = ''
    f.hardware.override = f.hardware.committed = 0
    await f.posture.initialize()
    await f.posture.prepare(new AbortController().signal)
    assert.equal(f.posture.mode, null)
    assert.deepEqual(f.overrideCommands(), [])
    assert.equal(f.hardware.override, 0)
    assert.equal(f.hardware.marker, null)
  })

  it('reports unknown state identifiers in the posture marker without crashing', async function() {
    const f = fakeDevice()
    f.hardware.marker = '99'
    await f.posture.initialize()
    assert.equal(f.posture.mode, 'sensor')
    assert.deepEqual(f.overrideCommands(), [])
    assert.equal(f.hardware.marker, '99')
    assert.equal(f.errors.length, 1)
    assert.ok(String(f.errors[0]).includes(postureMarkerPath))

    await f.set('folded')
    assert.equal(f.hardware.marker, '0')
  })

  it('leaves an override in place when the posture marker has unknown states', async function() {
    const f = fakeDevice()
    f.hardware.marker = '0,99'
    f.hardware.override = f.hardware.committed = 0
    await f.posture.initialize()
    await f.posture.prepare(new AbortController().signal)
    assert.equal(f.posture.mode, null)
    assert.deepEqual(f.overrideCommands(), [])
    assert.equal(f.hardware.override, 0)
    assert.equal(f.hardware.marker, '0,99')
    assert.ok(String(f.errors[0]).includes(postureMarkerPath))
  })

  it('leaves an override in place when the posture marker is invalid', async function() {
    const f = fakeDevice()
    f.hardware.marker = 'corrupt'
    f.hardware.override = f.hardware.committed = 0
    await f.posture.initialize()
    await f.posture.prepare(new AbortController().signal)
    assert.equal(f.posture.mode, null)
    assert.deepEqual(f.overrideCommands(), [])
    assert.equal(f.hardware.override, 0)
    assert.equal(f.hardware.marker, 'corrupt')
    assert.ok(String(f.errors[0]).includes(postureMarkerPath))
  })

  it('uses the platform state identifiers instead of a model-specific mapping', async function() {
    const f = fakeDevice()
    f.hardware.stateNames = ['DEFAULT', 'TENT', 'FOLDED_CUSTOM', 'HALF_OPENED', 'OPEN_CUSTOM']
    f.hardware.resources = {folded: '2\n', unfolded: '4\n'}
    f.hardware.base = f.hardware.committed = 4
    await f.posture.initialize()
    assert.deepEqual(await f.set('folded'), {previous: 4, committed: 2})
    assert.equal(f.hardware.marker, '2')
    assert.deepEqual(await f.set('unfolded'), {previous: 2, committed: 4})
    await f.posture.release()
    assert.deepEqual(f.overrideCommands(), ['2', '4', 'reset'])
  })

  it('does not force an ambiguous firmware mapping', async function() {
    const f = fakeDevice()
    f.hardware.stateNames = ['CLOSED', 'TENT', 'OPENED', 'OPENED']
    await f.posture.initialize()
    await assert.rejects(f.set('folded'), /unavailable/)
    const before = f.commands.length
    await f.posture.prepare(new AbortController().signal)
    assert.equal(f.commands.length, before)
    assert.deepEqual(f.overrideCommands(), [])
  })

  it('rechecks and restores sensor mode before a fresh manual reservation', async function() {
    const f = fakeDevice()
    const {signal} = new AbortController()
    await f.posture.initialize()
    const probes = () => f.commands.filter(args => args[0] === 'dumpsys').length
    const before = probes()
    await f.posture.prepare(signal)
    assert.equal(probes(), before + 1)
    assert.deepEqual(f.overrideCommands(), [])

    await f.set('folded')
    f.releaseOwner()
    await f.posture.prepare(signal)
    assert.equal(f.posture.mode, 'sensor')
    assert.deepEqual(f.overrideCommands(), ['0', 'reset'])
    assert.equal(f.hardware.marker, null)
  })

  it('grants a manual reservation while preserving an external override', async function() {
    const f = fakeDevice()
    f.hardware.override = f.hardware.committed = 4
    const {group, posture} = await attachFoldableGroup(f.shell)
    const owner = new wire.OwnerMessage(manualOwner, 'Operator', 'manual')
    const manual = await group.join(owner)
    assert.equal(group.isManualOwner(manual.email, manual.reservationId!), true)
    assert.equal(posture.mode, null)
    await assert.rejects(posture.set('folded', manual.email, manual.reservationId!), /unavailable/)
    await assert.rejects(posture.rotate(90, manual.email, manual.reservationId!), /external/)
    await group.leave('ungroup_request', manual.reservationId)
    assert.deepEqual(f.overrideCommands(), [])
    assert.equal(f.hardware.override, 4)
    assert.equal(f.hardware.rotationMarker, null)
    assert.ok(!f.commands.some(args => args[0] === 'wm'))

    f.hardware.override = null
    f.hardware.committed = f.hardware.base
    const next = await group.join(owner)
    assert.equal(posture.mode, 'sensor')
    await group.leave('ungroup_request', next.reservationId)
    assert.deepEqual(f.overrideCommands(), [])
  })

  it('retries a timed-out capability probe and still initializes the foldable', async function() {
    const f = fakeDevice()
    let attempts = 0
    f.hardware.beforePrintStates = () => {
      if (++attempts === 1) {
        throw new DOMException('ADB command timed out', 'TimeoutError')
      }
    }

    await f.posture.initialize()
    assert.equal(attempts, 2)
    assert.equal(f.posture.supported, true)
    assert.equal(f.posture.mode, 'sensor')
    assert.deepEqual(f.errors, [])
  })

  it('retries startup marker reads without retrying verification reads', async function() {
    const f = fakeDevice()
    const attempts = new Map<string, number>()
    const posture = new FoldablePosture(async(args, signal, timeoutMs) => {
      const path = args[4]
      if (args[0] === 'sh' && path && timeoutMs) {
        assert.equal(timeoutMs, 2000)
        const count = (attempts.get(path) ?? 0) + 1
        attempts.set(path, count)
        if (count === 1) {
          throw new DOMException('ADB command timed out', 'TimeoutError')
        }
      }
      return f.shell(args, signal)
    }, () => true, error => f.errors.push(error))
    f.hardware.marker = '0'
    f.hardware.override = f.hardware.committed = 0

    await posture.initialize()
    assert.equal(posture.mode, 'sensor')
    assert.deepEqual(f.overrideCommands(), ['reset'])
    assert.equal(f.hardware.marker, null)
    assert.deepEqual([...attempts.values()], [2, 2])
    assert.deepEqual(f.errors, [])
  })

  it('keeps the worker available after both capability probes time out', async function() {
    const f = fakeDevice()
    const timeout = new DOMException('ADB command timed out', 'TimeoutError')
    let attempts = 0
    f.hardware.beforePrintStates = () => {
      attempts++
      throw timeout
    }

    await f.posture.initialize()
    assert.equal(attempts, 2)
    assert.equal(f.posture.supported, false)
    assert.equal(f.posture.mode, null)
    assert.deepEqual(f.errors, [timeout])
    assert.ok(!f.commands.some(args => args[0] === 'dumpsys'))
  })

  it('retains detected support when state probes time out and retries before a manual reservation',
    async function() {
      const f = fakeDevice()
      const timeout = new DOMException('ADB command timed out', 'TimeoutError')
      let attempts = 0
      f.hardware.beforeDump = () => {
        if (++attempts <= 3) {
          throw timeout
        }
      }

      await f.posture.initialize()
      assert.equal(attempts, 2)
      assert.equal(f.posture.supported, true)
      assert.equal(f.posture.mode, null)
      assert.deepEqual(f.errors, [timeout])

      await f.posture.prepare(new AbortController().signal)
      assert.equal(attempts, 4)
      assert.equal(f.posture.mode, 'sensor')
      assert.deepEqual(f.errors, [timeout])
      assert.deepEqual(f.overrideCommands(), [])
    })

  it('withdraws posture until the hinge can be verified again after the recovery deadline',
    async function() {
      const f = fakeDevice()
      await f.posture.initialize()
      await f.set('folded')
      const deadline = new AbortController()
      const timeout = sinon.stub(AbortSignal, 'timeout').callThrough()
      timeout.withArgs(4500).returns(deadline.signal)
      let readStarted!: () => void
      const entered = new Promise<void>(resolve => {
        readStarted = resolve
      })
      f.hardware.beforeDump = signal => new Promise<void>((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), {once: true})
        readStarted()
      })

      try {
        const recovering = f.set('sensor')
        const rejected = assert.rejects(recovering, /sensor restoration could not be verified/)
        await entered
        deadline.abort(new DOMException('Operation deadline reached', 'TimeoutError'))
        await rejected
        assert.equal(f.posture.mode, null)
        assert.equal(f.hardware.marker, '0')
        assert.deepEqual(f.overrideCommands(), ['0'])
      }
      finally {
        timeout.restore()
      }
    })

  it('cancels the preparation probe on shutdown, including a timeout reason', async function() {
    const f = fakeDevice()
    const shutdown = new AbortController()
    await f.posture.initialize()
    let readStarted!: () => void
    const entered = new Promise<void>(resolve => {
      readStarted = resolve
    })
    let attempts = 0
    f.hardware.beforeDump = signal => new Promise<void>((_resolve, reject) => {
      attempts++
      signal!.addEventListener('abort', () => reject(signal!.reason), {once: true})
      readStarted()
    })
    const preparation = f.posture.prepare(shutdown.signal)
    const preparing = assert.rejects(preparation, /Unable to confirm Follow hinge/)
    await entered
    const timeout = new DOMException('Operation deadline reached', 'TimeoutError')
    shutdown.abort(timeout)
    await preparing
    assert.equal(attempts, 1)
    assert.deepEqual(f.errors, [timeout])
    assert.deepEqual(f.overrideCommands(), [])
    assert.equal(f.posture.mode, null)
  })

  it('waits for a physical fold already in progress at worker startup', async function() {
    const f = fakeDevice()
    let snapshots = 0
    f.hardware.base = 0
    f.hardware.beforeDump = () => {
      if (++snapshots === 2) {
        f.hardware.committed = f.hardware.base
      }
    }
    await f.posture.initialize()
    assert.equal(f.posture.mode, 'sensor')
    assert.equal(snapshots, 2)
    assert.deepEqual(f.overrideCommands(), [])
  })

  describe('after a worker that ended in a session', function() {
    // Folded and turned by the owner
    async function cutOff() {
      const f = fakeDevice()
      await f.posture.initialize()
      await f.set('folded')
      await f.posture.rotate(90, manualOwner, reservation)
      f.commands.length = 0
      const expectKept = () => {
        assert.deepEqual(f.overrideCommands(), [])
        assert.equal(f.hardware.override, 0)
        assert.equal(f.hardware.rotationMode, 'lock 1')
        assert.equal(f.hardware.fixedRotation, 'enabled')
      }
      const expectBack = () => {
        assert.equal(f.hardware.override, null)
        assert.equal(f.hardware.marker, null)
        assert.equal(f.hardware.rotationMode, 'free')
        assert.equal(f.hardware.fixedRotation, 'default')
        assert.equal(f.hardware.rotationMarker, null)
      }
      return {...f, expectKept, expectBack}
    }
    const owner = new wire.OwnerMessage(manualOwner, 'Operator', 'local')

    it('goes on with the posture and rotation when the owner gets the device back', async() => {
      const f = await cutOff()
      const {group, posture} = await attachFoldableGroup(f.shell, {cleaned: false})
      f.expectKept()
      assert.equal(posture.mode, 'folded')
      await group.join(owner, null, null, '')
      f.expectKept()
      const {reservationId} = await group.get()
      await posture.set('unfolded', manualOwner, reservationId!)
      assert.equal(f.hardware.override, 3)
      await group.leave('ungroup_request')
      f.expectBack()
      // The next session starts from the sensors, also if it is given back as well
      f.hardware.rotationMode = 'lock 2'
      await group.join(owner, null, null, '')
      assert.equal(posture.mode, 'sensor')
      assert.equal(f.hardware.rotationMode, 'lock 2')
    })

    it('puts both back in the cleanup when nobody gets the device back', async() => {
      const f = await cutOff()
      const {group, posture} = await attachFoldableGroup(f.shell, {cleaned: false})
      f.expectKept()
      await group.restoreRotation()
      f.expectBack()
      assert.equal(posture.mode, 'sensor')
    })

    it('puts both back at once when no session can be given back', async() => {
      for (const record of [null, {cleaned: true}]) {
        const f = await cutOff()
        await attachFoldableGroup(f.shell, record)
        f.expectBack()
      }
    })

    it('checks the sensors again for the owner if that failed at the start', async() => {
      const f = fakeDevice()
      await f.posture.initialize()
      await f.posture.rotate(90, manualOwner, reservation)
      f.hardware.beforeDump = () => {
        throw new Error('ADB probe failed')
      }
      const {group, posture} = await attachFoldableGroup(f.shell, {cleaned: false})
      assert.equal(posture.mode, null)
      f.hardware.beforeDump = () => {}
      await group.join(owner, null, null, '')
      assert.equal(posture.mode, 'sensor')
      assert.equal(f.hardware.rotationMode, 'lock 1')
    })

    it('goes on with the sensors when a reboot ended the override', async() => {
      const f = await cutOff()
      f.hardware.override = null
      f.hardware.committed = f.hardware.base
      const {posture} = await attachFoldableGroup(f.shell, {cleaned: false})
      assert.equal(posture.mode, 'sensor')
      assert.equal(f.hardware.marker, null)
      assert.equal(f.hardware.rotationMode, 'lock 1')
    })
  })

  it('uses a transport abort signal on each ADB command without model identity', async function() {
    const f = fakeDevice()
    const signals: AbortSignal[] = []
    const adb = {client: {getDevice: () => ({
      shell: async(args: string[], options: {signal: AbortSignal}) => {
        signals.push(options.signal)
        return Readable.from([Buffer.from(await f.shell(args))])
      }
    })}}
    let managedRotation = false
    const group = {
      isManualOwner: () => true
    , manageManualRotation: () => {
      managedRotation = true
    }
    , beforeJoin: () => {}
    , beforeLeave: () => {}
    }
    const posture = await plugin.invoke(
      {serial: 'fixture'}, adb, group, {record: null}
    ) as FoldablePosture
    assert.equal(managedRotation, true)
    await posture.set('folded', manualOwner, reservation)
    await posture.release()
    assert.deepEqual(f.overrideCommands(), ['0', 'reset'])
    assert.equal(signals.length, f.commands.length)
    assert.ok(signals.every(signal => signal instanceof AbortSignal))
  })

  it('does not manage reservations on an ordinary single-state phone', async function() {
    const f = fakeDevice()
    f.hardware.stateNames = ['DEFAULT']
    let hooks = 0
    const adb = {client: {getDevice: () => ({
      shell: async(args: string[]) => Readable.from([Buffer.from(await f.shell(args))])
    })}}
    const group = {
      isManualOwner: () => true
    , manageManualRotation: () => hooks++
    , beforeJoin: () => hooks++
    , beforeLeave: () => hooks++
    }
    const posture = await plugin.invoke(
      {serial: 'fixture'}, adb, group, {record: null}
    ) as FoldablePosture
    assert.equal(posture.supported, false)
    assert.equal(hooks, 0)
    assert.ok(!f.commands.some(args => args[1] === 'overlay' || args[0] === 'dumpsys'))
    assert.deepEqual(f.overrideCommands(), [])
  })

  it('keeps ordinary Android ready when foldable probes fail', async function() {
    const errors: unknown[] = []
    const commands: string[][] = []
    const posture = new FoldablePosture(async(args) => {
      commands.push(args)
      throw new Error('ADB probe failed')
    }, () => true, error => errors.push(error))
    await posture.initialize()
    assert.equal(posture.supported, false)
    assert.equal(posture.mode, null)
    const probes = commands.map(args => args.slice(0, 2))
    assert.deepEqual(probes, [['cmd', 'device_state'], ['sh', '-c'], ['sh', '-c']])
    assert.equal(errors.length, 3)
  })
})
