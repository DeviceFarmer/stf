import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setImmediate as nextTurn} from 'node:timers/promises'
import sinon from 'sinon'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

type Packet = [string | Buffer, Buffer]
class Dealer extends EventEmitter {
  readonly packets: Packet[] = []

  send(packet: Packet) {
    this.packets.push(packet)
    this.emit('packet', packet)
  }

  whenSent(data: Buffer) {
    return new Promise<void>(resolve => {
      const match = (packet: Packet) => {
        if (packet[1].equals(data)) {
          this.off('packet', match)
          resolve()
        }
      }
      this.on('packet', match)
    })
  }
}

const dealers: Dealer[] = []
const setDeviceOwner = sinon.stub()
const releaseDeviceOwner = sinon.stub()
const reserveDeviceOwner = sinon.stub()
const requestDeviceRelease = sinon.stub()
const setDeviceAbsent = sinon.stub()
const setProviderDeviceAbsent = sinon.stub()
const setDeviceReady = sinon.stub()
const saveDeviceStatus = sinon.stub()
const loadUser = sinon.stub()
const clearDeviceRestoreOwner = sinon.stub()
const loadDeviceBySerial = sinon.stub()
const lookupUserByAdbFingerprint = sinon.stub()
const lookupUserByVncAuthResponse = sinon.stub()
class MultipleAdbKeyOwnersError extends Error {}
const mocks = [
  mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: {
    ensureConnectivity: (start: unknown) => start
  }})
, mockModule(new URL('../../lib/db/api.js', import.meta.url), {default: {
    setDeviceOwner, releaseDeviceOwner, reserveDeviceOwner, requestDeviceRelease, setDeviceAbsent
  , setDeviceReady, setProviderDeviceAbsent, saveDeviceStatus
  , loadUser, clearDeviceRestoreOwner, loadDeviceBySerial, lookupUserByAdbFingerprint
  , lookupUserByVncAuthResponse, MultipleAdbKeyOwnersError
  }})
, mockModule(new URL('../../lib/util/adbutil.js', import.meta.url), {default: () => ({})})
, mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: {observe() {}}})
, mockModule(new URL('../../lib/util/zmqutil.js', import.meta.url), {default: {socket() {
    const dealer = new Dealer()
    dealers.push(dealer)
    return dealer
  }}})
]
let startProcessor: typeof import('../../lib/units/processor/index.js').default
try {
  startProcessor = (await importFresh(new URL('../../lib/units/processor/index.js',
    import.meta.url))).default
}
finally {
  mocks.forEach(restore => restore())
}

function fixture(autoRestoreOwner = false) {
  const offset = dealers.length
  startProcessor({autoRestoreOwner, endpoints: {appDealer: [], devDealer: []}})
  return {app: dealers[offset]!, device: dealers[offset + 1]!}
}

const owner = new wire.OwnerMessage(
  'runner@example.test', 'Runner', 'runner-group', 'reservation-a'
)
const leave = wireutil.envelope(new wire.LeaveGroupMessage(
  'phone', owner, 'automation_release', 'lease'
))
const reply = wireutil.reply('phone').okay()

describe('processor ownership', function() {
  beforeEach(function() {
    setDeviceOwner.reset()
    releaseDeviceOwner.reset()
    reserveDeviceOwner.reset()
    requestDeviceRelease.reset()
    setDeviceAbsent.reset()
    setProviderDeviceAbsent.reset()
    setDeviceReady.reset()
    saveDeviceStatus.reset()
    loadUser.reset()
    clearDeviceRestoreOwner.reset()
    loadDeviceBySerial.reset()
    lookupUserByAdbFingerprint.reset()
    lookupUserByVncAuthResponse.reset()
  })

  it('publishes a capture with the owner, lease and usage persisted together', async function() {
    setDeviceOwner.resolves({errors: 0, replaced: 1, applied: true})
    const processor = fixture()
    const join = wireutil.envelope(new wire.JoinGroupMessage('phone', owner, 'automation', 'lease'))
    const published = processor.app.whenSent(join)
    processor.device.emit('message', wireutil.global, join)
    assert.deepEqual(processor.app.packets, [])
    await published
    assert.equal(setDeviceOwner.callCount, 1)
    assert.deepEqual(setDeviceOwner.firstCall.args.slice(2), ['automation', 'lease', null])
    assert.deepEqual(processor.app.packets, [[wireutil.global, join]])
  })

  it('forwards that a device is not kept anymore', function() {
    const processor = fixture()
    const dropped = wireutil.envelope(new wire.DeviceClaimDroppedMessage('phone'))
    processor.device.emit('message', wireutil.global, dropped)
    assert.deepEqual(processor.app.packets, [[wireutil.global, dropped]])
  })

  it('forwards a transaction reply after the durable join on the same processor', async() => {
    let persist = () => {}
    setDeviceOwner.returns(new Promise(resolve => {
      persist = () => resolve({errors: 0, replaced: 1, applied: true})
    }))
    const processor = fixture()
    const join = wireutil.envelope(new wire.JoinGroupMessage('phone', owner, 'automation', 'lease'))
    const responded = processor.app.whenSent(reply)
    processor.device.emit('message', wireutil.global, join)
    processor.device.emit('message', 'join-reply', reply)
    await nextTurn()
    assert.deepEqual(processor.app.packets, [])
    persist()
    await responded
    assert.deepEqual(processor.app.packets, [[wireutil.global, join], ['join-reply', reply]])
  })

  it('keeps transaction replies independent of ownership writes on another processor', async() => {
    let persisted = () => {}
    releaseDeviceOwner.returns(new Promise(resolve => {
      persisted = () => resolve({errors: 0, replaced: 1, applied: true})
    }))
    const writer = fixture()
    const responder = fixture()
    const published = writer.app.whenSent(leave)
    writer.device.emit('message', wireutil.global, leave)
    responder.device.emit('message', 'release-reply', reply)
    assert.deepEqual(writer.app.packets, [])
    assert.deepEqual(responder.app.packets, [['release-reply', reply]])
    persisted()
    await published
    assert.equal(releaseDeviceOwner.firstCall.args[1].reservationId, 'reservation-a')
    assert.deepEqual(writer.app.packets, [[wireutil.global, leave]])
  })

  it('persists a leave after a preceding capture on the same processor', async() => {
    let captured = () => {}
    setDeviceOwner.returns(new Promise(resolve => {
      captured = () => resolve({errors: 0, replaced: 1, applied: true})
    }))
    releaseDeviceOwner.resolves({errors: 0, replaced: 1, applied: true})
    const processor = fixture()
    const join = wireutil.envelope(new wire.JoinGroupMessage('phone', owner, 'automation', 'lease'))
    const released = processor.app.whenSent(leave)
    processor.device.emit('message', wireutil.global, join)
    processor.device.emit('message', wireutil.global, leave)
    await nextTurn()
    assert.equal(releaseDeviceOwner.callCount, 0)
    captured()
    await released
    assert.deepEqual(processor.app.packets, [[wireutil.global, join], [wireutil.global, leave]])
  })

  it('does not publish pending-leave or cancelled-join metadata across processors', async() => {
    let finishJoin = () => {}
    setDeviceOwner.returns(new Promise(resolve => {
      finishJoin = () => resolve({errors: 0, replaced: 1, applied: false})
    }))
    releaseDeviceOwner.resolves({errors: 0, replaced: 1, applied: false})
    const joining = fixture()
    const leaving = fixture()
    const join = wireutil.envelope(new wire.JoinGroupMessage('phone', owner, 'automation', 'lease'))
    joining.device.emit('message', wireutil.global, join)
    await nextTurn()
    leaving.device.emit('message', wireutil.global, leave)
    await nextTurn()
    assert.deepEqual(releaseDeviceOwner.firstCall.args.slice(1)
      , [owner, 'lease', 'automation_release', false])
    finishJoin()
    await nextTurn()
    assert.deepEqual(joining.app.packets, [])
    assert.deepEqual(leaving.app.packets, [])
  })

  it('keeps a group.kick reply behind its committed owner release', async() => {
    let finishRelease = () => {}
    releaseDeviceOwner.returns(new Promise(resolve => {
      finishRelease = () => resolve({errors: 0, replaced: 1, applied: true})
    }))
    const processor = fixture()
    const replied = processor.app.whenSent(reply)
    processor.device.emit('message', wireutil.global, leave)
    processor.device.emit('message', 'release-reply', reply)
    await nextTurn()
    assert.deepEqual(processor.app.packets, [])
    finishRelease()
    await replied
    assert.deepEqual(processor.app.packets, [[wireutil.global, leave], ['release-reply', reply]])
  })

  it('does not publish a stale leave or replace later successful command replies', async() => {
    releaseDeviceOwner.onFirstCall().resolves({errors: 0, replaced: 0, applied: false})
    releaseDeviceOwner.onSecondCall().rejects(new Error('temporary database failure'))
    const processor = fixture()
    processor.device.emit('message', wireutil.global, leave)
    await nextTurn()
    processor.device.emit('message', wireutil.global, leave)
    await nextTurn()
    const responded = processor.app.whenSent(reply)
    processor.device.emit('message', 'command-reply', reply)
    await responded
    assert.deepEqual(processor.app.packets, [['command-reply', reply]])
  })

  it('persists the timeout a join reports so a reboot claim can carry it', async function() {
    setDeviceOwner.resolves({errors: 0, replaced: 1, applied: true})
    const processor = fixture()
    const join = wireutil.envelope(new wire.JoinGroupMessage('phone', owner, 'automation', null
      , 180000))
    const published = processor.app.whenSent(join)
    processor.device.emit('message', wireutil.global, join)
    await published
    assert.deepEqual(setDeviceOwner.firstCall.args.slice(2), ['automation', null, 180000])
  })

  it('forwards autoRestoreOwner when releasing on leave and reserves on absence', async function() {
    releaseDeviceOwner.resolves({errors: 0, replaced: 1, applied: true})
    reserveDeviceOwner.resolves({errors: 0, replaced: 1})
    setDeviceAbsent.resolves({errors: 0, replaced: 1})

    const leaveAbsent = wireutil.envelope(new wire.LeaveGroupMessage(
      'phone', owner, 'device_absent', null
    ))
    const absent = wireutil.envelope(new wire.DeviceAbsentMessage('phone'))

    const withRestore = fixture(true)
    const published = withRestore.app.whenSent(leaveAbsent)
    withRestore.device.emit('message', wireutil.global, leaveAbsent)
    await published
    assert.deepEqual(releaseDeviceOwner.firstCall.args.slice(1)
      , [owner, null, 'device_absent', true])

    withRestore.device.emit('message', wireutil.global, absent)
    assert.equal(reserveDeviceOwner.callCount, 1)
    assert.deepEqual(reserveDeviceOwner.firstCall.args, ['phone'])

    const withoutRestore = fixture(false)
    const publishedOff = withoutRestore.app.whenSent(leaveAbsent)
    withoutRestore.device.emit('message', wireutil.global, leaveAbsent)
    await publishedOff
    assert.deepEqual(releaseDeviceOwner.secondCall.args.slice(1)
      , [owner, null, 'device_absent', false])

    withoutRestore.device.emit('message', wireutil.global, absent)
    assert.equal(reserveDeviceOwner.callCount, 1)
  })

  it('only publishes an absence confirmed by the current provider write', async function() {
    const processor = fixture(true)
    const stale = wireutil.envelope(new wire.DeviceAbsentMessage('phone', 'previous'))
    const current = wireutil.envelope(new wire.DeviceAbsentMessage('phone', 'current'))
    setProviderDeviceAbsent.onFirstCall().resolves({errors: 0, applied: false})
    setProviderDeviceAbsent.onSecondCall().resolves({errors: 1, applied: true, first_error: 'db'})
    setProviderDeviceAbsent.onThirdCall().resolves({errors: 0, applied: true})
    processor.device.emit('message', wireutil.global, stale)
    processor.device.emit('message', wireutil.global, current)
    await nextTurn()
    assert.deepEqual(processor.app.packets, [])
    assert.deepEqual(setProviderDeviceAbsent.firstCall.args, ['phone', 'previous', true])
    assert.equal(reserveDeviceOwner.callCount, 0)
    assert.equal(setDeviceAbsent.callCount, 0)
    processor.device.emit('message', wireutil.global, current)
    await nextTurn()
    assert.deepEqual(processor.app.packets, [[wireutil.global, current]])
  })

  it('checks which provider sent a status, unless the device is online', async function() {
    const processor = fixture()
    const {ONLINE, CONNECTING} = wire.DeviceStatus
    saveDeviceStatus.resolves({errors: 0, replaced: 0})
    const reports = [[CONNECTING, 'a'], [ONLINE, 'a'], [CONNECTING, null]] as const
    for (const [status, channel] of reports) {
      processor.device.emit('message', wireutil.global
      , wireutil.envelope(new wire.DeviceStatusMessage('phone', status, 1, channel)))
    }
    await nextTurn()
    assert.deepEqual(saveDeviceStatus.args, [
      ['phone', CONNECTING, 1, 'a'], ['phone', ONLINE, 1, null], ['phone', CONNECTING, 1, null]
    ])
    // Nothing was written, so nobody hears about it
    assert.deepEqual(processor.app.packets, [])
  })

  it('remembers a requested release for a device whose worker is gone', async() => {
    requestDeviceRelease.resolves({errors: 0, replaced: 1})
    const requests = [
      wireutil.envelope(new wire.UngroupMessage([], 'reservation-a'))
    , wireutil.transaction('reply-channel', new wire.UngroupMessage([]))
    , wireutil.envelope(new wire.RebootMessage(null))
    , Buffer.from('junk')
    ]
    for (const autoRestoreOwner of [false, true]) {
      const processor = fixture(autoRestoreOwner)
      for (const data of requests) {
        processor.app.emit('message', Buffer.from('phone-channel'), data)
      }
      assert.deepEqual(processor.device.packets.map(([, data]) => data), requests)
      assert.deepEqual(requestDeviceRelease.args, autoRestoreOwner ?
        [['phone-channel', 'reservation-a'], ['phone-channel', null]] : [])
    }
  })

  describe('restoring an owner after a reboot', function() {
    const user = {
      email: 'runner@example.test', name: 'Runner', group: 'runner-group'
    , groups: {subscribed: ['origin-group']}
    }

    function readyWithClaim(claim: Record<string, unknown>) {
      setDeviceReady.resolves({changes: [{new_val: {
        serial: 'phone', owner: null, group: {id: 'origin-group'}
      , restoreOwner: {email: user.email, expiresAt: Date.now() + 60000, ...claim}
      }}]})
      loadUser.resolves(user)
    }

    async function restore() {
      const processor = fixture()
      const ready = wireutil.envelope(new wire.DeviceReadyMessage('phone', 'worker-channel'))
      const announced = processor.app.whenSent(ready)
      processor.device.emit('message', wireutil.global, ready)
      await announced
      return processor.device.packets
        .filter(([channel]) => channel === 'worker-channel')
        .map(([, data]) => wire.Envelope.decode(data))
        .filter(envelope => envelope.type === wire.AutoGroupMessage.$code)
        .map(envelope => wire.AutoGroupMessage.decode(envelope.message))
    }

    it('hands the device back with the usage and timeout of the reservation', async function() {
      readyWithClaim({usage: 'automation', timeout: 180000})
      const [autoGroup, ...rest] = await restore()
      assert.deepEqual(rest, [])
      assert.equal(autoGroup!.owner.email, user.email)
      assert.equal(autoGroup!.owner.group, user.group)
      assert.equal(autoGroup!.usage, 'automation')
      assert.equal(autoGroup!.timeout, 180000)
      // No ADB or VNC authorization waits on a restore, so it must not look like one
      assert.equal(autoGroup!.identifier, '')
      assert.equal(clearDeviceRestoreOwner.callCount, 0)
    })

    it('leaves usage and timeout unset for a plain reservation or an older claim', async() => {
      readyWithClaim({usage: null})
      const [autoGroup] = await restore()
      assert.equal(autoGroup!.usage, null)
      assert.equal(autoGroup!.timeout, null)
      assert.equal(autoGroup!.identifier, '')
    })

    // A device that rebooted while it was failing must not go back to whoever was using it
    it('drops the claim on a device in maintenance unless an administrator held it by hand'
    , async function() {
      const maintenance = {email: 'admin@example.test', name: 'Admin', reason: 'x', since: 1}
      function readyFlagged(claim: Record<string, unknown>, privilege: string) {
        setDeviceReady.resolves({changes: [{new_val: {
          serial: 'phone', owner: null, group: {id: 'origin-group'}, maintenance
        , restoreOwner: {email: user.email, expiresAt: Date.now() + 60000, ...claim}
        }}]})
        loadUser.resolves({...user, privilege})
      }
      clearDeviceRestoreOwner.resolves({})

      readyFlagged({usage: null}, 'user')
      assert.deepEqual(await restore(), [])
      assert.equal(clearDeviceRestoreOwner.callCount, 1)

      readyFlagged({usage: 'automation'}, 'admin')
      assert.deepEqual(await restore(), [])
      assert.equal(clearDeviceRestoreOwner.callCount, 2)

      readyFlagged({usage: null}, 'admin')
      const [autoGroup] = await restore()
      assert.equal(autoGroup!.owner.email, user.email)
      assert.equal(clearDeviceRestoreOwner.callCount, 2)
    })

    it('drops an expired claim without handing the device back', async function() {
      readyWithClaim({usage: 'automation', timeout: 180000, expiresAt: Date.now() - 1})
      clearDeviceRestoreOwner.resolves({})
      assert.deepEqual(await restore(), [])
      assert.equal(clearDeviceRestoreOwner.callCount, 1)
      assert.equal(loadUser.callCount, 0)
    })
  })
  // An ADB key or VNC password names a user, but a device kept for someone else after a reboot
  // must not be handed to them on the strength of it
  describe('joining by credential while a device is kept for someone', function() {
    const keyOwner = {email: 'key@example.test', name: 'Key', group: 'key-group'}

    function claimFor(email: string) {
      loadDeviceBySerial.resolves({serial: 'phone', owner: null, group: {id: 'origin-group'}
        , restoreOwner: {email, expiresAt: Date.now() + 60000}})
    }

    async function joinBy(message: Parameters<typeof wireutil.envelope>[0]) {
      const processor = fixture()
      processor.device.emit('message', 'worker-channel', wireutil.envelope(message))
      await new Promise(resolve => setTimeout(resolve, 10))
      return processor.device.packets
        .map(([, data]) => wire.Envelope.decode(data))
        .filter(envelope => envelope.type === wire.AutoGroupMessage.$code)
        .map(envelope => wire.AutoGroupMessage.decode(envelope.message))
    }

    const byKey = () => new wire.JoinGroupByAdbFingerprintMessage('phone', 'fp', 'comment')
    const byVnc = () => new wire.JoinGroupByVncAuthResponseMessage('phone', 'response')

    it('does not offer a refused key to the current group as an unknown one', async function() {
      lookupUserByAdbFingerprint.resolves(keyOwner)
      claimFor('previous@example.test')
      const processor = fixture()
      processor.device.emit('message', 'worker-channel', wireutil.envelope(
        new wire.JoinGroupByAdbFingerprintMessage('phone', 'fp', 'comment', keyOwner.group)))
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.deepEqual(processor.app.packets, [])
      const rejected = processor.device.packets
        .map(([, data]) => wire.Envelope.decode(data))
        .filter(envelope => envelope.type === wire.AdbKeyRejectedMessage.$code)
        .map(envelope => wire.AdbKeyRejectedMessage.decode(envelope.message))
      assert.equal(rejected.length, 1)
      assert.equal(rejected[0]!.fingerprint, 'fp')
      assert.equal(rejected[0]!.code, wire.AdbKeyRejectionCode.KEPT_FOR_PREVIOUS_USER)
    })

    it('refuses a key registered to another user and notifies the current group', async function() {
      lookupUserByAdbFingerprint.resolves(keyOwner)
      const processor = fixture()
      processor.device.emit('message', 'worker-channel', wireutil.envelope(
        new wire.JoinGroupByAdbFingerprintMessage(
          'phone', 'fp-other', 'laptop@host', 'bob-group', 'QAAA=='
        )))
      await new Promise(resolve => setTimeout(resolve, 10))

      assert.equal(loadDeviceBySerial.callCount, 0)
      const autoGroups = processor.device.packets
        .map(([, data]) => wire.Envelope.decode(data))
        .filter(envelope => envelope.type === wire.AutoGroupMessage.$code)
      assert.deepEqual(autoGroups, [])

      const workerRejected = processor.device.packets
        .filter(([channel]) => channel === 'worker-channel')
        .map(([, data]) => wire.AdbKeyRejectedMessage.decode(wire.Envelope.decode(data).message))
      assert.equal(workerRejected.length, 1)
      assert.equal(workerRejected[0]!.fingerprint, 'fp-other')
      assert.equal(workerRejected[0]!.code, wire.AdbKeyRejectionCode.REGISTERED_TO_OTHER_USER)

      const appRejected = processor.app.packets
        .filter(([channel]) => channel === 'bob-group')
        .map(([, data]) => wire.AdbKeyRejectedMessage.decode(wire.Envelope.decode(data).message))
      assert.equal(appRejected.length, 1)
      assert.equal(appRejected[0]!.serial, 'phone')
      assert.equal(appRejected[0]!.fingerprint, 'fp-other')
      assert.equal(appRejected[0]!.comment, 'laptop@host')
      assert.ok(!JSON.stringify(appRejected[0]).includes(keyOwner.email))
      assert.ok(!JSON.stringify(appRejected[0]).includes(keyOwner.name))
    })

    it('auto-joins when the key belongs to the current group owner', async function() {
      lookupUserByAdbFingerprint.resolves(keyOwner)
      loadDeviceBySerial.resolves({serial: 'phone', owner: keyOwner, restoreOwner: null})
      const processor = fixture()
      processor.device.emit('message', 'worker-channel', wireutil.envelope(
        new wire.JoinGroupByAdbFingerprintMessage('phone', 'fp-own', 'key@host', keyOwner.group)))
      await new Promise(resolve => setTimeout(resolve, 10))

      assert.deepEqual(processor.app.packets, [])
      const autoGroups = processor.device.packets
        .map(([, data]) => wire.Envelope.decode(data))
        .filter(envelope => envelope.type === wire.AutoGroupMessage.$code)
        .map(envelope => wire.AutoGroupMessage.decode(envelope.message))
      assert.equal(autoGroups.length, 1)
      assert.equal(autoGroups[0]!.owner.email, keyOwner.email)
    })

    it('rejects duplicate DB fingerprint entries without exposing users, but not DB outages',
      async function() {
        lookupUserByAdbFingerprint.onFirstCall().rejects(new MultipleAdbKeyOwnersError())
        // Same text, but not the typed error: must not be reported as a conflict
        lookupUserByAdbFingerprint.onSecondCall().rejects(
          new Error('Found multiple users for same ADB fingerprint')
        )
        const processor = fixture()
        processor.device.emit('message', 'worker-channel', wireutil.envelope(
          new wire.JoinGroupByAdbFingerprintMessage('phone', 'fp-dup', 'ci@host', 'bob-group')))
        await new Promise(resolve => setTimeout(resolve, 10))
        assert.equal(processor.device.packets.length, 1)
        assert.equal(processor.app.packets.length, 1)
        const [, duplicate] = processor.app.packets[0]!
        assert.equal(
          wire.AdbKeyRejectedMessage.decode(wire.Envelope.decode(duplicate).message).code
        , wire.AdbKeyRejectionCode.MULTIPLE_USERS
        )

        processor.device.emit('message', 'worker-channel', wireutil.envelope(
          new wire.JoinGroupByAdbFingerprintMessage('phone', 'fp-err', 'ci@host', 'bob-group')))
        await new Promise(resolve => setTimeout(resolve, 10))
        assert.equal(processor.device.packets.length, 1)
        assert.equal(processor.app.packets.length, 1)
      })

    it('refuses a credential join by anyone but the claimant', async function() {
      lookupUserByAdbFingerprint.resolves(keyOwner)
      lookupUserByVncAuthResponse.resolves(keyOwner)
      claimFor('previous@example.test')
      assert.deepEqual(await joinBy(byKey()), [])
      assert.deepEqual(await joinBy(byVnc()), [])
    })

    it('refuses a credential join to a device in maintenance unless by an administrator'
    , async function() {
      const maintenance = {email: 'admin@example.test', name: 'Admin', reason: 'x', since: 1}
      loadDeviceBySerial.resolves({serial: 'phone', owner: null, group: {id: 'origin-group'}
        , restoreOwner: null, maintenance})
      lookupUserByAdbFingerprint.resolves(keyOwner)
      lookupUserByVncAuthResponse.resolves(keyOwner)

      const processor = fixture()
      processor.device.emit('message', 'worker-channel', wireutil.envelope(byKey()))
      await new Promise(resolve => setTimeout(resolve, 10))
      const packets = processor.device.packets.map(([, data]) => wire.Envelope.decode(data))
      assert.deepEqual(
        packets.filter(envelope => envelope.type === wire.AutoGroupMessage.$code), [])
      const rejected = packets
        .filter(envelope => envelope.type === wire.AdbKeyRejectedMessage.$code)
        .map(envelope => wire.AdbKeyRejectedMessage.decode(envelope.message))
      assert.equal(rejected.length, 1)
      assert.equal(rejected[0]!.code, wire.AdbKeyRejectionCode.UNDER_MAINTENANCE)
      assert.deepEqual(await joinBy(byVnc()), [])

      // Whoever holds the device keeps using their key on it
      loadDeviceBySerial.resolves({serial: 'phone', owner: keyOwner, group: {id: 'origin-group'}
        , restoreOwner: null, maintenance})
      assert.equal((await joinBy(byKey()))[0]!.owner.email, keyOwner.email)
      loadDeviceBySerial.resolves({serial: 'phone', owner: null, group: {id: 'origin-group'}
        , restoreOwner: null, maintenance})

      lookupUserByAdbFingerprint.resolves({...keyOwner, privilege: 'admin'})
      lookupUserByVncAuthResponse.resolves({...keyOwner, privilege: 'admin'})
      assert.equal((await joinBy(byKey()))[0]!.owner.email, keyOwner.email)
      assert.equal((await joinBy(byVnc()))[0]!.owner.email, keyOwner.email)
    })

    it('lets the claimant, or anyone once the claim is gone, join by credential', async() => {
      lookupUserByAdbFingerprint.resolves(keyOwner)
      claimFor(keyOwner.email)
      assert.equal((await joinBy(byKey()))[0]!.owner.email, keyOwner.email)
      loadDeviceBySerial.resolves({serial: 'phone', owner: null, restoreOwner: null})
      assert.equal((await joinBy(byKey()))[0]!.owner.email, keyOwner.email)
    })
  })
})
