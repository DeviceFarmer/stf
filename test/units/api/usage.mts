import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'
import {createRequire} from 'node:module'
import express from 'express'
import type {Response} from 'express'
import {load as loadYaml} from 'js-yaml'
import ZSchema from 'z-schema'
import type {ApiRequest} from '../../../lib/types/units-api.js'
import type {DeviceUsageDocument} from '../../../lib/types/stf.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

type Schema = Record<string, unknown>
type Filter = {from: Date, to: Date, email?: string, serial?: string}

const require = createRequire(import.meta.url)
const apiRoot = new URL('../../../lib/units/api/', import.meta.url)
const swaggerFile = new URL('swagger/api_v1.yaml', apiRoot).pathname
const spec = loadYaml(fs.readFileSync(swaggerFile, 'utf8')) as {
  paths: Record<string, Record<string, {operationId?: string, tags?: string[]
    , parameters?: {name: string}[]}>>
  definitions: Record<string, Schema>
}

// Swagger 2.0 has no null type. Read x-nullable the way client generators do.
function nullable(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(nullable)
  }
  if (!schema || typeof schema !== 'object') {
    return schema
  }
  const copy: Schema = {}
  for (const [key, value] of Object.entries(schema)) {
    copy[key] = nullable(value)
  }
  if (copy['x-nullable'] === true && typeof copy.type === 'string') {
    copy.type = [copy.type, 'null']
  }
  return copy
}

const definitions = nullable(spec.definitions) as Record<string, Schema>

function validate(body: unknown, definition: string) {
  const validator = ZSchema.create({safe: true, breakOnFirstError: false, assumeAdditional: true})
  const schema = {definitions, $ref: `#/definitions/${definition}`}
  const {valid, err} = validator.validate(JSON.parse(JSON.stringify(body)), schema)
  assert.equal(valid, true, JSON.stringify(err?.details, null, 2))
}

// Every module that binds dbapi gets this one object, so each test swaps the functions it needs
const db = {
  calls: [] as Filter[]
, rows: [] as DeviceUsageDocument[]
, users: {} as Record<string, {email: string, name: string, privilege: string}>
, listDeviceUsage(filter: Filter) {
    db.calls.push(filter)
    return Promise.resolve(db.rows)
  }
, eachDeviceUsage(filter: Filter, _fields: string[]
  , callback: (row: DeviceUsageDocument) => void) {
    db.calls.push(filter)
    db.rows.forEach(callback)
    return Promise.resolve()
  }
, loadDeviceUsage(ids: string[]) {
    return Promise.resolve(ids.flatMap(id => db.rows.filter(row => row.id === id)))
  }
, loadUser(email: string) {
    return Promise.resolve(db.users[email])
  }
}
const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: db})
let usage: {
  getUsage: (req: ApiRequest, res: Response) => void
  getUserUsage: (req: ApiRequest, res: Response) => void
  getUsageTotals: (req: ApiRequest, res: Response) => void
  getUserUsageTotals: (req: ApiRequest, res: Response) => void
}
 , securityHandlers: unknown
try {
  usage = await importFresh(new URL('controllers/usage.js', apiRoot))
  securityHandlers = await importFresh(new URL('helpers/securityHandlers.js', apiRoot))
}
finally {
  restoreDb()
}

const admin = {email: 'admin@example.test', name: 'Admin', privilege: 'admin'}
const alice = {email: 'alice@example.test', name: 'Alice', privilege: 'user'}
const start = new Date('2026-12-01T10:00:00.000Z')
const end = new Date('2026-12-01T10:30:00.000Z')

function closedRow(extra: Partial<DeviceUsageDocument> = {}): DeviceUsageDocument {
  return {id: 's1', serial: 'emulator-5554', email: alice.email, name: alice.name, start, end
    , endReason: 'released', usage: null, automation: false, model: 'Pixel'
    , manufacturer: 'Google', platform: 'Android', provider: 'provider-1', ...extra}
}

interface Captured {
  status: number
  body?: any
  text?: string
  headers: Record<string, string>
}

function call(
  handler: (req: ApiRequest, res: Response) => void
, params: Record<string, unknown>
, user = admin
): Promise<Captured> {
  return new Promise(resolve => {
    const captured: Captured = {status: 200, headers: {}}
    const swaggerParams: Record<string, {value: unknown}> = {}
    for (const [name, value] of Object.entries(params)) {
      swaggerParams[name] = {value}
    }
    const res = {
      status(code: number) {
        captured.status = code
        return res
      }
    , set(name: string, value: string) {
        captured.headers[name.toLowerCase()] = value
        return res
      }
    , type(value: string) {
        captured.headers['content-type'] = value
        return res
      }
    , json(body: unknown) {
        captured.body = body
        resolve(captured)
      }
    , send(text: string) {
        captured.text = text
        resolve(captured)
      }
    }
    handler({swagger: {params: swaggerParams}, user} as unknown as ApiRequest
      , res as unknown as Response)
  })
}

describe('API usage', function() {
  beforeEach(function() {
    db.calls = []
    db.rows = []
  })

  it('gates /usage behind the admin tag but not /user/usage', function() {
    for (const [path, name] of [['/usage', 'Usage'], ['/usage/totals', 'UsageTotals']]) {
      const all = spec.paths[path!]!.get!
      const own = spec.paths['/user' + path]!.get!
      assert.equal(all.operationId, 'get' + name)
      assert.ok(all.tags!.includes('admin'))
      assert.equal(own.operationId, 'getUser' + name)
      assert.ok(!own.tags!.includes('admin'))
      assert.ok(!own.parameters!.some(parameter => parameter.name === 'email'))
    }
  })

  it('restricts /user/usage and its totals to the caller whatever is asked', async function() {
    const query = {email: 'bob@example.test', serial: 'x'}
    await call(usage.getUserUsage, query, alice)
    await call(usage.getUserUsage, {...query, limit: 1}, alice)
    await call(usage.getUserUsageTotals, query, alice)
    assert.equal(db.calls.length, 3)
    for (const {email, serial} of db.calls) {
      assert.equal(email, alice.email)
      assert.equal(serial, 'x')
    }
  })

  it('passes the email and serial filters of /usage', async function() {
    await call(usage.getUsage, {email: 'bob@example.test', serial: 'x'})
    assert.equal(db.calls[0]!.email, 'bob@example.test')
    assert.equal(db.calls[0]!.serial, 'x')
    await call(usage.getUsage, {})
    assert.equal(typeof db.calls[1]!.email, 'undefined')
    assert.equal(typeof db.calls[1]!.serial, 'undefined')
  })

  it('defaults to the last 30 days and refuses an empty range', async function() {
    const before = Date.now()
    await call(usage.getUsage, {})
    const {from, to} = db.calls[0]!
    assert.ok(to.getTime() >= before && to.getTime() <= Date.now())
    assert.equal(to.getTime() - from.getTime(), 30 * 24 * 3600 * 1000)

    // Only from: the window ends now; only to: it starts 30 days before
    await call(usage.getUsage, {from: '2026-11-01T00:00:00Z'})
    assert.equal(db.calls[1]!.from.toISOString(), '2026-11-01T00:00:00.000Z')
    assert.ok(db.calls[1]!.to.getTime() >= before)
    await call(usage.getUsage, {to: new Date('2026-11-01T00:00:00Z')})
    assert.equal(db.calls[2]!.from.toISOString(), '2026-10-02T00:00:00.000Z')

    for (const range of [
      {from: '2026-11-01T00:00:00Z', to: '2026-11-01T00:00:00Z'}
    , {from: '2026-11-02T00:00:00Z', to: '2026-11-01T00:00:00Z'}
    , {from: 'yesterday'}
      // RethinkDB stores years 1400 to 9999 only; the defaulted from counts too
    , {from: '1399-12-31T00:00:00Z', to: '2026-11-01T00:00:00Z'}
    , {to: '1400-01-10T00:00:00Z'}
    , {from: '2026-11-01T00:00:00Z', to: '+010000-01-01T00:00:00Z'}
    ]) {
      const response = await call(usage.getUsage, range)
      assert.equal(response.status, 400, JSON.stringify(range))
      assert.equal(response.body.success, false)
      validate(response.body, 'UnexpectedErrorResponse')
    }
    assert.equal(db.calls.length, 3)
  })

  it('returns sessions that match the spec, an open one counted until now', async function() {
    const openStart = new Date(Date.now() - 90 * 1000)
    db.rows = [
      closedRow()
    , {id: 's2', serial: 'emulator-5556', email: alice.email, name: alice.name, start: openStart
      , usage: 'automation', automation: true, model: 'Pixel', manufacturer: 'Google'
      , platform: 'Android', provider: 'provider-1'}
      // A deleted user's row and one the sweep closed before it saw the open
    , closedRow({id: 's3', email: null, name: null, usage: null})
    , {id: 's4', serial: 'gone', email: null, name: null, start, end, endReason: 'lost'}
    ]
    const response = await call(usage.getUsage, {})
    assert.equal(response.status, 200)
    validate(response.body, 'DeviceUsageListResponse')
    const [closed, open] = response.body.sessions
    assert.equal(closed.open, false)
    assert.equal(closed.durationSeconds, 1800)
    assert.equal(open.open, true)
    assert.ok(open.durationSeconds >= 90 && open.durationSeconds < 120, open.durationSeconds)
    assert.equal(response.body.sessions.length, 4)
  })

  it('sums the part of each session inside the window', async function() {
    const at = (hour: number) => new Date(Date.UTC(2026, 11, 1) + hour * 3600 * 1000)
    const row = (id: string, from: number, to: number, extra = {}) =>
      closedRow({id, start: at(from), end: at(to), ...extra})
    const {end: _end, ...open} = closedRow({id: 'open', serial: 'other', start: at(20)})
    db.rows = [
      // Any order: the names are those of the latest session that has one
      row('late', 22, 30, {name: 'Alice B', model: 'Pixel 2', manufacturer: undefined})
    , row('early', -3, 1.5)
    , row('latest', 23, 24, {email: null, name: null, model: undefined})
    , row('all', -30, 60, {serial: 'other', email: 'bob@example.test', name: 'Bob'
      , model: undefined})
    , open
    ]
    const query = {from: at(0), to: at(24)}
    const response = await call(usage.getUsageTotals, query)
    assert.equal(response.status, 200)
    validate(response.body, 'DeviceUsageTotalsResponse')
    const hours = (count: number) => count * 3600
    assert.deepEqual(response.body.totals, {
      sessions: 5
    , seconds: hours(2 + 1.5 + 1 + 24 + 4)
    , devices: [
        {serial: 'emulator-5554', model: 'Pixel 2', sessions: 3, users: 2, seconds: hours(4.5)}
      , {serial: 'other', model: 'Pixel', manufacturer: 'Google', sessions: 2, users: 2
        , seconds: hours(28)}
      ]
    , users: [
        {email: alice.email, name: 'Alice B', sessions: 3, devices: 2, seconds: hours(7.5)}
      , {email: 'bob@example.test', name: 'Bob', sessions: 1, devices: 1, seconds: hours(24)}
      , {email: null, name: null, sessions: 1, devices: 1, seconds: hours(1)}
      ]
    })
    db.rows = []
    const empty = await call(usage.getUsageTotals, query)
    assert.deepEqual(empty.body.totals, {sessions: 0, seconds: 0, devices: [], users: []})
    assert.equal((await call(usage.getUsageTotals, {from: at(1), to: at(1)})).status, 400)
  })

  it('counts an open session up to now', async function() {
    const {end: _end, ...open} = closedRow({start: new Date(Date.now() - 90 * 1000)})
    db.rows = [open]
    const {body} = await call(usage.getUsageTotals, {to: new Date(Date.now() + 3600 * 1000)})
    assert.ok(body.totals.seconds >= 90 && body.totals.seconds < 120, body.totals.seconds)
  })

  it('searches, sorts and pages the sessions', async function() {
    const row = (id: string, minutes: number, extra = {}) =>
      closedRow({id, start: new Date(start.getTime() + minutes * 60000), ...extra})
    const {end: _end, ...open} = row('open', 0, {serial: 'n10', name: 'bob', model: 'pixel 10'})
    db.rows = [row('c', 3, {serial: 'n2', model: 'Pixel 9'}), row('b', 3), open
      , row('gone', 9, {email: null, name: null, model: undefined, manufacturer: undefined})]
    async function list(params: Record<string, unknown>) {
      const {body} = await call(usage.getUsage, params)
      validate(body, 'DeviceUsageListResponse')
      return [body.sessions.map((session: {id: string}) => session.id).join(' '), body.total]
    }
    assert.deepEqual(await list({order: 'desc'}), ['gone c b open', 4])
    assert.deepEqual(await list({offset: 1, limit: 2}), ['b c', 4])
    assert.deepEqual(await list({offset: 9}), ['', 4])
    assert.deepEqual(await list({sort: 'end'}), ['b c gone open', 4])
    assert.deepEqual(await list({sort: 'duration', limit: 1}), ['gone', 4])
    // Like the tables of the UI: numbers in texts by value, letter case ignored
    assert.deepEqual(await list({sort: 'serial'}), ['b gone c open', 4])
    assert.deepEqual(await list({sort: 'device'}), ['gone b c open', 4])
    assert.deepEqual(await list({sort: 'name'}), ['b c open gone', 4])
    assert.deepEqual(await list({sort: 'email', order: 'desc'}), ['c b open gone', 4])
    assert.deepEqual(await list({search: 'GOOGLE PIXEL 1'}), ['open', 1])
    assert.deepEqual(await list({search: '!google'}), ['gone', 1])
    assert.deepEqual(await list({search: 'deleted'}), ['gone', 1])
    assert.deepEqual(await list({search: 'alice', limit: 1}), ['open', 3])
    const csv = await call(usage.getUsage, {format: 'csv', sort: 'end', limit: 1})
    assert.match(csv.text!, /^id,[^\n]*\n.*b,emulator-5554,[^\n]*\n?$/)
  })

  it('exports CSV as an attachment with a header row first', async function() {
    db.rows = [closedRow({name: 'O"Brien, Jr.\nX'}), closedRow({id: 's2', name: '=HYPERLINK(1)'
      , email: null})]
    const response = await call(usage.getUsage, {format: 'csv'})
    assert.equal(response.status, 200)
    assert.match(response.headers['content-type']!, /^text\/csv/)
    assert.equal(response.headers['content-disposition']
      , 'attachment; filename="stf-usage.csv"')
    const lines = response.text!.split('\r\n')
    assert.equal(lines[0], 'id,serial,model,manufacturer,platform,provider,email,name,usage,' +
      'automation,start,end,durationSeconds,endReason')
    assert.equal(lines[1], 's1,emulator-5554,Pixel,Google,Android,provider-1,alice@example.test,' +
      '"O""Brien, Jr.\nX",,false,2026-12-01T10:00:00.000Z,2026-12-01T10:30:00.000Z,1800,released')
    assert.equal(lines[2], 's2,emulator-5554,Pixel,Google,Android,provider-1,,\'=HYPERLINK(1),,' +
      'false,2026-12-01T10:00:00.000Z,2026-12-01T10:30:00.000Z,1800,released')
  })

  it('answers 500 when the database fails', async function() {
    db.listDeviceUsage = () => Promise.reject(new Error('down'))
    try {
      const response = await call(usage.getUsage, {})
      assert.equal(response.status, 500)
    }
    finally {
      db.listDeviceUsage = function(filter: Filter) {
        db.calls.push(filter)
        return Promise.resolve(db.rows)
      }
    }
  })

  // The API runs with validateResponse: true. Mount the real swagger middleware with the real
  // config and spec, so query parsing, the security handler and response handling are exercised
  // for both formats. swagger_router and swagger_security require() their modules by path from
  // appRoot; a temporary appRoot holds the real config and shims that hand over the modules
  // imported above with the db mock, so the router cannot pick up a cached copy bound elsewhere.
  describe('through the swagger middleware', function() {
    const key = Symbol.for('stf.test.usageApi')
    let dir: string
    , server: http.Server
    , base: string
    , session: {jwt: {email: string}} | undefined
    let shimmed = false

    before(async function() {
      (globalThis as Record<symbol, unknown>)[key] = {usage, securityHandlers}
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-usage-api-'))
      for (const sub of ['config', 'controllers', 'helpers']) {
        fs.mkdirSync(path.join(dir, sub))
      }
      fs.copyFileSync(new URL('config/default.yaml', apiRoot)
        , path.join(dir, 'config', 'default.yaml'))
      const shim = (name: string) => 'module.exports = globalThis[Symbol.for(' +
        JSON.stringify(key.description) + ')].' + name + '\n'
      fs.writeFileSync(path.join(dir, 'controllers', 'usage.js'), shim('usage'))
      fs.writeFileSync(path.join(dir, 'helpers', 'securityHandlers.js'), shim('securityHandlers'))

      // The same util.isError shim lib/units/api/index.ts installs; json_error_handler needs it
      shimmed = !('isError' in util)
      if (shimmed) {
        Object.assign(util, {isError: (value: unknown) => value instanceof Error})
      }
      const swaggerExpress = require('autodesk-forks-swagger-express-mw') as {
        create: (config: object, cb: (err: Error | undefined, mw: any) => void) => void
      }
      const mw = await new Promise<any>((resolve, reject) => {
        swaggerExpress.create({appRoot: dir, swaggerFile}, (err, created) => {
          return err ? reject(err) : resolve(created)
        })
      })
      // Production attaches no responseValidationError listener, so swagger-node-runner never
      // installs its response hook and validateResponse: true has no effect. Attaching one here
      // shows that the hook rejects every body, the existing JSON ones included (it reads the
      // pre-Node 12 res._headers and gets a Buffer body), so it cannot be what production runs.
      assert.equal(mw.runner.listenerCount('responseValidationError'), 0)
      const app = express()
      app.use((req, _res, next) => {
        Object.assign(req, {session, options: {secret: 'test'}})
        next()
      })
      mw.register(app)
      server = http.createServer(app)
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
      db.users = {[admin.email]: admin, [alice.email]: alice}
    })

    after(async function() {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      fs.rmSync(dir, {recursive: true, force: true})
      delete (globalThis as Record<symbol, unknown>)[key]
      if (shimmed) {
        delete (util as {isError?: unknown}).isError
      }
    })

    beforeEach(function() {
      session = {jwt: {email: admin.email}}
    })

    it('parses from and to and returns JSON', async function() {
      db.rows = [closedRow()]
      const response = await fetch(`${base}/usage?from=2026-11-01T00:00:00Z` +
        '&to=2026-12-02T00:00:00.000Z&serial=emulator-5554')
      assert.equal(response.status, 200)
      const body = await response.json() as {sessions: Array<{durationSeconds: number}>}
      validate(body, 'DeviceUsageListResponse')
      assert.equal(body.sessions[0]!.durationSeconds, 1800)
      assert.equal(db.calls[0]!.from.toISOString(), '2026-11-01T00:00:00.000Z')
      assert.equal(db.calls[0]!.to.toISOString(), '2026-12-02T00:00:00.000Z')
      assert.equal(db.calls[0]!.serial, 'emulator-5554')
    })

    it('passes the CSV body through untouched', async function() {
      db.rows = [closedRow({name: 'O"Brien, Jr.\nX'})]
      const response = await fetch(`${base}/usage?format=csv`)
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type')!, /^text\/csv/)
      assert.equal(response.headers.get('content-disposition')
        , 'attachment; filename="stf-usage.csv"')
      const text = await response.text()
      assert.ok(text.startsWith('id,serial,model,'), text)
      assert.ok(text.includes('"O""Brien, Jr.\nX"'), text)
    })

    it('rejects a date that is not an RFC 3339 date-time and an unknown format', async function() {
      for (const query of ['from=2026-11-01', 'to=yesterday', 'format=xml']) {
        const response = await fetch(`${base}/usage?${query}`)
        assert.equal(response.status, 400, query)
      }
      assert.equal(db.calls.length, 0)
    })

    it('serves the totals and hands over the paging as numbers', async function() {
      db.rows = [closedRow(), closedRow({id: 's2'})]
      const sums = await fetch(`${base}/usage/totals?email=${alice.email}`)
      assert.equal(sums.status, 200)
      const {totals} = await sums.json() as {totals: {sessions: number}}
      assert.equal(totals.sessions, 2)
      assert.equal(db.calls[0]!.email, alice.email)
      const page = await fetch(`${base}/usage?offset=1&limit=1`)
      const body = await page.json() as {sessions: {id: string}[], total: number}
      assert.deepEqual([body.sessions.map(({id}) => id), body.total], [['s2'], 2])
      for (const query of ['limit=0', 'offset=-1', 'sort=id', 'order=up']) {
        assert.equal((await fetch(`${base}/usage?${query}`)).status, 400, query)
      }
    })

    it('refuses /usage and its totals to a non-admin', async function() {
      session = {jwt: {email: alice.email}}
      assert.equal((await fetch(`${base}/usage/totals`)).status, 403)
      const response = await fetch(`${base}/usage`)
      assert.equal(response.status, 403)
      assert.equal(db.calls.length, 0)
    })
  })
})
