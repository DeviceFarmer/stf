import EventEmitter from 'node:events'

import {expect} from 'chai'
import sinon from 'sinon'

import logger from '../../lib/util/logger.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

type Feed = (err: Error | null, data?: object) => unknown

// Every stub returns a native promise, so a rejection nobody handles would end the process
const dbapi = {
  unlockBookingObjects: sinon.stub()
, getReadyGroupsOrderByIndex: sinon.stub()
, adminLockGroup: sinon.stub()
, adminUnlockGroup: sinon.stub()
, deleteUserGroup: sinon.stub()
, updateDeviceCurrentGroup: sinon.stub()
, updateDeviceGroupName: sinon.stub()
, updateDeviceOriginGroup: sinon.stub()
, getRootGroup: sinon.stub()
, updateDeviceCurrentGroupFromOrigin: sinon.stub()
, loadDeviceBySerial: sinon.stub()
, getGroup: sinon.stub()
, addOriginGroupDevice: sinon.stub()
, removeOriginGroupDevice: sinon.stub()
}
const db = {run: sinon.stub()}
const lifecycle = {ending: false, observe() {}, fatal() {}}

async function load(path: string) {
  const restore = [
    mockModule(new URL('../../lib/db/api.js', import.meta.url), {default: dbapi})
  , mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: db})
  , mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: lifecycle})
  ]
  try {
    return (await importFresh(
      new URL('../../lib/units/groups-engine/' + path, import.meta.url))).default
  }
  finally {
    restore.forEach(undo => undo())
  }
}

const startScheduler = await load('scheduler/index.js')
const watchGroups = await load('watchers/groups.js')
const watchDevices = await load('watchers/devices.js')

function settle() {
  return new Promise(resolve => setTimeout(resolve, 20))
}

function dates(start: number, stop: number) {
  return [{start: new Date(start), stop: new Date(stop)}]
}

function group(changes: object = {}) {
  return Object.assign({
    id: 'group'
  , name: 'group'
  , class: 'once'
  , privilege: 'user'
  , owner: {email: 'owner@example.com', name: 'owner'}
  , dates: dates(1000, 2000)
  , duration: 0
  , repetitions: 0
  , devices: ['one', 'two']
  , users: ['owner@example.com']
  , state: 'ready'
  , isActive: true
  , ticket: null
  }, changes)
}

function device(origin: string, current = 'group') {
  return {
    serial: 'one'
  , channel: 'channel'
  , owner: null
  , model: 'model'
  , provider: {name: 'provider'}
  , group: {id: current, name: 'group', origin: origin, originName: origin
    , owner: {email: 'owner@example.com', name: 'owner'}, lifeTime: dates(1000, 2000)[0]}
  }
}

describe('groups engine', function() {
  let pushdev: {send: sinon.SinonStub}, errors: string[]

  function collectErrors(entry: {priority: number, tag: string, message: string}) {
    if (entry.priority === logger.Level.ERROR) {
      errors.push(entry.tag + ': ' + entry.message.split('\n')[0])
    }
  }

  beforeEach(function() {
    Object.values(dbapi).forEach(stub => stub.reset())
    Object.values(dbapi).forEach(stub => stub.resolves({}))
    dbapi.adminLockGroup.resolves(true)
    db.run.reset()
    lifecycle.ending = false
    pushdev = {send: sinon.stub()}
    errors = []
    logger.on('entry', collectErrors)
  })

  afterEach(function() {
    logger.removeListener('entry', collectErrors)
  })

  describe('scheduler', function() {
    let clock: sinon.SinonFakeTimers

    beforeEach(function() {
      clock = sinon.useFakeTimers({now: 5000, toFake: ['setInterval', 'clearInterval', 'Date']})
    })

    afterEach(function() {
      clock.restore()
    })

    it('should treat the groups one at a time', async function() {
      let running = 0
      let most = 0
      dbapi.getReadyGroupsOrderByIndex.resolves(
        [group({id: 'a'}), group({id: 'b'}), group({id: 'c'})])
      dbapi.deleteUserGroup.callsFake(async function() {
        most = Math.max(most, ++running)
        await new Promise(resolve => setImmediate(resolve))
        running--
      })
      startScheduler()
      await settle()
      clock.tick(1000)
      await settle()
      expect(dbapi.deleteUserGroup.args).to.eql([['a'], ['b'], ['c']])
      expect(most).to.equal(1)
      expect(dbapi.adminUnlockGroup.callCount).to.equal(3)
    })

    it('should survive a failure and try again on the next tick', async function() {
      dbapi.getReadyGroupsOrderByIndex.resolves([group({id: 'a'}), group({id: 'b'})])
      dbapi.deleteUserGroup.onFirstCall().rejects(new Error('db is down'))
      const unhandled = await unhandledRejections(async function() {
        startScheduler()
        await settle()
        clock.tick(1000)
        await settle()
        // The rest waits for the next tick, but the lock must not
        expect(dbapi.deleteUserGroup.args).to.eql([['a']])
        expect(dbapi.adminUnlockGroup.callCount).to.equal(1)
        clock.tick(1000)
        await settle()
      })
      expect(unhandled).to.eql([])
      expect(dbapi.deleteUserGroup.args).to.eql([['a'], ['a'], ['b']])
      expect(errors).to.eql(
        ['groups-scheduler: An error occured during groups scheduling Error: db is down'])
    })

    it('should survive a failure to unlock the bookings', async function() {
      dbapi.unlockBookingObjects.rejects(new Error('db is down'))
      expect(await unhandledRejections(async function() {
        startScheduler()
        await settle()
      })).to.eql([])
      expect(errors).to.eql(
        ['groups-scheduler: Unable to unlock the booking objects Error: db is down'])
    })
  })

  async function watch(watcher: (...args: unknown[]) => void) {
    let feed: Feed
    db.run.resolves({each(callback: Feed) {
      feed = callback
    }})
    watcher({send() {}}, pushdev, new EventEmitter())
    await settle()
    return feed!
  }

  describe('groups watcher', function() {
    it('should update every device of a group that becomes active', async function() {
      const feed = await watch(watchGroups)
      const changed = group()
      // The feed stops when its callback returns false
      expect(feed(null, {old_val: group({isActive: false}), new_val: changed})).to.not.equal(false)
      await settle()
      expect(dbapi.updateDeviceCurrentGroup.args).to.eql([['one', changed], ['two', changed]])
    })

    // What each change to a running group does to its devices
    const later = {dates: dates(1000, 3000)}
    const ticket = {ticket: {serial: 'one', signature: 'signature'}}
    const root = group({id: 'root'})
    ;([
      ['a new name', group(), group({name: 'new'}), 'updateDeviceGroupName'
      , [['one', group({name: 'new'})], ['two', group({name: 'new'})]]]
    , ['new dates', group(), group(later), 'updateDeviceCurrentGroup'
      , [['one', group(later)], ['two', group(later)]]]
    , ['new dates of an origin group', group({class: 'standard'})
      , group({class: 'standard', ...later}), 'updateDeviceCurrentGroup'
      , [['one', group({class: 'standard', ...later})]]]
    , ['an added device', group({devices: ['one']}), group(), 'updateDeviceCurrentGroup'
      , [['two', group()]]]
    , ['a removed device', group(), group({devices: ['one']})
      , 'updateDeviceCurrentGroupFromOrigin', [['two']]]
    , ['its deletion', group(), null, 'updateDeviceCurrentGroupFromOrigin', [['one'], ['two']]]
    , ['the deletion of an origin group', group({class: 'standard'}), null
      , 'updateDeviceOriginGroup', [['one', root], ['two', root]]]
    , ['a ticket', group(), group(ticket), 'updateDeviceOriginGroup', [['one', group(ticket)]]]
    ] as [string, object, object | null, keyof typeof dbapi, unknown[][]][]
    ).forEach(function([change, before, after, update, calls]) {
      it('should update the devices after ' + change, async function() {
        dbapi.getRootGroup.resolves(root)
        dbapi.loadDeviceBySerial.callsFake(async function(serial) {
          return {serial, owner: null, group: {id: serial === 'one' ? 'group' : 'other'}}
        })
        const feed = await watch(watchGroups)
        expect(feed(null, {old_val: before, new_val: after})).to.not.equal(false)
        await settle()
        expect(dbapi[update].args).to.eql(calls)
        expect(errors).to.eql([])
      })
    })

    it('should skip a deleted device after new dates of an origin group', async function() {
      dbapi.loadDeviceBySerial.callsFake(async function(serial) {
        return serial === 'one' ? null : {serial, owner: null, group: {id: 'group'}}
      })
      const changed = group({class: 'standard', ...later})
      const feed = await watch(watchGroups)
      feed(null, {old_val: group({class: 'standard'}), new_val: changed})
      await settle()
      expect(dbapi.updateDeviceCurrentGroup.args).to.eql([['two', changed]])
      expect(errors).to.eql([])
    })

    it('should announce a removed user with the devices of the group', async function() {
      dbapi.loadDeviceBySerial.callsFake(async function(serial) {
        return {serial, owner: null, group: {id: serial === 'one' ? 'group' : 'other'}}
      })
      const feed = await watch(watchGroups)
      feed(null, {
        old_val: group({users: ['owner@example.com', 'bob@example.com']})
      , new_val: group()
      })
      await settle()
      // GroupChangeMessage, then GroupUserChangeMessage
      expect(pushdev.send.callCount).to.equal(2)
      const envelope = pushdev.send.secondCall.args[0][1].toString()
      expect(envelope).to.include('bob@example.com').and.include('one').and.not.include('two')
    })

    it('should survive a failed update and treat the next change', async function() {
      dbapi.updateDeviceCurrentGroupFromOrigin.rejects(new TypeError('the device is gone'))
      const feed = await watch(watchGroups)
      expect(await unhandledRejections(async function() {
        feed(null, {old_val: group(), new_val: group({isActive: false})})
        await settle()
        feed(null, {old_val: group({isActive: false}), new_val: group()})
        await settle()
      })).to.eql([])
      expect(errors).to.eql(
        ['watcher-groups: Unable to treat a group change TypeError: the device is gone'])
      expect(dbapi.updateDeviceCurrentGroupFromOrigin.callCount).to.equal(2)
      expect(dbapi.updateDeviceCurrentGroup.callCount).to.equal(2)
    })
  })

  describe('devices watcher', function() {
    it('should move a device between its origin groups', async function() {
      dbapi.getGroup.callsFake(async id => group({id}))
      const feed = await watch(watchDevices)
      expect(feed(null, {old_val: device('old'), new_val: device('new')})).to.not.equal(false)
      await settle()
      expect(dbapi.removeOriginGroupDevice.args).to.eql([[group({id: 'old'}), 'one']])
      expect(dbapi.addOriginGroupDevice.args).to.eql([[group({id: 'new'}), 'one']])
    })

    it('should survive failed lookups and updates', async function() {
      dbapi.getGroup.callsFake(async id => group({id}))
      dbapi.removeOriginGroupDevice.rejects(new Error('db is down'))
      dbapi.addOriginGroupDevice.rejects(new Error('db is down'))
      const feed = await watch(watchDevices)
      expect(await unhandledRejections(async function() {
        feed(null, {old_val: device('old'), new_val: device('new')})
        await settle()
        dbapi.getGroup.rejects(new Error('db is down'))
        feed(null, {old_val: device('old'), new_val: device('new')})
        await settle()
      })).to.eql([])
      expect(errors).to.eql(Array(3).fill(
        'watcher-devices: Unable to treat a device change Error: db is down'))
      expect(dbapi.removeOriginGroupDevice.callCount).to.equal(1)
      expect(dbapi.addOriginGroupDevice.callCount).to.equal(1)
    })
  })

  // Ending the process is right here: without its feed the unit would do nothing
  ;[['groups', watchGroups], ['devices', watchDevices]].forEach(function([name, watcher]) {
    it('should throw when the ' + name + ' feed fails, except on shutdown', async function() {
      const feed = await watch(watcher)
      expect(() => feed(new Error('feed failed'))).to.throw('feed failed')
      lifecycle.ending = true
      expect(() => feed(new Error('feed failed'))).to.not.throw()
    })
  })
})
