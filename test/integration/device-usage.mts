import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import r from 'rethinkdb'
import type DbApi from '../../lib/db/api.js'
import type Usage from '../../lib/db/usage.js'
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
try {
  await r.dbCreate(database).run(root)
  created = true
  const apis: Array<typeof DbApi> = []
  let usage: typeof Usage | null = null
  for (let index = 0; index < 2; index++) {
    const conn = await r.connect({host: '127.0.0.1', port, db: database, timeout: 3})
    connections.push(conn)
    const restore = mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: {
      run: (query: r.Operation<unknown>, options?: Partial<r.OperationOptions>) =>
        query.run(conn, options)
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
  for (const table of ['devices', 'deviceUsage']) {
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
    , ownerSession: {id: 'legacy-session', start: new Date()}})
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
