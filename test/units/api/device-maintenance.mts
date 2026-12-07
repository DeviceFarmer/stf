import assert from 'node:assert/strict'
import fs from 'node:fs'
import type {Response} from 'express'
import {load as loadYaml} from 'js-yaml'
import type {ApiRequest} from '../../../lib/types/units-api.js'
import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

const writes: unknown[][] = []
let row: Record<string, unknown> | null = {serial: 'phone', group: {id: 'common'}}

const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {
  default: {
    async setDeviceMaintenance(...args: unknown[]) {
      writes.push(args)
      return {replaced: row ? 1 : 0, skipped: row ? 0 : 1
        , changes: row ? [{old_val: row, new_val: {...row, maintenance: args[1]}}] : []}
    }
  }
})

let putDeviceMaintenance: (req: ApiRequest, res: Response) => unknown
, deleteDeviceMaintenance: (req: ApiRequest, res: Response) => unknown
try {
  const controller = await importFresh(
    new URL('../../../lib/units/api/controllers/devices.js', import.meta.url)
  )
  putDeviceMaintenance = controller.putDeviceMaintenance
  deleteDeviceMaintenance = controller.deleteDeviceMaintenance
}
finally {
  restoreDb()
}

async function call(
  handler: (req: ApiRequest, res: Response) => unknown
, body?: unknown
) {
  const sent: [string, Buffer][] = []
  let response: {status: number, body: Record<string, unknown>} | undefined
  const req = {
    swagger: {params: {serial: {value: 'phone'}, maintenance: {value: body}}}
  , user: {email: 'admin@example.test', name: 'Admin', privilege: 'admin'}
  , options: {pushdev: {send: (message: [string, Buffer]) => sent.push(message)}}
  }
  const res = {
    statusCode: 200
  , status(code: number) {
      this.statusCode = code
      return this
    }
  , json(json: Record<string, unknown>) {
      response = {status: this.statusCode, body: json}
    }
  }
  await handler(req as unknown as ApiRequest, res as unknown as Response)
  const messages = sent.map(([channel, data]) => {
    const envelope = wire.Envelope.decode(data)
    assert.equal(envelope.type, wire.DeviceMaintenanceMessage.$code)
    return {channel, message: wire.DeviceMaintenanceMessage.decode(envelope.message)}
  })
  return {response: response!, messages}
}

describe('API device maintenance', function() {
  beforeEach(function() {
    writes.length = 0
    row = {serial: 'phone', group: {id: 'common'}}
  })

  it('flags the device as the administrator, with the reason, and tells its group', async() => {
    const before = Date.now()
    const {response, messages} = await call(putDeviceMaintenance, {reason: '  Stuck dialog  '})

    assert.equal(response.status, 200)
    const maintenance = writes[0]![1] as
      {email: string, name: string, reason: string, since: number}
    assert.equal(writes[0]![0], 'phone')
    assert.deepEqual({...maintenance, since: 0}
      , {email: 'admin@example.test', name: 'Admin', reason: 'Stuck dialog', since: 0})
    assert.ok(maintenance.since >= before && maintenance.since <= Date.now())
    assert.deepEqual(response.body.maintenance, maintenance)

    assert.equal(messages.length, 1)
    assert.equal(messages[0]!.channel, wireutil.global)
    assert.equal(messages[0]!.message.serial, 'phone')
    assert.equal(messages[0]!.message.groupId, 'common')
    assert.equal(messages[0]!.message.email, 'admin@example.test')
    assert.equal(messages[0]!.message.reason, 'Stuck dialog')
    assert.equal(messages[0]!.message.since, maintenance.since)
  })

  it('clears the flag and tells the group without an email', async function() {
    const {response, messages} = await call(deleteDeviceMaintenance)
    assert.equal(response.status, 200)
    assert.deepEqual(writes, [['phone', null]])
    assert.equal(response.body.maintenance, null)
    assert.equal(messages[0]!.message.groupId, 'common')
    assert.ok(!messages[0]!.message.email)
  })

  it('refuses a missing, blank or overlong reason without writing', async function() {
    for (const body of [undefined, {}, {reason: '   '}, {reason: 7}, {reason: 'x'.repeat(501)}]) {
      const {response, messages} = await call(putDeviceMaintenance, body)
      assert.equal(response.status, 400, JSON.stringify(body))
      assert.deepEqual(messages, [])
    }
    assert.deepEqual(writes, [])
  })

  it('answers 404 for an unknown device and tells nobody', async function() {
    row = null
    const {response, messages} = await call(putDeviceMaintenance, {reason: 'x'})
    assert.equal(response.status, 404)
    assert.deepEqual(messages, [])
  })

  // The security handler only refuses non-administrators an operation tagged admin
  it('keeps both operations to administrators', function() {
    const spec = loadYaml(fs.readFileSync(
      new URL('../../../lib/units/api/swagger/api_v1.yaml', import.meta.url), 'utf8'
    )) as {paths: Record<string, Record<string, {tags?: string[]}>>}
    const path = spec.paths['/devices/{serial}/maintenance']!
    assert.deepEqual(path.put!.tags, ['admin'])
    assert.deepEqual(path.delete!.tags, ['admin'])
  })
})
