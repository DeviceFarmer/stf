import {randomUUID} from 'crypto'
import r from 'rethinkdb'
import {test, expect} from '@playwright/test'
import type {APIRequestContext} from '@playwright/test'
import * as h from './helpers.ts'

const HOUR = 3600 * 1000
const CSV_HEADER = 'id,serial,model,manufacturer,platform,provider,email,name,usage,automation,' +
  'start,end,durationSeconds,endReason'

interface Session {
  id: string
  email: string
  durationSeconds: number
  open: boolean
}

// The same variables lib/db reads, so this is the database of the running STF
function connect() {
  const url = new URL(process.env.RETHINKDB_PORT_28015_TCP || 'tcp://127.0.0.1:28015')
  return r.connect({
    host: url.hostname
  , port: Number(url.port)
  , db: process.env.RETHINKDB_ENV_DATABASE || 'stf'
  })
}

// Nobody can hold a fake device, so the sessions are written to the table. They are closed ones:
// the reaper would end an open session on a device without an owner.
function session(serial: string, user: h.User, hoursAgo: number) {
  const start = new Date(Date.now() - hoursAgo * HOUR)
  start.setMilliseconds(0)
  return {
    id: 'device-less-' + randomUUID()
  , serial
  , email: user.email
  , name: user.name
  , start
  , end: new Date(start.getTime() + HOUR / 2)
  , endReason: 'released'
  , usage: null
  , automation: false
  , model: 'Nexus "5", fake'
  , manufacturer: 'LG'
  , platform: 'Android'
  , provider: 'FAKE/1'
  }
}

async function list(request: APIRequestContext, path: string, params: Record<string, string>) {
  const response = await request.get(path, {params})
  expect(response.status(), await response.text()).toBe(200)
  return (await response.json() as {sessions: Session[]}).sessions
}

test('usage history lists the sessions as JSON and CSV', async function({playwright, baseURL}) {
  const admin = await playwright.request.newContext({baseURL: baseURL!})
  const user = await playwright.request.newContext({baseURL: baseURL!})
  await h.signIn(admin, h.ADMIN)
  await h.signIn(user, h.USER)
  const {fake} = await h.fakeDevices(admin)
  const serial = fake[0]!.serial

  const old = session(serial, h.USER, 72)
  const own = session(serial, h.USER, 5)
  const other = session(serial, h.ADMIN, 3)
  const elsewhere = session(fake[1]!.serial, h.USER, 4)
  const rows = [old, own, other, elsewhere]
  const ids = (sessions: {id: string}[]) => sessions.map(({id}) => id)
  const from = new Date(Date.now() - 24 * HOUR).toISOString()

  const conn = await connect()
  try {
    await r.table('deviceUsage').insert(rows).run(conn)

    const sessions = await list(admin, '/api/v1/usage', {serial, from})
    expect(ids(sessions), 'sessions of every user, oldest first').toEqual(ids([own, other]))
    expect(sessions[0]).toMatchObject({
      serial, email: h.USER.email, start: own.start.toISOString(), end: own.end.toISOString()
    , durationSeconds: 1800, open: false, endReason: 'released'
    })
    expect(ids(await list(admin, '/api/v1/usage', {serial})), 'the last 30 days by default')
      .toEqual(ids([old, own, other]))
    expect(ids(await list(user, '/api/v1/user/usage', {from})), 'only own sessions')
      .toEqual(ids([own, elsewhere]))
    expect((await user.get('/api/v1/usage')).status(), 'usage of others for a user').toBe(403)

    const page = await admin.get('/api/v1/usage', {params: {serial, order: 'desc', limit: '1'}})
    const {sessions: latest, total} = await page.json() as {sessions: Session[], total: number}
    expect([ids(latest), total], 'the latest of all sessions').toEqual([[other.id], 3])

    // The oldest session is half inside this window
    const middle = new Date(old.start.getTime() + HOUR / 4).toISOString()
    const sums = await admin.get('/api/v1/usage/totals', {params: {serial, from: middle}})
    expect((await sums.json() as {totals: object}).totals).toMatchObject({
      sessions: 3
    , seconds: 4500
    , devices: [{serial, sessions: 3, users: 2, seconds: 4500}]
    })
    const ownSums = await user.get('/api/v1/user/usage/totals', {params: {serial, from}})
    expect((await ownSums.json() as {totals: object}).totals).toMatchObject({
      sessions: 1, seconds: 1800, users: [{email: h.USER.email, sessions: 1}]
    })
    expect((await user.get('/api/v1/usage/totals')).status(), 'totals of others').toBe(403)

    const csv = await admin.get('/api/v1/usage', {params: {serial, from, format: 'csv'}})
    expect(csv.status()).toBe(200)
    expect(csv.headers()['content-type']).toMatch(/^text\/csv/)
    expect(csv.headers()['content-disposition']).toBe('attachment; filename="stf-usage.csv"')
    const line = (row: typeof own) => [
      row.id, serial, '"Nexus ""5"", fake"', 'LG', 'Android', 'FAKE/1', row.email, row.name, ''
    , 'false', row.start.toISOString(), row.end.toISOString(), '1800', 'released'
    ].join(',')
    expect((await csv.text()).trimEnd().split('\r\n'))
      .toEqual([CSV_HEADER, line(own), line(other)])

    const ownCsv = await user.get('/api/v1/user/usage', {params: {serial, from, format: 'csv'}})
    expect((await ownCsv.text()).trimEnd().split('\r\n'))
      .toEqual([CSV_HEADER, line(own)])
  }
  finally {
    await r.table('deviceUsage').getAll(...ids(rows)).delete().run(conn)
    await conn.close()
    await Promise.all([admin.dispose(), user.dispose()])
  }
})
