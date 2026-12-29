import EventEmitter from 'node:events'

import {expect} from 'chai'
import type {Response} from 'express'

import type {ApiRequest} from '../../../lib/types/units-api.js'
import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'
import {unhandledRejections} from '../../helpers/unhandled-rejections.mts'

type Handler = (req: ApiRequest, res: Response) => unknown

const dbapi: Record<string, (...args: any[]) => unknown> = {}
const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: dbapi})
let devices: Record<string, Handler>, users: Record<string, Handler>
, groups: Record<string, Handler>, user: Record<string, Handler>
const restores = [restoreDb
, mockModule(new URL('../../../lib/util/adbutil.js', import.meta.url), {default: () => ({util: {
    parsePublicKey: async() => {
      throw new Error('bad key')
    }
  }})})
]
try {
  const lockutil = await importFresh(new URL('../../../lib/util/lockutil.js', import.meta.url))
  restores.push(mockModule(new URL('../../../lib/util/lockutil.js', import.meta.url)
  , {default: lockutil.default}))
  user = await importFresh(
    new URL('../../../lib/units/api/controllers/user.js', import.meta.url))
  devices = await importFresh(
    new URL('../../../lib/units/api/controllers/devices.js', import.meta.url))
  users = await importFresh(
    new URL('../../../lib/units/api/controllers/users.js', import.meta.url))
  restores.push(mockModule(new URL('../../../lib/units/api/controllers/users.js', import.meta.url)
  , {getUserByEmail() {}, getUserInfo: (_req: ApiRequest, email: string) =>
      dbapi.getUserInfo!(email)}))
  groups = await importFresh(
    new URL('../../../lib/units/api/controllers/groups.js', import.meta.url))
}
finally {
  restores.forEach(restore => restore())
}

const wait = () => new Promise(resolve => setTimeout(resolve, 5))
const channelRouter = new EventEmitter()

function call(handler: Handler, params: Record<string, unknown> = {}, body: object = {}) {
  return new Promise<{status: number, body: any}>(function(resolve) {
    const swagger: Record<string, {value: unknown}> = {}
    for (const name of ['fields', 'target', 'id', 'serial', 'present', 'booked', 'annotated'
      , 'controlled', 'groupOwner', 'bookable', 'adb']) {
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

  const once = (changes: object = {}) => ({id: 'group', name: 'group', class: 'once'
    , owner: {email: 'me'}, devices: [], users: ['me'], repetitions: 0
    , dates: [{start: new Date(1000), stop: new Date(2000)}], ...changes})
  const lockGroup = (group: object) => async(_email: string, id: string) =>
    ({replaced: 1, changes: [{new_val: {...group, id}}]})

  // Logs when a device or user is locked and when its change is done
  function givenLock(name: string, key: string, busy?: string) {
    dbapi[name] = async(...args: string[]) => {
      const id = args.at(-1)!
      log.push('lock ' + id)
      return id === busy ? {replaced: 0, locked: true} :
        {replaced: 1, changes: [{new_val: {[key]: id, group: {origin: 'root'}}}]}
    }
  }
  async function done(entry: string) {
    await wait()
    log.push(entry)
  }

  function givenBookableDevices(busy?: string) {
    givenLock('lockBookableDevice', 'serial', busy)
    Object.assign(dbapi, {
      lockGroupByOwner: lockGroup(once({devices: ['zero']}))
    , lockGroup: async() => ({replaced: 1})
    , getTransientGroups: async() => [once({id: 'other', name: 'other', devices: ['taken']})]
    , async addGroupDevices(group: {devices: string[]}, serials: string[]) {
        await done('added ' + serials)
        return {...group, devices: group.devices.concat(serials)}
      }
    })
  }

  it('addGroupDevices should add one by one to the group it got last', async function() {
    givenBookableDevices()
    const {status, body} = await call(groups.addGroupDevices!, {id: 'group'}
    , {serials: 'one,zero,two'})
    expect(status).to.equal(200)
    expect(body.group.devices).to.eql(['zero', 'one', 'two'])
    expect(log).to.eql(['lock one', 'added one', 'lock two', 'added two'])
  })

  it('addGroupDevices should stop at a conflict and tell it', async function() {
    givenBookableDevices()
    const {status, body} = await call(groups.addGroupDevices!, {id: 'group'}
    , {serials: 'one,taken,two'})
    expect(status).to.equal(409)
    expect(body.conflicts).to.have.length(1)
    expect(body.conflicts[0]).to.include({group: 'other'})
    expect(body.conflicts[0].devices).to.eql(['taken'])
    await wait()
    expect(log).to.eql(['lock one', 'added one', 'lock taken'])
  })

  it('addGroupDevices should stop at a busy device', async function() {
    givenBookableDevices('one')
    expect((await call(groups.addGroupDevices!, {id: 'group'}, {serials: 'one,two'})).status)
      .to.equal(503)
    await wait()
    expect(log).to.eql(['lock one'])
  })

  it('addGroupDevices should answer when the quota is reached', async function() {
    givenBookableDevices()
    dbapi.addGroupDevices = () => Promise.reject('quota is reached')
    expect((await call(groups.addGroupDevices!, {id: 'group'}, {serials: 'one,two'})).status)
      .to.equal(403)
    await wait()
    expect(log).to.eql(['lock one'])
  })

  function givenGroupUsers(busy?: string) {
    givenLock('lockUser', 'email', busy)
    Object.assign(dbapi, {
      lockGroupByOwner: lockGroup(once({users: ['me', 'one', 'two', 'root']}))
    , getRootGroup: async() => ({owner: {email: 'root'}})
    , getGroup: async() => once()
    , isRemoveGroupUserAllowed: async() => true
    , addGroupUser: (_id: string, email: string) => done('added ' + email)
    , removeGroupUser: (_id: string, email: string) => done('removed ' + email)
    })
  }

  it('addGroupUsers should go one by one and stop at a busy user', async function() {
    givenGroupUsers()
    expect((await call(groups.addGroupUsers!, {id: 'group'}, {emails: 'a,one,b'})).status)
      .to.equal(200)
    expect(log).to.eql(['lock a', 'added a', 'lock b', 'added b'])

    log.length = 0
    givenGroupUsers('b')
    expect((await call(groups.addGroupUsers!, {id: 'group'}, {emails: 'a,b,c'})).status)
      .to.equal(503)
    await wait()
    expect(log).to.eql(['lock a', 'added a', 'lock b'])
  })

  it('removeGroupUsers should go one by one and stop at a busy user', async function() {
    givenGroupUsers()
    expect((await call(groups.removeGroupUsers!, {id: 'group'})).status).to.equal(200)
    expect(log).to.eql(['lock one', 'removed one', 'lock two', 'removed two'])

    log.length = 0
    givenGroupUsers('one')
    expect((await call(groups.removeGroupUsers!, {id: 'group'})).status).to.equal(503)
    await wait()
    expect(log).to.eql(['lock one'])
  })

  it('removeGroupUsers should refuse the owners and unknown users', async function() {
    givenGroupUsers()
    expect((await call(groups.removeGroupUsers!, {id: 'group'}, {emails: 'me,root'})).status)
      .to.equal(403)
    expect((await call(groups.removeGroupUsers!, {id: 'group'}, {emails: 'nobody'})).status)
      .to.equal(404)
    expect(log).to.eql([])
  })

  it('deleteGroups should go one by one', async function() {
    dbapi.lockGroupByOwner = lockGroup(once())
    const {body} = await call(groups.deleteGroups!, {}, {ids: 'a,b'})
    expect(body.description).to.equal('Deleted (groups)')
    expect(log).to.eql(['deleteUserGroup a', 'deleteUserGroup b'])
  })

  it('deleteGroups should keep a bookable group with a booked device', async function() {
    dbapi.lockGroupByOwner = lockGroup(once({class: 'bookable', devices: ['one', 'two', 'three']}))
    dbapi.isDeviceBooked = async(serial: string) => {
      await done('checked ' + serial)
      return serial === 'two'
    }
    expect((await call(groups.deleteGroups!, {}, {ids: 'a'})).status).to.equal(403)
    await wait()
    expect(log).to.eql(['checked one', 'checked two'])

    dbapi.isDeviceBooked = async() => false
    expect((await call(groups.deleteGroups!, {}, {ids: 'a'})).status).to.equal(200)
    expect(log.at(-1)).to.equal('deleteUserGroup a')
  })

  it('getGroupUsers and getGroupDevices should keep the order of the group', async function() {
    const slowFirst = async(id: string) => {
      await new Promise(resolve => setTimeout(resolve, id === 'one' ? 10 : 1))
      return id
    }
    dbapi.getUserGroup = async() => once({users: ['one', 'two'], devices: ['one', 'two']})
    dbapi.getUserInfo = async(email: string) => ({email: await slowFirst(email)})
    dbapi.loadDeviceBySerial = async(serial: string) => ({serial: await slowFirst(serial)})
    expect((await call(groups.getGroupUsers!)).body.users).to.eql([{email: 'one'}, {email: 'two'}])
    expect((await call(groups.getGroupDevices!, {fields: 'serial'})).body.devices)
      .to.eql([{serial: 'one'}, {serial: 'two'}])
  })

  it('getGroupUsers and getGroupDevices should fail when one is missing', async function() {
    dbapi.getUserGroup = async() => once({users: ['one', 'ghost'], devices: ['one', 'ghost']})
    dbapi.getUserInfo = async(email: string) => email === 'ghost' ? false : {email}
    dbapi.loadDeviceBySerial = async(serial: string) => serial === 'ghost' ? null : {serial}
    expect((await call(groups.getGroupUsers!)).status).to.equal(500)
    expect((await call(groups.getGroupDevices!)).status).to.equal(500)
  })

  function givenPendingGroup() {
    Object.assign(dbapi, {
      lockGroupByOwner: lockGroup(once({state: 'pending', privilege: 'user', devices: ['one']}))
    , loadUser: async() => ({groups: {quotas: {repetitions: 5}}})
    , getTransientGroups: async() => [once({id: 'other', devices: ['one']
      , dates: [{start: new Date(5000), stop: new Date(6000)}]})]
    , async updateUserGroup(group: object, data: object) {
        await done('updated')
        return {...group, ...data}
      }
    , unlockGroup: async(id: string) => log.push('unlock ' + id)
    })
  }

  it('updateGroup should hold the lock until the group is saved', async function() {
    givenPendingGroup()
    const {status, body} = await call(groups.updateGroup!, {id: 'group'}, {name: 'new'})
    await wait()
    expect(status).to.equal(200)
    expect(body.group.name).to.equal('new')
    expect(log).to.eql(['updated', 'unlock group'])
  })

  it('updateGroup should refuse a wrong schedule and a conflict', async function() {
    givenPendingGroup()
    expect((await call(groups.updateGroup!, {id: 'group'}, {repetitions: 9})).status).to.equal(400)
    const {status, body} = await call(groups.updateGroup!, {id: 'group'}
    , {stopTime: new Date(5500).toISOString()})
    await wait()
    expect(status).to.equal(409)
    expect(body.conflicts).to.have.length(1)
    expect(log).to.eql(['unlock group', 'unlock group'])
  })

  it('updateGroup should answer 500 when saving fails', async function() {
    givenPendingGroup()
    dbapi.updateUserGroup = async() => {
      throw new Error('db is down')
    }
    expect((await call(groups.updateGroup!, {id: 'group'}, {name: 'new'})).status).to.equal(500)
    await wait()
    expect(log).to.eql(['unlock group'])
  })

  it('getGroupDevices should leave out bookable devices with a conflict', async function() {
    dbapi.getUserGroup = async() => once()
    dbapi.loadBookableDevices = async() => ['one', 'taken', 'two'].map(serial => ({serial}))
    dbapi.getTransientGroups = async() => [once({id: 'other', devices: ['taken']})]
    expect((await call(groups.getGroupDevices!, {bookable: true, fields: 'serial'})).body.devices)
      .to.eql([{serial: 'one'}, {serial: 'two'}])
  })

  ;([
    [{class: 'nope'}, 400, 'Bad Request (Invalid class)']
  , [{startTime: 'x'}, 400, 'Bad Request (Invalid startTime format)']
  , [{stopTime: 'x'}, 400, 'Bad Request (Invalid stopTime format)']
  , [{startTime: '2026-01-02', stopTime: '2026-01-01'}, 400
    , 'Bad Request (Invalid life time: startTime >= stopTime)']
  , [{class: 'hourly', startTime: '2026-01-01', stopTime: '2026-01-02'}, 400
    , 'Bad Request (Invalid Life time & class combination: life time > class duration)']
  , [{repetitions: 1}, 400, 'Bad Request (Invalid class & repetitions combination)']
  , [{class: 'daily'}, 400, 'Bad Request (Invalid class & repetitions combination)']
  , [{class: 'daily', repetitions: 9}, 400, 'Bad Request (Invalid repetitions value)']
  , [{class: 'daily', repetitions: 2}, 201, 'Created']
  ] as const).forEach(function([request, status, description]) {
    it(`createGroup should answer ${status} for ${JSON.stringify(request)}`, async function() {
      dbapi.loadUser = async() => ({groups: {quotas: {repetitions: 5}}})
      dbapi.createUserGroup = async() => once()
      const answer = await call(groups.createGroup!, {}, request)
      expect(answer.status).to.equal(status)
      expect(answer.body.description).to.equal(description)
    })
  })

  // Like a RethinkDB cursor, it takes a callback or returns a promise, and needs its `this`
  const cursor = (rows: object[]) => ({
    rows
  , toArray(callback?: (err: null, rows: object[]) => void) {
      if (callback) {
        callback(null, this.rows)
        return null
      }
      return Promise.resolve(this.rows)
    }
  })

  it('should list the devices and access tokens of the user', async function() {
    dbapi.loadUserDevices = async() => cursor([{serial: 'one'}, {serial: 'two'}])
    dbapi.loadAccessTokens = async() => cursor([{id: '1', title: 'a', jwt: 'secret'}
      , {id: '2', title: 'b', jwt: 'secret'}])
    expect((await call(user.getUserDevices!, {fields: 'serial'})).body.devices)
      .to.eql([{serial: 'one'}, {serial: 'two'}])
    expect((await call(user.getUserAccessTokens!)).body.titles).to.eql(['a', 'b'])
    expect((await call(user.getAccessTokens!)).body.tokens)
      .to.eql([{id: '1', title: 'a'}, {id: '2', title: 'b'}])
  })

  it('addAdbPublicKey should survive a failure to answer about an invalid key', async function() {
    const answers: unknown[] = []
    const res = {
      status: () => res
    , json(body: {description: string}) {
        answers.push(body.description)
        if (answers.length === 1) {
          throw new Error('cannot answer')
        }
      }
    }
    expect(await unhandledRejections(function() {
      user.addAdbPublicKey!({swagger: {params: {adb: {value: {publickey: 'x'}}}}
        , user: {email: 'me'}} as unknown as ApiRequest, res as unknown as Response)
    })).to.eql([])
    expect(answers).to.eql(['Bad Request (invalid adb public key: bad key)'
    , 'Internal Server Error'])
  })
})
