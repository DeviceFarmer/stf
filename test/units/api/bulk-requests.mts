import EventEmitter from 'node:events'

import {expect} from 'chai'
import type {Response} from 'express'

import type {ApiRequest} from '../../../lib/types/units-api.js'
import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

type Handler = (req: ApiRequest, res: Response) => unknown

const dbapi: Record<string, (...args: any[]) => unknown> = {}
const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: dbapi})
let devices: Record<string, Handler>, users: Record<string, Handler>
, restoreLocks: (() => void) | undefined
try {
  const lockutil = await importFresh(new URL('../../../lib/util/lockutil.js', import.meta.url))
  restoreLocks = mockModule(new URL('../../../lib/util/lockutil.js', import.meta.url)
  , {default: lockutil.default})
  devices = await importFresh(
    new URL('../../../lib/units/api/controllers/devices.js', import.meta.url))
  users = await importFresh(
    new URL('../../../lib/units/api/controllers/users.js', import.meta.url))
}
finally {
  restoreLocks?.()
  restoreDb()
}

const wait = () => new Promise(resolve => setTimeout(resolve, 5))
const channelRouter = new EventEmitter()

function call(handler: Handler, params: Record<string, unknown> = {}, body: object = {}) {
  return new Promise<{status: number, body: any}>(function(resolve) {
    const swagger: Record<string, {value: unknown}> = {}
    for (const name of ['fields', 'target', 'id', 'serial', 'present', 'booked', 'annotated'
      , 'controlled', 'groupOwner']) {
      swagger[name] = {value: params[name]}
    }
    let status = 200
    handler({swagger: {params: swagger}, body, options: {channelRouter, pushdev: {send() {}}}
      , user: {email: 'me', privilege: 'admin', groups: {subscribed: ['root']}, settings: {}}
      } as unknown as ApiRequest
    , {
        status(code: number) {
          status = code
          return this
        }
      , json: (json: unknown) => resolve({status, body: json})
      } as unknown as Response)
  })
}

describe('API requests for many objects', function() {
  const log: string[] = []

  beforeEach(function() {
    log.length = 0
    Object.keys(dbapi).forEach(name => delete dbapi[name])
    let running = 0
    ;['removeUserAccessTokens', 'deleteUserGroup', 'removeGroupUser'
      , 'removeGroupDevices', 'deleteDevice', 'deleteUser'].forEach(function(name) {
      dbapi[name] = async(...args: any[]) => {
        log.push((running++ ? 'at the same time: ' : '') + name + ' ' +
          args.map(arg => arg.id || arg).join(' '))
        await wait()
        --running
      }
    })
    for (const name of ['unlockUser', 'unlockDevice', 'unlockGroup']) {
      dbapi[name] = async() => {}
    }
  })

  function givenUsers(groups: {id: string, owner: string}[], busy?: string) {
    dbapi.lockUser = async(email: string) => email === busy ? {replaced: 0, locked: true} :
      {replaced: 1, changes: [{new_val: {email, group: 'channel'}}]}
    dbapi.getGroupsByUser = async() => groups.map(({id, owner}) => ({id, owner: {email: owner}}))
    dbapi.lockGroupByOwner = async(_owner: string, id: string) =>
      ({replaced: 1, changes: [{new_val: {id}}]})
  }

  // Which users go, by the groups they are in and the groupOwner filter
  const own = {id: 'own', owner: 'bob'}
  const other = {id: 'other', owner: 'me'}
  ;([
    [[], undefined, true], [[], true, false], [[], false, false]
  , [[own], undefined, true], [[own], true, true], [[own], false, false]
  , [[other], undefined, true], [[other], true, false], [[other], false, true]
  , [[own, other], undefined, true], [[own, other], true, true], [[own, other], false, false]
  , [[other, own], false, false]
  ] as const).forEach(function([groups, groupOwner, deleted]) {
    it(`deleteUsers with groupOwner=${groupOwner} should ${deleted ? 'delete' : 'keep'} a user in ${
      JSON.stringify(groups.map(group => group.id))}`, async function() {
      givenUsers([...groups])
      const {status, body} = await call(users.deleteUsers!, {groupOwner}, {emails: 'bob'})
      expect(status).to.equal(200)
      expect(body.description).to.equal(deleted ? 'Deleted (users)' : 'Unchanged (users)')
      expect(log).to.eql(!deleted ? [] : [
        ...groups.map(({id}) => id === 'own' ? 'deleteUserGroup own' : 'removeGroupUser other bob')
      , 'removeUserAccessTokens bob'
      , 'deleteUser bob'
      ])
    })
  })

  it('deleteUsers should go one by one and stop at a busy user', async function() {
    givenUsers([], 'busy')
    const {status} = await call(users.deleteUsers!, {}, {emails: 'one,two,busy,never'})
    expect(status).to.equal(503)
    await wait()
    expect(log).to.eql(['removeUserAccessTokens one', 'deleteUser one'
    , 'removeUserAccessTokens two', 'deleteUser two'])
  })

  it('deleteDevices should go one by one and leave the groups first', async function() {
    const root = {id: 'root', class: 'bookable', owner: {email: 'me'}, devices: ['one', 'two']}
    const device = (serial: string) => ({serial, present: false, owner: null
      , group: {...root, origin: 'root'}})
    dbapi.lockDeviceByOrigin = async(_groups: string[], serial: string) =>
      ({replaced: 1, changes: [{new_val: device(serial)}]})
    dbapi.loadDeviceBySerial = async(serial: string) => device(serial)
    dbapi.getDeviceTransientGroups = async() => ['a', 'b'].map(id => ({id, owner: {email: 'me'}}))
    dbapi.lockGroupByOwner = async(_owner: string, id: string) =>
      ({replaced: 1, changes: [{new_val: {...root, id, class: 'once'}}]})
    const {status, body} = await call(devices.deleteDevices!, {}, {serials: 'one,two'})
    expect(status).to.equal(200)
    expect(body.description).to.equal('Deleted (devices)')
    expect(log).to.eql(['one', 'two'].flatMap(serial => [`removeGroupDevices a ${serial}`
    , `removeGroupDevices b ${serial}`, `removeGroupDevices root ${serial}`
    , `deleteDevice ${serial}`]))
  })

  function givenOriginGroup(booked?: string) {
    dbapi.lockGroupByOwner = async() => ({replaced: 1, changes: [{new_val:
      {id: 'group', class: 'bookable', devices: []}}]})
    dbapi.lockDeviceByOrigin = async(_groups: string[], serial: string) => {
      log.push('lock ' + serial)
      return {replaced: 1, changes: [{new_val: {serial}}]}
    }
    dbapi.isUpdateDeviceOriginGroupAllowed = async(serial: string) => serial !== booked
    dbapi.loadDeviceBySerial = async(serial: string) => ({serial})
    dbapi.askUpdateDeviceOriginGroup = async(serial: string, _group: object, signature: string) => {
      await wait()
      log.push('moved ' + serial)
      channelRouter.emit(wireutil.global, wireutil.global
      , wireutil.envelope(new wire.DeviceOriginGroupMessage(signature)))
    }
  }

  it('addOriginGroupDevices should move the devices one by one', async function() {
    givenOriginGroup()
    const {status, body} = await call(devices.addOriginGroupDevices!, {id: 'group'
      , fields: 'serial'}, {serials: 'one,two'})
    expect(status).to.equal(200)
    expect(body.devices).to.eql([{serial: 'one'}, {serial: 'two'}])
    expect(log).to.eql(['lock one', 'moved one', 'lock two', 'moved two'])
    expect(channelRouter.eventNames()).to.eql([])
  })

  it('addOriginGroupDevices should stop at a booked device', async function() {
    givenOriginGroup('two')
    const {status} = await call(devices.addOriginGroupDevices!, {id: 'group'}
    , {serials: 'one,two,three'})
    expect(status).to.equal(403)
    await wait()
    expect(log).to.eql(['lock one', 'moved one', 'lock two'])
  })

  it('getDeviceBookings should leave out the origin groups', async function() {
    dbapi.loadDevice = async() => ({toArray: async() => [{}]})
    dbapi.getDeviceGroups = async() =>
      ['bookable', 'once', 'standard', 'daily'].map(name => ({id: name, class: name}))
    const ids = (list: {id: string}[]) => list.map(({id}) => id)
    expect(ids((await call(devices.getDeviceBookings!, {fields: 'id'})).body.bookings))
      .to.eql(['once', 'daily'])
    expect(ids((await call(devices.getDeviceGroups!, {fields: 'id'})).body.groups))
      .to.eql(['bookable', 'once', 'standard', 'daily'])
  })

  it('getDevices should leave out booked devices from the standardizable ones', async function() {
    dbapi.loadDevicesByOrigin = async() => ['one', 'two', 'three', 'four'].map(serial => ({serial}))
    dbapi.getTransientGroups = async() => [{devices: ['two']}, {devices: ['four', 'two']}]
    const {body} = await call(devices.getDevices!, {target: 'standardizable', fields: 'serial'})
    expect(body.devices).to.eql([{serial: 'one'}, {serial: 'three'}])
  })
})
