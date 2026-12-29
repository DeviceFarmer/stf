import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import r from 'rethinkdb'
import type DbApi from '../../lib/db/api.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

// Run in a separate process: the unit suite replaces db.run with a query recorder.
// Never use STF's database environment; create and drop only this test's database.
const port = Number(process.env.STF_DB_TEST_PORT || 28015)
assert(Number.isInteger(port) && port > 1024 && port <= 65535)
const database = 'stf_ownership_' + randomUUID().replaceAll('-', '')
const root = await r.connect({host: '127.0.0.1', port, timeout: 3})
const connections: r.Connection[] = []
let created = false
try {
  await r.dbCreate(database).run(root)
  created = true
  const apis: Array<typeof DbApi> = []
  for (let index = 0; index < 2; index++) {
    const conn = await r.connect({host: '127.0.0.1', port, db: database, timeout: 3})
    connections.push(conn)
    const restore = mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: {
      run: (query: r.Operation<unknown>, options?: Partial<r.OperationOptions>) =>
        query.run(conn, options)
    }})
    try {
      apis.push((await importFresh(new URL('../../lib/db/api.js', import.meta.url))).default)
    }
    finally {
      restore()
    }
  }
  await r.tableCreate('devices', {primaryKey: 'serial'}).run(connections[0]!)
  // Ownership writes also record sessions, see device-usage.mts
  await r.tableCreate('deviceUsage').run(connections[0]!)
  const [a, b] = apis as [typeof DbApi, typeof DbApi]
  const owner = (reservationId?: string) => ({email: 'runner@example.test'
    , name: 'Runner', group: 'runner-channel', ...(reservationId ? {reservationId} : {})})
  const A = owner('reservation-a')
  const B = owner('reservation-b')
  const read = (serial: string) => r.table('devices').get<any>(serial).run(connections[0]!)
  const seed = (serial: string, extra = {}) => r.table('devices').insert({serial
    , owner: null, usage: null, automationLeaseId: null, ...extra}).run(connections[0]!)
  function applied(stats: Awaited<ReturnType<typeof DbApi.releaseDeviceOwner>>, expected: boolean) {
    assert.equal(stats.errors, 0, stats.first_error)
    assert.equal(stats.applied, expected)
  }
  async function retainsB(serial: string) {
    const row = await read(serial)
    assert.equal(row.owner?.reservationId, B.reservationId)
    assert.equal(row.automationLeaseId, 'lease-b')
    assert.equal(row.usage, 'automation')
  }

  // Provider A missed an unplug. Its next full list arrives after B took the device.
  await seed('moved', {provider: {channel: 'A'}, present: true})
  await r.table('devices').get('moved').update({
    provider: {channel: 'B'}, ready: true, owner: B
  }).run(connections[1]!)
  const moved = await read('moved')
  applied(await a.setProviderDeviceAbsent('moved', 'A', true), false)
  assert.deepEqual(await read('moved'), moved)
  applied(await b.setProviderDeviceAbsent('moved', 'B', true), true)
  const gone = await read('moved')
  assert.equal(gone.present, false)
  assert.equal(gone.ready, true)
  assert.equal(gone.restoreOwner.email, B.email)
  applied(await a.setProviderDeviceAbsent('missing', 'A', true), false)

  // Leave may reach one processor before another commits the corresponding Join.
  // Older providers omit the leaseId on Leave; the matching late Join supplies it.
  for (const leaseId of ['lease-a', null]) {
    const serial = leaseId ? 'early-exact' : 'early-old-provider'
    await seed(serial, {automationRelease: {email: B.email, leaseId: 'prior-b'}})
    const released = await a.releaseDeviceOwner(serial, A, leaseId)
    applied(released, false)
    assert.equal(released.replaced, 1, 'recording a tombstone is not an ownership release')
    assert.equal(await b.hasDeviceAutomationRelease(serial, A.email, 'lease-a'), Boolean(leaseId))
    applied(await b.setDeviceOwner(serial, B, 'automation', 'lease-b'), true)
    applied(await a.setDeviceOwner(serial, A, 'automation', 'lease-a'), false)
    await retainsB(serial)
    assert.equal(await b.hasDeviceAutomationRelease(serial, A.email, 'lease-a'), true)
    assert.equal(await b.hasDeviceAutomationRelease(serial, 'other@example.test', 'lease-a'), false)
    assert.equal(await b.hasDeviceAutomationRelease(serial, A.email, 'wrong-lease'), false)
    assert.equal(await b.hasDeviceAutomationRelease(serial, B.email, 'prior-b'), true)
    applied(await b.releaseDeviceOwner(serial, A, leaseId), false)
    applied(await b.setDeviceOwner(serial, A, 'automation', 'lease-a'), false)
    await retainsB(serial)
  }

  await seed('two-early-releases')
  applied(await a.releaseDeviceOwner('two-early-releases', A, 'lease-a'), false)
  applied(await b.releaseDeviceOwner('two-early-releases', B, 'lease-b'), false)
  applied(await a.setDeviceOwner('two-early-releases', A, 'automation', 'lease-a'), false)
  assert.equal((await read('two-early-releases')).owner, null)
  applied(await b.setDeviceOwner('two-early-releases', B, 'automation', 'lease-b'), false)
  assert.equal((await read('two-early-releases')).owner, null)

  // A delayed leave may report the same or a different user than the current reservation.
  await seed('different-owner')
  const other = {...B, email: 'other@example.test'}
  applied(await a.setDeviceOwner('different-owner', other, 'automation', 'lease-b'), true)
  applied(await b.releaseDeviceOwner('different-owner', A, 'lease-a'), false)
  assert.deepEqual((await read('different-owner')).owner, other)
  await retainsB('different-owner')

  // No reservation ID is the ordinary legacy email-only fallback, not a tombstone key.
  await seed('legacy')
  applied(await a.setDeviceOwner('legacy', owner(), 'debugging'), true)
  applied(await b.releaseDeviceOwner('legacy', owner()), true)
  assert.equal((await read('legacy')).owner, null)
  applied(await b.setDeviceOwner('legacy', owner(), 'debugging'), true)
  applied(await a.setDeviceOwner('legacy', owner()), true)
  assert.equal((await read('legacy')).usage, 'debugging', 'preserve upstream empty-usage semantics')
  await seed('legacy-empty-id', {owner: {...owner(), reservationId: ''}})
  applied(await b.releaseDeviceOwner('legacy-empty-id', owner()), true)
  assert.equal((await read('legacy-empty-id')).owner, null)
  applied(await a.releaseDeviceOwner('early-exact', owner()), false)
  await retainsB('early-exact')

  await seed('managed-to-manual', {usage: 'automation', automationLeaseId: 'stale-lease'})
  applied(await b.setDeviceOwner('managed-to-manual', owner()), true)
  const manual = await read('managed-to-manual')
  assert.equal(manual.automationLeaseId, null)
  assert.equal(manual.usage, null, 'a manual claim must clear stale managed usage')

  // Remote Debug ends with its owner, but a late leave of an earlier owner must not touch it.
  await seed('remote-connect')
  const remote = async() => {
    const {remoteConnect, remoteConnectUrl} = await read('remote-connect')
    return {remoteConnect, remoteConnectUrl}
  }
  const running = {remoteConnect: true, remoteConnectUrl: 'host:7401'}
  const stopped = {remoteConnect: false, remoteConnectUrl: null}
  applied(await a.setDeviceOwner('remote-connect', A), true)
  await a.setDeviceConnectUrl('remote-connect', 'host:7401')
  applied(await a.releaseDeviceOwner('remote-connect', A), true)
  assert.deepEqual(await remote(), stopped)
  applied(await a.setDeviceOwner('remote-connect', B), true)
  await a.setDeviceConnectUrl('remote-connect', 'host:7401')
  applied(await b.releaseDeviceOwner('remote-connect', A), false)
  applied(await b.releaseDeviceOwner('remote-connect', owner('never-joined')), false)
  assert.deepEqual(await remote(), running)
  applied(await b.setDeviceOwner('remote-connect', B), true)
  assert.deepEqual(await remote(), running, 'a repeated join changes nothing')
  await a.setDeviceAbsent('remote-connect')
  assert.deepEqual(await remote(), running, 'a worker that missed heartbeats still serves it')

  // Neither may a late report of an earlier owner
  await a.unsetDeviceConnectUrl('remote-connect', A.reservationId)
  await a.setDeviceConnectUrl('remote-connect', 'host:1', A.reservationId)
  assert.deepEqual(await remote(), running)
  await a.unsetDeviceConnectUrl('remote-connect', B.reservationId)
  assert.deepEqual(await remote(), stopped)
  await a.setDeviceConnectUrl('remote-connect', 'host:7401', B.reservationId)
  assert.deepEqual(await remote(), running)
  await seed('remote-connect-free', {owner: null, ...stopped})
  await a.setDeviceConnectUrl('remote-connect-free', 'host:7401', A.reservationId)
  assert.equal((await read('remote-connect-free')).remoteConnect, false)
  await a.setDeviceConnectUrl('remote-connect-free', 'host:7401', '')
  assert.equal((await read('remote-connect-free')).remoteConnect, true)
  await a.unsetDeviceConnectUrl('remote-connect-free', '')
  assert.equal((await read('remote-connect-free')).remoteConnect, false)
  // What was reported when nobody had the device says nothing about B
  await a.unsetDeviceConnectUrl('remote-connect', '')
  assert.deepEqual(await remote(), running)
  // An owner that an older processor stored
  await seed('remote-connect-old', {owner: owner(), ...stopped})
  await a.setDeviceConnectUrl('remote-connect-old', 'host:7401', '')
  assert.equal((await read('remote-connect-old')).remoteConnect, false)
  await a.setDeviceConnectUrl('remote-connect-old', 'host:7401', A.reservationId)
  assert.equal((await read('remote-connect-old')).remoteConnect, true)
  // Older devices do not say whose it is
  await a.setDeviceConnectUrl('remote-connect-free', 'host:7401', null)
  assert.equal((await read('remote-connect-free')).remoteConnect, true)

  // The next join can be stored before the leave, also when the same user takes the device again.
  applied(await a.setDeviceOwner('remote-connect', owner('reservation-c')), true)
  assert.deepEqual(await remote(), stopped)
  applied(await b.releaseDeviceOwner('remote-connect', B), false)
  assert.deepEqual(await remote(), stopped)

  // Offline transport drops release on device_absent before DeviceAbsentMessage arrives.
  await seed('offline-restore')
  applied(await a.setDeviceOwner('offline-restore', A, 'automation', null, 180000), true)
  // A stale leave from another reservation must neither release nor set a restore claim.
  applied(await b.releaseDeviceOwner('offline-restore', B, null, 'device_absent', true), false)
  assert.equal((await read('offline-restore')).restoreOwner, null)
  // Matching device_absent with auto-restore sets restoreOwner atomically with clearing owner.
  applied(await a.releaseDeviceOwner('offline-restore', A, null, 'device_absent', true), true)
  const claimed = await read('offline-restore')
  assert.equal(claimed.owner, null)
  assert.equal(claimed.restoreOwner?.email, A.email)
  assert.equal(claimed.restoreOwner?.usage, 'automation')
  assert.equal(claimed.restoreOwner?.timeout, 180000)
  assert.equal(typeof claimed.restoreOwner?.expiresAt, 'number')
  // Follow-up DeviceAbsentMessage reserveDeviceOwner on the unowned row leaves the claim intact.
  await b.reserveDeviceOwner('offline-restore')
  assert.deepEqual((await read('offline-restore')).restoreOwner, claimed.restoreOwner)

  // A worker that ends without a goodbye leaves its owner on the row, and the next one claims it.
  await r.table('devices').indexCreate('channel').run(connections[0]!)
  await r.table('devices').indexWait('channel').run(connections[0]!)
  const crash = async(serial: string, extra = {}, restore = true, holder: object = A) => {
    await seed(serial, {channel: serial + '-channel', owner: holder, usage: 'automation'
      , ownerTimeout: 180000, ...extra})
    const ready = () => a.setDeviceReady(serial, serial + '-channel', restore)
    return {ready, claim: async() => {
      const stats = await ready()
      assert.equal(stats.errors, 0, stats.first_error)
      const row = stats.changes![0]!.new_val!
      assert.equal(row.owner, null)
      assert.equal(row.usage, null)
      return row.restoreOwner ?? null
    }}
  }
  const restored = await (await crash('crash')).claim()
  assert.deepEqual({...restored, expiresAt: 0}
    , {email: A.email, usage: 'automation', timeout: 180000, expiresAt: 0})
  assert.ok(restored!.expiresAt > Date.now() + 60000)
  assert.equal(await (await crash('crash-off', {}, false)).claim(), null)
  assert.equal(await (await crash('crash-free', {owner: null})).claim(), null)
  assert.equal(await (await crash('crash-lease', {automationLeaseId: 'lease-a'})).claim(), null)
  assert.equal(await (await crash('crash-flagged', {maintenance: {reason: 'x'}})).claim(), null)
  // It was gone for a moment earlier in the session
  const expired = {email: A.email, usage: null, timeout: null, expiresAt: 1}
  assert.ok((await (await crash('crash-again', {restoreOwner: expired})).claim())!.expiresAt > 1)

  // Nobody else answers a release meanwhile
  for (const [serial, holder, reservationId, kept] of [
    ['release', A, null, false], ['release-same', A, A.reservationId, false]
  , ['release-other', A, B.reservationId, true], ['release-old-provider', owner(), null, false]
  ] as const) {
    const device = await crash(serial, {restoreOwner: expired}, true, holder)
    const {errors} = await b.requestDeviceRelease(serial + '-channel', reservationId)
    assert.equal(errors, 0)
    assert.equal((await read(serial)).releaseRequested === undefined, kept)
    await b.reserveDeviceOwner(serial)
    assert.equal(!!await device.claim(), kept, serial)
    assert.equal((await read(serial)).releaseRequested, null)
  }
  await crash('release-absent')
  await b.requestDeviceRelease('release-absent-channel')
  applied(await a.releaseDeviceOwner('release-absent', A, null, 'device_absent', true), true)
  assert.equal((await read('release-absent')).restoreOwner, null)
  // A device without an owner has no release to wait for, also after an owner without a reservation
  await seed('release-done', {releaseRequested: '', restoreOwner: expired})
  await b.reserveDeviceOwner('release-done')
  assert.deepEqual((await read('release-done')).restoreOwner, expired)
  // Somebody may give up the device that waits for them, and nothing else
  const claim = {email: A.email, usage: null, timeout: null, expiresAt: Date.now() + 60000}
  for (const [serial, deviceOwner, email, dropped] of [
    ['drop', null, A.email, true], ['drop-other', null, 'other@example.test', false]
  , ['drop-owned', A, A.email, false]
  ] as const) {
    await seed(serial, {owner: deviceOwner, restoreOwner: claim})
    assert.equal(await b.dropRestoreClaim(serial, email), dropped, serial)
    assert.equal((await read(serial)).restoreOwner === null, dropped, serial)
  }
  assert.equal(await b.dropRestoreClaim('missing', A.email), false)
  // It says nothing about the next reservation
  applied(await a.setDeviceOwner('release-absent', B), true)
  await a.setDeviceReady('release-absent', 'release-absent-channel', true)
  assert.equal((await read('release-absent')).restoreOwner.email, B.email)
  // A coordinator lease ends in its own way
  await crash('release-lease', {automationLeaseId: 'lease-a'})
  await b.requestDeviceRelease('release-lease-channel')
  assert.equal((await read('release-lease')).releaseRequested, undefined)

  // Something in the session may end the worker each time, whoever claims the device
  const looping = await crash('crash-loop')
  for (const [reservation, claimed] of [['1', true], ['2', true], ['3', true], ['4', false]]) {
    applied(await a.setDeviceOwner('crash-loop', owner('loop-' + reservation)), true)
    await b.reserveDeviceOwner('crash-loop')
    assert.equal(!!await looping.claim(), claimed, 'restore ' + reservation)
  }
  applied(await a.setDeviceOwner('crash-loop', {...B, email: 'other@example.test'}), true)
  assert.equal((await looping.claim())!.email, 'other@example.test')
  await r.table('devices').get('crash-loop').update({crashRestores: {
    email: A.email, since: Date.now() - 11 * 60000, count: 3}}).run(connections[0]!)
  applied(await a.setDeviceOwner('crash-loop', owner('loop-5')), true)
  assert.ok(await looping.claim())
  assert.equal((await read('crash-loop')).crashRestores.count, 1)

  // Exercise the actual atomic updates through independent pooled connections and
  // through one connection, rather than a JavaScript approximation of ReQL terms.
  for (const peer of [a, b]) {
    for (let iteration = 0; iteration < 6; iteration++) {
      const serial = 'parallel-' + (peer === a ? 'same-' : 'pooled-') + iteration
      await seed(serial)
      applied(await a.setDeviceOwner(serial, A, 'automation', 'lease-a'), true)
      const results = await Promise.all([
        a.releaseDeviceOwner(serial, A, 'lease-a')
      , peer.setDeviceOwner(serial, B, 'automation', 'lease-b')
      ])
      results.forEach(stats => assert.equal(stats.errors, 0, stats.first_error))
      await retainsB(serial)
      assert.equal(await peer.hasDeviceAutomationRelease(serial, A.email, 'lease-a'), true)
      applied(await a.setDeviceOwner(serial, A, 'automation', 'lease-a'), false)
      await retainsB(serial)
    }
  }
  process.stdout.write('Device ownership integration passed against real RethinkDB.\n')
}
finally {
  await Promise.allSettled(connections.map(conn => conn.close()))
  try {
    if (created) {
      await r.dbDrop(database).run(root)
    }
  }
  finally {
    await root.close()
  }
}
