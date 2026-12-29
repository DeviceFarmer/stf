import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import r from 'rethinkdb'
import type DbApi from '../../lib/db/api.js'
import type Usage from '../../lib/db/usage.js'
import type {DeviceUsageDocument} from '../../lib/types/stf.js'
import tables from '../../lib/db/tables.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

// Run in a separate process: the unit suite replaces db.run with a query recorder.
// Never use STF's database environment; create and drop only this test's database.
const port = Number(process.env.STF_DB_TEST_PORT || 28015)
assert(Number.isInteger(port) && port > 1024 && port <= 65535)
const database = 'stf_usage_' + randomUUID().replaceAll('-', '')
const root = await r.connect({host: '127.0.0.1', port, timeout: 3})
const connections: r.Connection[] = []
let created = false
// Holds back the next query of the API until it settles
const race: {before?: Promise<unknown>} = {}
try {
  await r.dbCreate(database).run(root)
  created = true
  const apis: Array<typeof DbApi> = []
  let usage: typeof Usage | null = null
  for (let index = 0; index < 2; index++) {
    const conn = await r.connect({host: '127.0.0.1', port, db: database, timeout: 3})
    connections.push(conn)
    const restore = mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: {
      run: async(query: r.Operation<unknown>, options?: Partial<r.OperationOptions>) => {
        await race.before
        return query.run(conn, options)
      }
    }})
    try {
      apis.push((await importFresh(new URL('../../lib/db/api.js', import.meta.url))).default)
      usage ??= (await import('../../lib/db/usage.js')).default
    }
    finally {
      restore()
    }
  }
  const conn = connections[0]!
  // The same tables and indexes db/setup creates
  for (const table of ['devices', 'deviceUsage', 'users']) {
    const spec = tables[table]!
    await r.tableCreate(table, {primaryKey: spec.primaryKey}).run(conn)
    for (const [name, index] of Object.entries(spec.indexes || {})) {
      const args: unknown[] = [name]
      if (index && index.indexFunction) {
        args.push(index.indexFunction)
      }
      if (index && index.options) {
        args.push(index.options)
      }
      const rTable = r.table(table)
      await (rTable.indexCreate as (...args: unknown[]) => r.Operation<unknown>)
        .apply(rTable, args).run(conn)
    }
    await r.table(table).indexWait().run(conn)
  }
  const [a, b] = apis as [typeof DbApi, typeof DbApi]
  const upsert = usage!.upsert
  const A = {email: 'a@example.test', name: 'Alice', group: 'a-channel', reservationId: 'res-a'}
  const B = {email: 'b@example.test', name: 'Bob', group: 'b-channel', reservationId: 'res-b'}
  const device = (serial: string) => r.table('devices').get<any>(serial).run(conn)
  const seed = (serial: string, extra = {}) => r.table('devices').insert({serial
    , owner: null, usage: null, automationLeaseId: null, present: true
    , model: 'Pixel', manufacturer: 'Google', platform: 'Android'
    , provider: {name: 'provider-1', channel: 'p'}, ...extra}).run(conn)
  async function rows(serial: string): Promise<any[]> {
    const cursor = await r.table('deviceUsage').filter({serial}).orderBy('start').run(conn)
    return cursor as unknown as any[]
  }
  async function openRows(serial: string): Promise<any[]> {
    const cursor = await r.table('deviceUsage').getAll(serial, {index: 'open'}).run(conn)
    return (cursor as r.Cursor).toArray()
  }
  type Applied = Awaited<ReturnType<typeof DbApi.releaseDeviceOwner>>
  function applied(stats: Applied, expected = true) {
    assert.equal(stats.errors, 0, stats.first_error)
    assert.equal(stats.applied, expected)
  }

  // take and release
  await seed('take-release')
  applied(await a.setDeviceOwner('take-release', A, 'automation', 'lease-a'))
  const session = (await device('take-release')).ownerSession
  assert.equal(typeof session?.id, 'string')
  assert.ok(session.start instanceof Date)
  let [row] = await rows('take-release')
  assert.equal(row.id, session.id)
  assert.ok(!('end' in row), 'a held device has an open session')
  applied(await b.releaseDeviceOwner('take-release', A, 'lease-a', 'timeout'))
  const taken = await rows('take-release')
  assert.equal(taken.length, 1)
  row = taken[0]
  assert.equal(row.email, A.email)
  assert.equal(row.name, A.name)
  assert.equal(row.serial, 'take-release')
  assert.ok(row.start <= row.end)
  assert.equal(row.endReason, 'timeout')
  assert.equal(row.automation, true)
  assert.equal(row.usage, 'automation')
  assert.equal(row.model, 'Pixel')
  assert.equal(row.manufacturer, 'Google')
  assert.equal(row.platform, 'Android')
  assert.equal(row.provider, 'provider-1')
  assert.equal((await device('take-release')).ownerSession, null)
  assert.deepEqual(await openRows('take-release'), [], 'a closed session leaves the open index')

  // release without reason, a manual owner on a device with no identity yet
  await r.table('devices').insert({serial: 'release-plain', owner: null, usage: null
    , automationLeaseId: null}).run(conn)
  applied(await a.setDeviceOwner('release-plain', A))
  applied(await a.releaseDeviceOwner('release-plain', A))
  const plain = await rows('release-plain')
  assert.equal(plain.length, 1)
  assert.equal(plain[0].endReason, 'released')
  assert.equal(plain[0].automation, false)

  // replaced
  await seed('replaced')
  applied(await a.setDeviceOwner('replaced', A, 'automation', 'lease-a'))
  applied(await b.setDeviceOwner('replaced', B, 'automation', 'lease-b'))
  const replaced = await rows('replaced')
  assert.equal(replaced.length, 2)
  const closedA = replaced.find(each => each.email === A.email)
  const openB = replaced.find(each => each.email === B.email)
  assert.equal(closedA.endReason, 'replaced')
  assert.ok(closedA.end instanceof Date)
  assert.ok(!('end' in openB))
  assert.equal(openB.id, (await device('replaced')).ownerSession.id)
  assert.deepEqual((await openRows('replaced')).map(each => each.id), [openB.id])

  // duplicate join keeps session
  await seed('duplicate')
  applied(await a.setDeviceOwner('duplicate', A, 'automation', 'lease-a'))
  const first = (await device('duplicate')).ownerSession
  applied(await b.setDeviceOwner('duplicate', A, 'automation', 'lease-a'))
  assert.equal((await device('duplicate')).ownerSession.id, first.id)
  assert.equal((await rows('duplicate')).length, 1)
  assert.equal((await openRows('duplicate')).length, 1)
  // An email-only (legacy) duplicate keeps its session too, also with an empty stored ID
  await seed('duplicate-legacy', {owner: {email: A.email, name: A.name, reservationId: ''}
    , ownerSession: {id: 'legacy-session', start: new Date(), email: A.email
      , reservationId: null}})
  applied(await a.setDeviceOwner('duplicate-legacy', {email: A.email, name: A.name
    , group: A.group}))
  assert.equal((await device('duplicate-legacy')).ownerSession.id, 'legacy-session')

  // early leave records nothing open
  await seed('early-leave')
  applied(await a.releaseDeviceOwner('early-leave', A, 'lease-a'), false)
  applied(await b.setDeviceOwner('early-leave', A, 'automation', 'lease-a'), false)
  assert.deepEqual(await openRows('early-leave'), [])
  assert.ok((await rows('early-leave')).every(each => each.end instanceof Date))

  // device_ready / device_introduced / device_deleted
  await seed('ready')
  applied(await a.setDeviceOwner('ready', A))
  await b.setDeviceReady('ready', 'channel')
  assert.equal((await device('ready')).ownerSession, null)
  await seed('introduced')
  applied(await a.setDeviceOwner('introduced', A))
  const introduced = await b.saveDeviceInitialState('introduced', {
    provider: {name: 'provider-2', channel: 'q'}, status: 3, statusTimeStamp: 0
  } as Parameters<typeof DbApi.saveDeviceInitialState>[1])
  assert.equal(introduced?.serial, 'introduced', 'still returns the device it wrote')
  assert.equal(introduced?.ownerSession, null)
  await seed('deleted')
  applied(await a.setDeviceOwner('deleted', A))
  const deleted = await b.deleteDevice('deleted')
  assert.equal(deleted.deleted, 1)
  for (const [serial, reason] of [
    ['ready', 'device_ready'], ['introduced', 'device_introduced'], ['deleted', 'device_deleted']
  ] as const) {
    const ended = await rows(serial)
    assert.equal(ended.length, 1, serial)
    assert.equal(ended[0].endReason, reason)
    assert.ok(ended[0].start <= ended[0].end)
  }

  // A device introduced for the first time has no session to end
  await b.saveDeviceInitialState('brand-new', {
    provider: {name: 'provider-2', channel: 'q'}, status: 3, statusTimeStamp: 0
  } as Parameters<typeof DbApi.saveDeviceInitialState>[1]).catch(() => null)
  assert.deepEqual(await rows('brand-new'), [])

  const t1 = new Date('2026-01-01T10:00:00Z')
  const t2 = new Date('2026-01-01T11:00:00Z')
  const t3 = new Date('2026-01-01T12:00:00Z')
  const opened = {serial: 'upserts', email: A.email, name: A.name, start: t1, usage: null
    , automation: false, model: 'Pixel', manufacturer: 'Google', platform: 'Android'
    , provider: 'provider-1'}
  const closed = (id: string, end: Date, endReason: string) => ({id, serial: 'upserts'
    , email: A.email, name: A.name, start: t1, end, endReason})
  const get = (id: string) => r.table('deviceUsage').get<any>(id).run(conn)
  async function write(...docs: object[]) {
    for (const doc of docs) {
      const result = await upsert([doc]).run(conn)
      assert.equal(result.errors, 0, result.first_error)
    }
  }

  // out of order upserts
  await write(closed('late-open', t2, 'timeout'), {...opened, id: 'late-open'})
  assert.deepEqual(await get('late-open'), {...opened, id: 'late-open', end: t2
    , endReason: 'timeout'})
  await write({...opened, id: 'in-order'}, closed('in-order', t2, 'timeout'))
  assert.deepEqual(await get('in-order'), {...opened, id: 'in-order', end: t2
    , endReason: 'timeout'})

  // real reason beats lost, in either order; among real reasons the earlier end wins
  await write(closed('lost-first', t2, 'lost'), closed('lost-first', t3, 'timeout'))
  assert.equal((await get('lost-first')).endReason, 'timeout')
  assert.deepEqual((await get('lost-first')).end, t3)
  await write(closed('lost-last', t3, 'timeout'), closed('lost-last', t2, 'lost'))
  assert.equal((await get('lost-last')).endReason, 'timeout')
  assert.deepEqual((await get('lost-last')).end, t3)
  await write(closed('two-real', t3, 'released'), closed('two-real', t2, 'timeout'))
  assert.equal((await get('two-real')).endReason, 'timeout')
  assert.deepEqual((await get('two-real')).end, t2)
  await write(closed('two-real-asc', t2, 'timeout'), closed('two-real-asc', t3, 'released'))
  assert.equal((await get('two-real-asc')).endReason, 'timeout')
  assert.deepEqual((await get('two-real-asc')).end, t2)

  // open index
  await write({...opened, id: 'indexed', serial: 'indexed'})
  assert.deepEqual((await openRows('indexed')).map(each => each.id), ['indexed'])
  await write({...closed('indexed', t2, 'timeout'), serial: 'indexed'})
  assert.deepEqual(await openRows('indexed'), [])

  // reaper sweep, on a clean slate: the sweep acts on every device and session
  await r.table('devices').delete().run(conn)
  await r.table('deviceUsage').delete().run(conn)
  const now = new Date('2026-06-01T12:00:00Z')
  const timeout = 30000
  const ses = (id: string, start = t1) => ({id, start, email: A.email
    , reservationId: A.reservationId})
  const usageRow = (id: string, serial: string, extra = {}) => ({id, serial, email: A.email
    , name: A.name, start: t1, usage: null, automation: false, model: 'Pixel'
    , manufacturer: 'Google', platform: 'Android', provider: 'provider-1', ...extra})
  const insertRows = (...docs: object[]) => write(...docs)
  const usageRows = (id: string) => r.table('deviceUsage').get<any>(id).run(conn)
  const own = {email: A.email, name: A.name, group: A.group, reservationId: A.reservationId}

  await seed('sw-lost-deleted-device')
  await r.table('devices').get('sw-lost-deleted-device').delete().run(conn)
  await seed('sw-lost-other', {owner: own, ownerSession: ses('sw-new')})
  await seed('sw-lost-null-owner', {owner: null, ownerSession: ses('sw-lost-null-owner-s')})
  await insertRows(usageRow('sw-s1', 'sw-lost-deleted-device')
    , usageRow('sw-s2', 'sw-lost-other'), usageRow('sw-s3', 'sw-lost-null-owner'))
  await seed('sw-keep', {owner: own, ownerSession: ses('sw-keep-s')})
  await insertRows(usageRow('sw-keep-s', 'sw-keep'))
  const absentAt = new Date(now.getTime() - timeout - 1000)
  const recentAt = new Date(now.getTime() - timeout + 1000)
  await seed('sw-absent', {owner: own, ownerSession: ses('sw-absent-s')
    , present: false, presenceChangedAt: absentAt})
  await seed('sw-recent', {owner: own, ownerSession: ses('sw-recent-s')
    , present: false, presenceChangedAt: recentAt})
  await insertRows(usageRow('sw-absent-s', 'sw-absent'), usageRow('sw-recent-s', 'sw-recent'))
  // lost wins over absent
  await seed('sw-lost-absent', {owner: null, ownerSession: ses('sw-la-s')
    , present: false, presenceChangedAt: absentAt})
  await insertRows(usageRow('sw-la-s', 'sw-lost-absent'))
  await seed('sw-backfill', {owner: own, ownerSession: ses('sw-backfill-s', t2)
    , usage: 'use', automationLeaseId: 'lease'})
  // A closed row of a session the device still holds is not reopened
  await seed('sw-closed', {owner: own, ownerSession: ses('sw-closed-s')})
  await insertRows(usageRow('sw-closed-s', 'sw-closed'), closed('sw-closed-s', t2, 'released'))

  const counts = await a.sweepDeviceUsage(now, timeout)
  assert.deepEqual(counts, {closed: 5, opened: 2})
  for (const id of ['sw-s1', 'sw-s2', 'sw-s3', 'sw-la-s']) {
    const row = await usageRows(id)
    assert.equal(row.endReason, 'lost', id)
    assert.deepEqual(row.end, now, id)
  }
  const absent = await usageRows('sw-absent-s')
  assert.equal(absent.endReason, 'device_absent')
  assert.deepEqual(absent.end, absentAt)
  assert.ok(!('end' in await usageRows('sw-recent-s')))
  assert.ok(!('end' in await usageRows('sw-keep-s')))
  const filled = await usageRows('sw-backfill-s')
  assert.equal((await usageRows('sw-new')).serial, 'sw-lost-other')
  assert.deepEqual(filled, {id: 'sw-backfill-s', serial: 'sw-backfill', email: A.email
    , name: A.name, start: t2, usage: 'use', automation: true, model: 'Pixel'
    , manufacturer: 'Google', platform: 'Android', provider: 'provider-1'})
  assert.equal((await usageRows('sw-closed-s')).endReason, 'released')
  // A second sweep has nothing left to do
  assert.deepEqual(await b.sweepDeviceUsage(now, timeout), {closed: 0, opened: 0})
  // A real reason recorded meanwhile is not overwritten by lost
  await write({...closed('sw-s1', t3, 'device_deleted')})
  assert.equal((await usageRows('sw-s1')).endReason, 'device_deleted')

  // Rolling upgrade: an old processor changes the owner and leaves ownerSession as it was.
  // Releasing A and installing B that way leaves B holding A's stamp.
  await r.table('devices').delete().run(conn)
  await r.table('deviceUsage').delete().run(conn)
  async function oldProcessorSwap(serial: string) {
    await seed(serial)
    applied(await a.setDeviceOwner(serial, A))
    const stamp = (await device(serial)).ownerSession
    assert.equal(stamp.email, A.email)
    assert.equal(stamp.reservationId, A.reservationId)
    await r.table('devices').get(serial).update({owner: null, usage: null
      , usageChangedAt: new Date()}).run(conn)
    await r.table('devices').get(serial).update({owner: B}).run(conn)
    return stamp
  }
  // A duplicate Join of B on a new processor starts B's own session, and B's release ends
  // only that one
  const swapped = await oldProcessorSwap('up-join')
  applied(await b.setDeviceOwner('up-join', B))
  const stampB = (await device('up-join')).ownerSession
  assert.notEqual(stampB.id, swapped.id)
  assert.equal(stampB.email, B.email)
  applied(await b.releaseDeviceOwner('up-join', B, null, 'timeout'))
  assert.ok(!('end' in await usageRows(swapped.id)), 'left to the sweep')
  await a.sweepDeviceUsage(new Date(), timeout)
  const upA = await usageRows(swapped.id)
  assert.equal(upA.endReason, 'lost')
  assert.equal(upA.email, A.email)
  const upB = await usageRows(stampB.id)
  assert.equal(upB.email, B.email)
  assert.equal(upB.endReason, 'timeout')
  assert.equal((await rows('up-join')).length, 2)
  // The sweep closes A's session while B still holds the stamp, and opens nothing in A's name
  const held = await oldProcessorSwap('up-sweep')
  const heldCounts = await a.sweepDeviceUsage(new Date(), timeout)
  assert.deepEqual(heldCounts, {closed: 1, opened: 0})
  assert.equal((await usageRows(held.id)).endReason, 'lost')
  applied(await b.releaseDeviceOwner('up-sweep', B, null, 'released'))
  const heldRows = await rows('up-sweep')
  assert.equal(heldRows.length, 1)
  assert.equal(heldRows[0].endReason, 'lost')
  assert.equal(heldRows[0].email, A.email)
  // Nor does the backfill reopen A's session in B's name when its open write was lost
  const unrecorded = await oldProcessorSwap('up-missing')
  await r.table('deviceUsage').get(unrecorded.id).delete().run(conn)
  assert.deepEqual(await a.sweepDeviceUsage(new Date(), timeout), {closed: 0, opened: 0})
  assert.deepEqual(await rows('up-missing'), [])

  // Sweep ends: an absent device never ends a session before it started; a stale stamp on an
  // unowned device ends when the old processor released it, if that is known
  await r.table('devices').delete().run(conn)
  await r.table('deviceUsage').delete().run(conn)
  await seed('sw-absent-early', {owner: own, ownerSession: ses('sw-ae-s', t2)
    , present: false, presenceChangedAt: t1})
  await insertRows(usageRow('sw-ae-s', 'sw-absent-early', {start: t2}))
  await seed('sw-stale-known', {owner: null, ownerSession: ses('sw-sk-s'), usageChangedAt: t2})
  await insertRows(usageRow('sw-sk-s', 'sw-stale-known'))
  await seed('sw-stale-early', {owner: null, ownerSession: ses('sw-se-s', t2)
    , usageChangedAt: t1})
  await insertRows(usageRow('sw-se-s', 'sw-stale-early', {start: t2}))
  assert.deepEqual(await a.sweepDeviceUsage(now, timeout), {closed: 3, opened: 0})
  const early = await usageRows('sw-ae-s')
  assert.equal(early.endReason, 'device_absent')
  assert.deepEqual(early.end, t2)
  const staleKnown = await usageRows('sw-sk-s')
  assert.equal(staleKnown.endReason, 'lost')
  assert.deepEqual(staleKnown.end, t2)
  const staleEarly = await usageRows('sw-se-s')
  assert.equal(staleEarly.endReason, 'lost')
  assert.deepEqual(staleEarly.end, now)

  // A close fills in what a failed open write left out
  await seed('close-fills', {usage: null})
  applied(await a.setDeviceOwner('close-fills', A, 'automation', 'lease-a'))
  const fillId = (await device('close-fills')).ownerSession.id
  await r.table('deviceUsage').get(fillId).delete().run(conn)
  applied(await a.releaseDeviceOwner('close-fills', A, 'lease-a', 'released'))
  const fill = await usageRows(fillId)
  assert.equal(fill.endReason, 'released')
  assert.equal(fill.email, A.email)
  assert.equal(fill.usage, 'automation')
  assert.equal(fill.automation, true)
  assert.equal(fill.model, 'Pixel')
  assert.equal(fill.manufacturer, 'Google')
  assert.equal(fill.platform, 'Android')
  assert.equal(fill.provider, 'provider-1')

  // prune
  await r.table('deviceUsage').delete().run(conn)
  const cutoff = new Date('2026-03-01T00:00:00Z')
  const before = new Date('2026-02-28T00:00:00Z')
  const after = new Date('2026-03-02T00:00:00Z')
  await insertRows(
    {...usageRow('pr-old', 'pr'), end: before, endReason: 'released'}
  , {...usageRow('pr-new', 'pr'), end: after, endReason: 'released'}
  , usageRow('pr-open', 'pr', {start: new Date('2025-01-01T00:00:00Z')}))
  const pruned = await a.pruneDeviceUsage(cutoff)
  assert.equal(pruned.deleted, 1)
  assert.equal(await usageRows('pr-old'), null)
  assert.ok(await usageRows('pr-new'))
  assert.ok(await usageRows('pr-open'))

  // user deletion anonymizes
  await insertRows(usageRow('an-a1', 'an', {email: A.email}), usageRow('an-a2', 'an'
    , {email: A.email, end: t2, endReason: 'released'}), usageRow('an-b', 'an'
    , {email: B.email, name: B.name}))
  await r.table('users').insert({email: A.email, name: A.name}).run(conn)
  await a.deleteUser(A.email)
  for (const id of ['an-a1', 'an-a2']) {
    const row = await usageRows(id)
    assert.equal(row.email, null, id)
    assert.equal(row.name, null, id)
    assert.equal(row.serial, 'an')
  }
  assert.equal((await usageRows('an-b')).email, B.email)
  assert.equal((await usageRows('an-b')).name, B.name)

  // anonymization sticks when the device still names the deleted user
  await insertRows(usageRow('an-open', 'an-dev', {email: A.email}))
  await a.deleteUser(A.email)
  assert.equal((await usageRows('an-open')).email, null)
  await write({...closed('an-open', t3, 'timeout'), serial: 'an-dev'}
    , usageRow('an-open', 'an-dev', {email: A.email, name: A.name}))
  const kept = await usageRows('an-open')
  assert.equal(kept.email, null)
  assert.equal(kept.name, null)
  assert.equal(kept.endReason, 'timeout')

  // list: sessions overlapping [from, to), ordered by start
  await r.table('deviceUsage').delete().run(conn)
  const from = new Date('2026-05-01T00:00:00Z')
  const to = new Date('2026-05-02T00:00:00Z')
  const at = (hour: number) => new Date(from.getTime() + hour * 3600 * 1000)
  await insertRows(
    usageRow('ls-ends-at-from', 'ls-1', {start: at(-2), end: from, endReason: 'released'})
  , usageRow('ls-starts-at-to', 'ls-1', {start: to})
  , usageRow('ls-open-before', 'ls-1', {start: at(-48)})
  , usageRow('ls-straddles-from', 'ls-2', {start: at(-1), end: at(1), endReason: 'timeout'})
  , usageRow('ls-straddles-to', 'ls-2', {start: at(23), end: at(25), endReason: 'released'})
  , usageRow('ls-inside', 'ls-1', {start: at(5), end: at(6), endReason: 'released'
      , email: B.email, name: B.name})
  , usageRow('ls-anonymized', 'ls-2', {start: at(3), end: at(4), endReason: 'released'
      , email: null, name: null}))
  const ids = (list: Array<{id: string}>) => list.map(session => session.id)
  assert.deepEqual(ids(await a.listDeviceUsage({from, to})), ['ls-open-before'
    , 'ls-straddles-from', 'ls-anonymized', 'ls-inside', 'ls-straddles-to'])
  assert.deepEqual(ids(await a.listDeviceUsage({from, to, email: A.email}))
    , ['ls-open-before', 'ls-straddles-from', 'ls-straddles-to'])
  assert.deepEqual(ids(await a.listDeviceUsage({from, to, serial: 'ls-2'}))
    , ['ls-straddles-from', 'ls-anonymized', 'ls-straddles-to'])
  assert.deepEqual(ids(await a.listDeviceUsage({from, to, email: B.email, serial: 'ls-2'})), [])
  const [open] = await a.listDeviceUsage({from, to, serial: 'ls-1', email: A.email})
  assert.ok(!('end' in open!))
  assert.ok(open!.start instanceof Date)

  // The same sessions one by one, with the asked fields only
  for (const filter of [{}, {email: A.email}, {serial: 'ls-2'}, {email: B.email, serial: 'ls-2'}]) {
    const each: DeviceUsageDocument[] = []
    await a.eachDeviceUsage({from, to, ...filter}, ['id', 'start'], session => each.push(session))
    assert.deepEqual(ids(each).sort(), ids(await a.listDeviceUsage({from, to, ...filter})).sort())
    assert.ok(each.every(session => Object.keys(session).sort().join() === 'id,start'))
  }
  // A session that closes between the two queries counts once
  const seen: string[] = []
  await a.eachDeviceUsage({from, to}, ['id', 'end'], session => {
    seen.push(session.id)
    race.before ??= r.table('deviceUsage').get('ls-open-before')
      .update({end: at(2), endReason: 'released'}).run(conn)
  })
  assert.ok((await usageRows('ls-open-before')).end)
  assert.equal(seen.filter(id => id === 'ls-open-before').length, 1)
  assert.deepEqual(ids(await a.loadDeviceUsage(['ls-inside', 'missing', 'ls-anonymized']))
    , ['ls-inside', 'ls-anonymized'])
  assert.deepEqual(await a.loadDeviceUsage([]), [])

  process.stdout.write('Device usage integration passed against real RethinkDB.\n')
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
