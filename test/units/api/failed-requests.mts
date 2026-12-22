import EventEmitter from 'node:events'

import {expect} from 'chai'
import type {Response} from 'express'
import sinon from 'sinon'

import type {ApiRequest} from '../../../lib/types/units-api.js'
import logger from '../../../lib/util/logger.js'
import wire from '../../../lib/wire/index.js'
import wireutil from '../../../lib/wire/util.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'
import {unhandledRejections} from '../../helpers/unhandled-rejections.mts'

type Handler = (req: ApiRequest, res: Response) => unknown
type Database = Record<string, (...args: any[]) => unknown>

const dbapi: Database = {}
const usersapi = {getUserInfo: sinon.stub(), getUserByEmail: sinon.stub()}
const controllers: Record<string, Record<string, Handler>> = {}

// The modules get a database that each test fills in, and must not share one with other suites
const restore = [
  mockModule(new URL('../../../lib/db/api.js', import.meta.url), {default: dbapi})
, mockModule(new URL('../../../lib/util/adbutil.js', import.meta.url), {default: () => ({})})
]
try {
  const lockutil = await importFresh(new URL('../../../lib/util/lockutil.js', import.meta.url))
  restore.push(mockModule(new URL('../../../lib/util/lockutil.js', import.meta.url)
  , {default: lockutil.default}))
  controllers.user = await importFresh(
    new URL('../../../lib/units/api/controllers/user.js', import.meta.url))
  restore.push(mockModule(new URL('../../../lib/units/api/controllers/user.js', import.meta.url)
  , {}))
  controllers.users = await importFresh(
    new URL('../../../lib/units/api/controllers/users.js', import.meta.url))
  controllers.devices = await importFresh(
    new URL('../../../lib/units/api/controllers/devices.js', import.meta.url))
  restore.push(mockModule(new URL('../../../lib/units/api/controllers/users.js', import.meta.url)
  , usersapi))
  controllers.groups = await importFresh(
    new URL('../../../lib/units/api/controllers/groups.js', import.meta.url))
}
finally {
  restore.forEach(undo => undo())
}

const fail = async() => {
  throw new Error('db is down')
}
const user = {email: 'me@example.com', name: 'me', group: 'my-channel', privilege: 'admin'
  , groups: {subscribed: ['root']}, settings: {}}
const lifeTime = {start: new Date(1000), stop: new Date(2000)}

function group(changes: object = {}) {
  return {id: 'group', name: 'group', class: 'once', owner: {email: user.email, name: user.name}
    , devices: ['one'], users: [user.email], dates: [lifeTime], repetitions: 0, ...changes}
}

function cursor(rows: unknown[] | Error) {
  return {toArray(callback?: (err: Error | null, rows?: unknown[]) => void) {
    const result = rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows)
    if (callback) {
      result.then(found => callback(null, found), callback)
      return null
    }
    return result
  }}
}

const locked = (what: object) => async() => ({replaced: 1, changes: [{new_val: what}]})

describe('API requests that fail', function() {
  let errors: string[], channelRouter: EventEmitter

  function collectErrors(entry: {priority: number, message: string}) {
    if (entry.priority === logger.Level.ERROR) {
      errors.push(entry.message.split('\n')[0]!)
    }
  }

  beforeEach(function() {
    Object.keys(dbapi).forEach(name => delete dbapi[name])
    Object.assign(dbapi, {unlockUser: async() => {}, unlockGroup: async() => {}
      , unlockDevice: async() => {}})
    usersapi.getUserInfo.reset()
    channelRouter = new EventEmitter()
    errors = []
    logger.on('entry', collectErrors)
  })

  afterEach(function() {
    logger.removeListener('entry', collectErrors)
  })

  // Returns the answers, of which there must be one, and the failures nobody handled
  async function call(handler: Handler, params: object = {}, body: object = {}) {
    const answers: {status: number, body: Record<string, unknown>}[] = []
    const unhandled = await unhandledRejections(async function() {
      const swagger: Record<string, {value: unknown}> = {}
      for (const name of ['fields', 'present', 'booked', 'annotated', 'controlled', 'target'
        , 'groupOwner', 'bookable', 'id', 'serial', 'email']) {
        swagger[name] = {value: (params as Record<string, unknown>)[name]}
      }
      let status = 200
      const res = {
        status(code: number) {
          status = code
          return this
        }
      , json(json: Record<string, unknown>) {
          if (answers.length) {
            throw new Error('Cannot set headers after they are sent to the client')
          }
          answers.push({status, body: json})
        }
      }
      handler({swagger: {params: swagger}, user: {...user}, body
        , options: {channelRouter, pushdev: {send() {}}}} as unknown as ApiRequest
      , res as unknown as Response)
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    return {answers, unhandled}
  }

  async function expectServerError(handler: Handler, params?: object, body?: object) {
    const {answers, unhandled} = await call(handler, params, body)
    expect(unhandled).to.eql([])
    expect(answers).to.eql(
      [{status: 500, body: {success: false, description: 'Internal Server Error'}}])
    expect(errors).to.have.length(1)
    expect(errors[0]).to.include('db is down')
  }

  const cases: [string, string, string, Database, object?, object?][] = [
    ['devices', 'getDevices', 'reading the groups', {
      loadDevicesByOrigin: async() => [], getTransientGroups: fail}, {target: 'standardizable'}]
  , ['devices', 'getDeviceGroups', 'reading the groups', {
      loadDevice: async() => cursor([{}]), getDeviceGroups: fail}]
  , ['devices', 'getDeviceBookings', 'reading the groups', {
      loadDevice: async() => cursor([{}]), getDeviceGroups: fail}]
  , ['devices', 'removeOriginGroupDevices', 'locking the group', {lockGroupByOwner: fail}]
  , ['devices', 'removeOriginGroupDevices', 'reading the root group', {
      lockGroupByOwner: locked(group()), getRootGroup: fail}]
  , ['devices', 'addOriginGroupDevices', 'asking for the change', {
      lockGroupByOwner: locked(group({class: 'bookable', devices: []}))
    , lockDeviceByOrigin: locked({serial: 'one'})
    , isUpdateDeviceOriginGroupAllowed: async() => true
    , askUpdateDeviceOriginGroup: fail}, {}, {serials: 'one'}]
  , ['users', 'updateUsersAlertMessage', 'locking the user', {lockUser: fail}]
  , ['users', 'updateUsersAlertMessage', 'reading the current message', {
      lockUser: locked(user), updateUsersAlertMessage: async() => ({unchanged: 1})
    , loadUser: fail}]
  , ['groups', 'getGroupDevice', 'reading the device', {
      getUserGroup: async() => group(), loadDeviceBySerial: fail}, {serial: 'one'}]
  , ['groups', 'getGroupDevices', 'reading a device', {
      getUserGroup: async() => group(), loadDeviceBySerial: fail}]
  , ['groups', 'getGroupDevices', 'reading the bookable devices', {
      getUserGroup: async() => group(), loadBookableDevices: fail}, {bookable: true}]
  , ['groups', 'getGroupDevices', 'reading the conflicts', {
      getUserGroup: async() => group(), loadBookableDevices: async() => []
    , getTransientGroups: fail}, {bookable: true}]
  , ['groups', 'createGroup', 'reading the quotas', {loadUser: fail}]
  , ['groups', 'createGroup', 'saving the group', {
      loadUser: async() => ({groups: {quotas: {repetitions: 0}}}), createUserGroup: fail}]
  , ['user', 'getAccessTokens', 'reading the rows', {
      loadAccessTokens: async() => cursor(new Error('db is down'))}]
  , ['user', 'deleteAccessToken', 'deleting the token', {
      loadAccessToken: async() => ({email: user.email}), removeAccessToken: fail}]
  ]
  cases.forEach(function([controller, name, step, database, params, body]) {
    it(name + ' should answer when ' + step + ' fails', async function() {
      Object.assign(dbapi, database)
      await expectServerError(controllers[controller]![name]!, params, body)
      expect(channelRouter.eventNames()).to.eql([])
    })
  })

  it('getGroupUsers should answer when reading a user fails', async function() {
    dbapi.getUserGroup = async() => group()
    usersapi.getUserInfo.callsFake(fail)
    await expectServerError(controllers.groups!.getGroupUsers!)
  })

  it('addOriginGroupDevices should answer when reading the moved device fails', async function() {
    Object.assign(dbapi, {
      lockGroupByOwner: locked(group({class: 'bookable', devices: []}))
    , lockDeviceByOrigin: locked({serial: 'one'})
    , isUpdateDeviceOriginGroupAllowed: async() => true
    , async askUpdateDeviceOriginGroup(_serial: string, _group: object, signature: string) {
        setImmediate(() => channelRouter.emit(wireutil.global, wireutil.global
        , wireutil.envelope(new wire.DeviceOriginGroupMessage(signature))))
      }
    , loadDeviceBySerial: fail
    })
    await expectServerError(controllers.devices!.addOriginGroupDevices!, {}, {serials: 'one'})
  })

  it('deleteUsers should answer once when the user is the caller', async function() {
    const {answers, unhandled} = await call(
      controllers.users!.deleteUsers!, {}, {emails: user.email})
    expect(unhandled).to.eql([])
    expect(answers).to.eql(
      [{status: 403, body: {success: false, description: 'Forbidden (users)'}}])
    expect(errors).to.eql([])
  })

  it('should log a lock that cannot be released', async function() {
    Object.assign(dbapi, {
      lockGroupByOwner: locked(group({class: 'bookable', devices: []}))
    , lockDeviceByOrigin: locked({serial: 'one'})
    , isUpdateDeviceOriginGroupAllowed: async() => false
    , unlockGroup: fail
    , unlockDevice: fail
    })
    const {answers, unhandled} = await call(
      controllers.devices!.addOriginGroupDevices!, {}, {serials: 'one'})
    expect(unhandled).to.eql([])
    expect(answers.map(answer => answer.status)).to.eql([403])
    expect(errors).to.eql(['Unable to unlock device "one" Error: db is down'
    , 'Unable to unlock group "group" Error: db is down'])

    errors.length = 0
    Object.assign(dbapi, {lockUser: locked(user), unlockUser: fail
      , updateUsersAlertMessage: async() => ({changes: [{new_val: user}]})})
    expect((await call(controllers.users!.updateUsersAlertMessage!)).unhandled).to.eql([])
    expect(errors).to.eql(['Unable to unlock user "me@example.com" Error: db is down'])
  })
})
