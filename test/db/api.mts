import {createRequire} from 'node:module'

import * as chai from 'chai'
import r from 'rethinkdb'
var expect = chai.expect

import type DbApi from '../../lib/db/api.js'
import deviceutil from '../../lib/util/deviceutil.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

type DeviceOwner = Parameters<typeof DbApi.setDeviceOwner>[1]
type InitialState = Parameters<typeof DbApi.saveDeviceInitialState>[1]

// Stub the db module before lib/db/api pulls it in: importing it for real
// connects to RethinkDB as it loads, and these tests only care about the document a write sends.
// A built update term is [UPDATE, [[target], {document}]], so the document is the last argument.
var lastUpdate: any = null
var lastQuery: any = null
var nextRows: any[] = []
// Every query a call ran, and an optional result per query in place of the default one
var queries: any[] = []
var runResult: ((query: any) => unknown) | null = null

function built(query: unknown): unknown {
  return (query as {build(): unknown}).build()
}

mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: {
  run: function(query: {build(): any}) {
    lastQuery = query.build()
    queries.push(lastQuery)
    if (runResult) {
      return Promise.resolve(runResult(lastQuery))
    }
    // Only the first write of a call, so a function that reads the row back does not overwrite it
    if (lastUpdate === null) {
      lastUpdate = query.build()[1][1]
    }
    return Promise.resolve({skipped: 0, toArray: () => Promise.resolve(nextRows)})
  }
}})

// Evaluates a built update function against a row, for the few terms a conditional update uses.
// Anything else throws, so a query that grows past this fails the test instead of passing it.
var NOW = {now: true}
var MAKE_ARRAY = 2
var VAR = 10
var EQ = 17
var NE = 18
var GT = 21
var APPEND = 29
var MERGE = 35
var FILTER = 39
var NTH = 45
var BRANCH = 65
var OR = 66
var AND = 67
var FUNC = 69
var DEFAULT = 92
var ISO8601 = 99
var NOW_TERM = 103
var BRACKET = 170
class Missing extends Error {}

function evalTerm(term: any, vars: Record<number, unknown>): any {
  if (term === null || typeof term !== 'object') {
    return term
  }
  if (!Array.isArray(term)) {
    return Object.fromEntries(Object.entries(term).map(([k, v]) => [k, evalTerm(v, vars)]))
  }
  var [type, args] = term
  switch (type) {
  case MAKE_ARRAY: return args.map((arg: any) => evalTerm(arg, vars))
  case VAR: return vars[args[0]]
  case NOW_TERM: return NOW
  // A JavaScript Date in a query
  case ISO8601: return new Date(args[0])
  case APPEND: return [...evalTerm(args[0], vars), evalTerm(args[1], vars)]
  case MERGE: return {...evalTerm(args[0], vars), ...evalTerm(args[1], vars)}
  case FILTER: {
    var items = evalTerm(args[0], vars) as unknown[]
    var [[, [itemVar]], predicate] = args[1][1]
    return items.filter(item => evalTerm(predicate, {...vars, [itemVar]: item}) === true)
  }
  case NTH: {
    var list = evalTerm(args[0], vars) as unknown[]
    var index = evalTerm(args[1], vars) as number
    if (index < 0 || index >= list.length) {
      throw new Missing()
    }
    return list[index]
  }
  case BRACKET: {
    var target = evalTerm(args[0], vars)
    if (target === null || typeof target !== 'object' || !(args[1] in target)) {
      throw new Missing()
    }
    return target[args[1]]
  }
  case DEFAULT:
    try {
      var value = evalTerm(args[0], vars)
      return value === null ? evalTerm(args[1], vars) : value
    }
    catch (err) {
      if (err instanceof Missing) {
        return evalTerm(args[1], vars)
      }
      throw err
    }
  case EQ: return evalTerm(args[0], vars) === evalTerm(args[1], vars)
  case NE: return evalTerm(args[0], vars) !== evalTerm(args[1], vars)
  case GT: return evalTerm(args[0], vars) > evalTerm(args[1], vars)
  case AND: return args.every((arg: any) => evalTerm(arg, vars) === true)
  case OR: return args.some((arg: any) => evalTerm(arg, vars) === true)
  case BRANCH:
    return evalTerm(args[0], vars) === true ? evalTerm(args[1], vars) : evalTerm(args[2], vars)
  default: throw new Error(`Unsupported term ${type}`)
  }
}

function evalUpdate(update: any, row: Record<string, unknown>) {
  expect(update[0], 'update should be a function of the row').to.equal(FUNC)
  var [[, [id]], body] = update[1]
  return evalTerm(body, {[id]: row})
}

var dbapi: typeof DbApi =
  (await importFresh(new URL('../../lib/db/api.js', import.meta.url))).default

describe('dbapi device presence', function() {
  beforeEach(function() {
    lastUpdate = null
  })

  describe('setDeviceAbsent', function() {
    it('checks the provider in the same write as presence and the restore claim', async() => {
      const current = {provider: {channel: 'new'}, owner: {email: 'owner@example.test'}}
      await dbapi.setProviderDeviceAbsent('serial', 'old', true)
      expect(evalUpdate(lastUpdate, current)).to.deep.equal({})
      expect(evalUpdate(lastUpdate, {})).to.deep.equal({})
      const change = evalUpdate(lastUpdate, {...current, provider: {channel: 'old'}})
      expect(change.present).to.equal(false)
      expect(change.restoreOwner.email).to.equal(current.owner.email)
      expect(change).not.to.have.property('ready')
    })

    it('keeps auto restore off when the current provider reports a removal', async() => {
      await dbapi.setProviderDeviceAbsent('serial', 'current', false)
      expect(evalUpdate(lastUpdate, {provider: {channel: 'current'}}))
        .to.deep.equal({present: false, presenceChangedAt: NOW})
    })

    it('should not touch ready', function() {
      dbapi.setDeviceAbsent('serial')
      expect(lastUpdate.present).to.equal(false)
      expect(lastUpdate).to.not.have.property('ready')
    })
  })

  describe('saveDeviceStatus', function() {
    const device = {provider: {channel: 'new'}, statusTimeStamp: 5}
    const saved = {status: 3, statusTimeStamp: 6, statusChangedAt: NOW}

    it('takes a newer status from the current provider only', async() => {
      await dbapi.saveDeviceStatus('serial', 3, 6, 'new')
      expect(evalUpdate(lastUpdate, device)).to.deep.equal(saved)
      expect(evalUpdate(lastUpdate, {...device, statusTimeStamp: 6})).to.deep.equal({})
      expect(evalUpdate(lastUpdate, {...device, provider: {channel: 'other'}})).to.deep.equal({})
      expect(evalUpdate(lastUpdate, {statusTimeStamp: 5})).to.deep.equal({})
    })

    it('takes a newer status without a provider', async() => {
      await dbapi.saveDeviceStatus('serial', 3, 6, null)
      expect(evalUpdate(lastUpdate, device)).to.deep.equal(saved)
      expect(evalUpdate(lastUpdate, {...device, statusTimeStamp: 6})).to.deep.equal({})
    })
  })

  describe('setDevicePresent', function() {
    it('should not touch ready', function() {
      dbapi.setDevicePresent('serial')
      expect(lastUpdate.present).to.equal(true)
      expect(lastUpdate).to.not.have.property('ready')
    })
  })
})

describe('dbapi owner claim', function() {
  beforeEach(function() {
    lastUpdate = null
  })

  describe('clearDeviceRestoreOwner', function() {
    it('should drop the claim', function() {
      dbapi.clearDeviceRestoreOwner('serial')
      expect(lastUpdate.restoreOwner).to.equal(null)
    })
  })

  // A claim is written when the device leaves and read when it is ready again, so every write in
  // between has to leave it alone. Both of these run in that window on every reboot.
  // The claim has to go when the device is taken, or a reboot that never happened could hand the
  // device back to an earlier user later. It rides the write that records the new owner.
  function updateBody() {
    expect(lastUpdate[0], 'atomic update is a function of the device row').to.equal(69)
    return lastUpdate[1][1]
  }

  describe('setDeviceOwner', function() {
    it('should persist owner, usage and the automation fence atomically', function() {
      const owner = {email: 'runner@example.test', reservationId: 'reservation-a'} as DeviceOwner
      dbapi.setDeviceOwner('serial', owner, 'automation', 'lease-a')
      const [, pending, completed] = updateBody()[1]
      const [, cancelled, install] = completed[1]
      expect(install.owner).to.deep.equal(owner)
      expect(install.usage).to.equal('automation')
      expect(install.automationLeaseId).to.equal('lease-a')
      expect(install.ownerTimeout).to.equal(null)
      expect(install.restoreOwner).to.equal(null)
      expect(install).to.have.property('ownerSession')
      expect(cancelled).to.deep.equal({})
      expect(pending).to.have.keys('pendingOwnerReleases', 'lastOwnerRelease')
      expect(pending).not.to.have.property('owner')
      expect(pending).not.to.have.property('ownerSession')
      expect(lastQuery[2]).to.include({durability: 'hard', return_changes: 'always'})
    })

    // The session id and start are constants: an atomic update refuses r.uuid() and r.now()
    it('should continue the session of the same reservation and start one otherwise', function() {
      dbapi.setDeviceOwner('serial', {email: 'user@example.com'} as DeviceOwner, 'automation')
      const session = {id: 'session-a', start: new Date(0), email: 'user@example.com'
        , reservationId: null}
      const owner = {email: 'user@example.com', reservationId: null}
      for (const current of [owner, {...owner, reservationId: ''}]) {
        for (const stamp of [session, {...session, reservationId: ''}]) {
          expect(evalUpdate(lastUpdate, {owner: current, ownerSession: stamp}).ownerSession)
            .to.deep.equal(stamp)
        }
      }
      for (const row of [
        {owner: null, ownerSession: null}
      , {owner: {email: 'other@example.com'}, ownerSession: session}
      , {owner: {...owner, reservationId: 'another'}, ownerSession: session}
        // An old processor swapped the owner and left the previous owner's stamp behind
      , {owner, ownerSession: {...session, email: 'other@example.com'}}
      , {owner, ownerSession: {...session, reservationId: 'another'}}
      , {owner, ownerSession: {id: 'session-a', start: new Date(0)}}
      ]) {
        const started = evalUpdate(lastUpdate, row).ownerSession
        expect(started.id).to.be.a('string').and.not.equal('session-a')
        expect(started.start).to.be.an.instanceof(Date)
        expect(started).to.include({email: 'user@example.com', reservationId: null})
      }
    })

    it('should clear stale managed usage and preserve ordinary empty-usage semantics', function() {
      dbapi.setDeviceOwner('serial', {email: 'user@example.com'} as DeviceOwner)
      const [managed, clear, preserve] = updateBody()[1]
      expect(JSON.stringify(managed)).to.include('automationLeaseId')
      expect(clear).to.include({
        automationLeaseId: null, usage: null, ownerTimeout: null, restoreOwner: null
      })
      expect(clear.owner.reservationId).to.equal(null)
      expect(preserve).to.include({automationLeaseId: null, restoreOwner: null})
      expect(preserve).not.to.have.property('usage')
      expect(preserve).not.to.have.property('usageChangedAt')
    })

    it('should record the timeout the reservation asked for', function() {
      dbapi.setDeviceOwner('serial', {email: 'user@example.com'} as DeviceOwner, 'automation'
      , null, 180000)
      const install = updateBody()
      expect(install).to.include({usage: 'automation', ownerTimeout: 180000})
    })
  })

  describe('releaseDeviceOwner', function() {
    const owner = {email: 'runner@example.test', reservationId: 'reservation-a'} as DeviceOwner

    it('should retain an early leave separately from the actual ownership release', function() {
      dbapi.releaseDeviceOwner('serial', owner, 'lease-a')
      const [, release, unmatched] = updateBody()[1]
      expect(release).to.include({
        owner: null, automationLeaseId: null, usage: null, ownerTimeout: null
      })
      expect(release).to.have.property('automationRelease')
      expect(release).to.have.property('lastOwnerRelease')
      const [, duplicate, pending] = unmatched[1]
      expect(duplicate).to.deep.equal({})
      expect(pending).to.have.keys('pendingOwnerReleases')
      expect(pending).not.to.have.property('owner')
      expect(lastQuery[2]).to.include({durability: 'hard', return_changes: 'always'})
    })

    it('should match a legacy owner by email only when no reservation or managed lease exists',
      function() {
        dbapi.releaseDeviceOwner('serial', {email: owner.email} as DeviceOwner)
        for (const current of [
          {email: owner.email}
        , {email: owner.email, reservationId: null}
        , {email: owner.email, reservationId: ''}
        ]) {
          const change = evalUpdate(lastUpdate, {owner: current})
          expect(change).to.include({owner: null, automationLeaseId: null, usage: null
            , logs_enabled: false, usageChangedAt: NOW, ownerSession: null})
        }
        for (const row of [
          {}, {owner: null}, {owner: {email: 'other@example.test'}}
        , {owner: {email: owner.email, reservationId: 'another-reservation'}}
        , {owner: {email: owner.email}, automationLeaseId: 'managed'}
        ]) {
          expect(evalUpdate(lastUpdate, row)).to.deep.equal({})
        }
      })

    // A claim is taken when a reboot that keeps ownership is requested. If the owner lets go
    // instead, the claim must end too, or nobody else can take the device for 2 minutes
    it('should end a reboot claim on a release that is not the device going away', function() {
      // An owner with no reservation keeps the update to the terms evalUpdate understands
      const legacy = {email: owner.email} as DeviceOwner
      const claim = {email: owner.email, expiresAt: 1}
      const row = {owner: {email: owner.email}, restoreOwner: claim}
      for (const reason of ['ungroup_request', 'automatic_timeout']) {
        lastUpdate = null
        dbapi.releaseDeviceOwner('serial', legacy, null, reason)
        expect(evalUpdate(lastUpdate, row)).to.include({owner: null, restoreOwner: null})
      }
      for (const reason of ['device_absent', undefined]) {
        lastUpdate = null
        dbapi.releaseDeviceOwner('serial', legacy, null, reason)
        expect(evalUpdate(lastUpdate, row).restoreOwner).to.deep.equal(claim)
      }
    })

    // Offline transport drops release via LeaveGroupMessage('device_absent') before
    // DeviceAbsentMessage arrives; with auto-restore enabled the claim must be written atomically
    // in the release write, and the follow-up reserveDeviceOwner must leave it alone.
    it('should reserve the owner atomically on device_absent when reserveOnAbsent is set'
    , function() {
      const before = Date.now()
      dbapi.releaseDeviceOwner('serial', owner, null, 'device_absent', true)
      const after = Date.now()
      const row = {
        owner
      , usage: 'automation'
      , ownerTimeout: 180000
      , group: {id: 'origin-group'}
      }
      const change = evalUpdate(lastUpdate, row)
      expect(change).to.include({
        owner: null, automationLeaseId: null, usage: null, ownerTimeout: null
      })
      expect(change.restoreOwner).to.include({
        email: owner.email, usage: 'automation', timeout: 180000
      })
      expect(change.restoreOwner.expiresAt).to.be.at.least(before + deviceutil.OWNER_CLAIM_TIMEOUT)
      expect(change.restoreOwner.expiresAt).to.be.at.most(after + deviceutil.OWNER_CLAIM_TIMEOUT)
      const afterRelease = {...row, ...change}
      expect(deviceutil.isClaimLive(afterRelease, after)).to.equal(true)

      // The subsequent DeviceAbsentMessage triggers reserveDeviceOwner on the now-unowned row.
      lastUpdate = null
      dbapi.reserveDeviceOwner('serial')
      expect(evalUpdate(lastUpdate, afterRelease)).to.deep.equal({})

      // A plain reservation on the provider default records null usage and timeout.
      lastUpdate = null
      dbapi.releaseDeviceOwner('serial', owner, null, 'device_absent', true)
      const plain = evalUpdate(lastUpdate, {owner})
      expect(plain.restoreOwner).to.include({email: owner.email, usage: null, timeout: null})
    })

    it('should not create a restore claim on device_absent without reserveOnAbsent', function() {
      const row = {owner, usage: 'automation', ownerTimeout: 180000}
      dbapi.releaseDeviceOwner('serial', owner, null, 'device_absent')
      expect(evalUpdate(lastUpdate, row)).to.include({owner: null, restoreOwner: null})

      lastUpdate = null
      dbapi.releaseDeviceOwner('serial', owner, null, 'device_absent', false)
      expect(evalUpdate(lastUpdate, row)).to.include({owner: null, restoreOwner: null})
    })

    it('should not reserve on reasons other than device_absent even when reserveOnAbsent is set'
    , function() {
      const claim = {email: owner.email, expiresAt: 1}
      for (const reason of ['ungroup_request', 'automatic_timeout', 'owner_change']) {
        lastUpdate = null
        dbapi.releaseDeviceOwner('serial', owner, null, reason, true)
        const change = evalUpdate(lastUpdate, {owner, restoreOwner: claim})
        expect(change).to.include({owner: null, restoreOwner: null})
      }
      lastUpdate = null
      dbapi.releaseDeviceOwner('serial', owner, null, null, true)
      expect(evalUpdate(lastUpdate, {owner}).restoreOwner).to.equal(null)
    })

    it('should not reserve an automation lease or a device in maintenance on device_absent'
    , function() {
      dbapi.releaseDeviceOwner('serial', owner, 'lease-a', 'device_absent', true)
      const managed = evalUpdate(lastUpdate, {owner, automationLeaseId: 'lease-a'})
      expect(managed).to.include({owner: null, automationLeaseId: null, restoreOwner: null})

      lastUpdate = null
      dbapi.releaseDeviceOwner('serial', owner, null, 'device_absent', true)
      const maintenance = evalUpdate(lastUpdate, {owner, maintenance: {reason: 'cracked'}})
      expect(maintenance).to.include({owner: null, restoreOwner: null})
    })

    it('should not set a restore claim for a stale leave with a mismatched reservationId'
    , function() {
      const currentOwner = {email: 'other@example.test', reservationId: 'reservation-b'}
      const existingClaim = {email: 'other@example.test', expiresAt: 1}
      dbapi.releaseDeviceOwner('serial', owner, null, 'device_absent', true)
      for (const row of [
        {owner: currentOwner}
      , {owner: {email: owner.email, reservationId: 'reservation-b'}}
      , {owner: null, restoreOwner: existingClaim}
      , {owner: null, lastOwnerRelease: {email: owner.email, reservationId: owner.reservationId}}
      ]) {
        const change = evalUpdate(lastUpdate, row)
        expect(change).to.not.have.property('owner')
        expect(change).to.not.have.property('restoreOwner')
      }
    })

    it('should find exact receipts in the latest and outstanding ownership records', function() {
      dbapi.hasDeviceAutomationRelease('serial', owner.email, 'lease-a')
      const query = JSON.stringify(lastQuery)
      for (const field of ['automationRelease', 'lastOwnerRelease', 'pendingOwnerReleases']) {
        expect(query).to.include(field)
      }
      expect(query).to.include(owner.email)
      expect(query).to.include('lease-a')
    })
  })

  describe('reserveDeviceOwner', function() {
    it('should drop rather than record a restore claim for a managed lease', function() {
      dbapi.reserveDeviceOwner('serial')
      const change = evalUpdate(lastUpdate, {
        owner: {email: 'user@example.com'}, automationLeaseId: 'lease-1'
      })
      expect(change).to.deep.equal({restoreOwner: null})
    })

    // A flagged device is not given back after the reboot, so it must not look held meanwhile
    it('should drop rather than record a restore claim for a device in maintenance', function() {
      dbapi.reserveDeviceOwner('serial')
      const change = evalUpdate(lastUpdate, {
        owner: {email: 'user@example.com'}, maintenance: {reason: 'cracked'}
      })
      expect(change).to.deep.equal({restoreOwner: null})
    })

    it('should claim the device with the usage and timeout of its reservation', function() {
      dbapi.reserveDeviceOwner('serial')
      const change = evalUpdate(lastUpdate, {
        owner: {email: 'user@example.com'}, usage: 'automation', ownerTimeout: 180000
      })
      expect(change.restoreOwner).to.include({
        email: 'user@example.com', usage: 'automation', timeout: 180000
      })
      expect(change.restoreOwner.expiresAt).to.be.a('number')
    })

    it('should claim a reservation on the provider default with no timeout', function() {
      dbapi.reserveDeviceOwner('serial')
      const change = evalUpdate(lastUpdate, {owner: {email: 'user@example.com'}})
      expect(change.restoreOwner).to.include({usage: null, timeout: null})
    })
  })

  const manualRestoreClaim = built(r.branch(r.row('automationLeaseId').default(null).eq(null)
    , r.row('restoreOwner').default(null), null))

  describe('setDeviceReady', function() {
    it('should set ready and hand the device back with no owner', function() {
      dbapi.setDeviceReady('serial', 'channel')
      const update = lastUpdate[1][1]
      expect(update.ready).to.equal(true)
      expect(update).to.include({
        owner: null, automationLeaseId: null, usage: null, ownerTimeout: null, ownerSession: null
      })
    })

    it('should preserve a pending manual claim without restoring a managed lease', function() {
      dbapi.setDeviceReady('serial', 'channel')
      expect(lastUpdate[1][1].restoreOwner).to.deep.equal(manualRestoreClaim)
    })
  })

  describe('saveDeviceInitialState', function() {
    it('should preserve a pending manual claim and clear a stale managed lease', function() {
      dbapi.saveDeviceInitialState('serial', {
        provider: 'p', status: 3, statusTimeStamp: 0
      } as unknown as InitialState)
      const update = lastUpdate[1][1]
      expect(update.automationLeaseId).to.equal(null)
      expect(update.ownerTimeout).to.equal(null)
      expect(update.ownerSession).to.equal(null)
      expect(update.restoreOwner).to.deep.equal(manualRestoreClaim)
    })
  })
})

describe('dbapi adb keys', function() {
  beforeEach(function() {
    lastUpdate = null
  })

  // The document is built per row, so the entry sits inside the function term as the argument of
  // the append: [FUNC, [args, {adbKeys: [APPEND, [keys, entry]]}]]
  function appendedEntry() {
    return lastUpdate[1][1].adbKeys[1][1]
  }

  describe('insertUserAdbKey', function() {
    it('should keep the full key along with the fingerprint', function() {
      dbapi.insertUserAdbKey('email', {title: 'title', fingerprint: 'fp', publicKey: 'key'})
      expect(appendedEntry()).to.deep.equal({title: 'title', fingerprint: 'fp', publicKey: 'key'})
    })

    // The driver refuses undefined fields, so the field has to be left out rather than empty
    it('should leave the full key out when there is none', function() {
      dbapi.insertUserAdbKey('email', {title: 'title', fingerprint: 'fp'})
      expect(appendedEntry()).to.deep.equal({title: 'title', fingerprint: 'fp'})
    })
  })

  describe('lookupUserByAdbFingerprint', function() {
    const alice = {email: 'alice@example.test', name: 'Alice', group: 'alice-group'}
    const bob = {email: 'bob@example.test', name: 'Bob', group: 'bob-group'}

    afterEach(function() {
      nextRows = []
    })

    it('returns null when no user has the fingerprint', async function() {
      nextRows = []
      expect(await dbapi.lookupUserByAdbFingerprint('fp')).to.equal(null)
    })

    it('collapses duplicate multi-index rows belonging to the same user', async function() {
      nextRows = [alice, {...alice}]
      expect(await dbapi.lookupUserByAdbFingerprint('fp')).to.deep.equal(alice)
    })

    it('throws when distinct users share the fingerprint', async function() {
      nextRows = [alice, bob]
      let failure: Error | null = null
      try {
        await dbapi.lookupUserByAdbFingerprint('fp')
      }
      catch (err) {
        failure = err as Error
      }
      expect(failure).to.be.instanceOf(dbapi.MultipleAdbKeyOwnersError)
      expect(failure?.message).to.equal('Found multiple users for same ADB fingerprint')
    })
  })
})


describe('dbapi device channel resolution', function() {
  it('uses the channel index and applies group visibility', async function() {
    const tables = (await import('../../lib/db/tables.js')).default
    expect(tables.devices!.indexes).to.have.property('channel')
    const result = await dbapi.loadDeviceByChannel('private-channel', ['shared-group'])
    expect(result).to.equal(null)
    // Inspect the driver's actual query tree: LIMIT(FILTER(GET_ALL(..., index: channel))).
    expect(lastQuery[0]).to.equal(71)
    const filter = lastQuery[1][0]
    expect(filter[0]).to.equal(39)
    const getAll = filter[1][0]
    expect(getAll[0]).to.equal(78)
    expect(getAll[1][1]).to.equal('private-channel')
    expect(getAll[2]).to.deep.equal({index: 'channel'})
    expect(JSON.stringify(filter[1][1])).to.include('shared-group')
    expect(lastQuery[1][1]).to.equal(1)
  })
})

describe('dbapi ADB tunnel status', function() {
  it('loads the requested primary keys, filters subscribed groups and projects status fields'
  , async function() {
    const tables = (await import('../../lib/db/tables.js')).default
    expect(tables.devices!.primaryKey).to.equal('serial')
    await dbapi.loadAdbTunnelStatusDevices(['shared-group'], ['serial-one', 'serial-two'])

    // PLUCK(FILTER(GET_ALL(devices, serials), groups), status fields).
    const [pluck, [filter, ...fields]] = lastQuery
    expect(pluck).to.equal(33)
    expect(fields).to.deep.equal(['serial', 'platform', 'present', 'ready', 'status', 'owner'])
    expect(filter[0]).to.equal(39)
    const [getAll, predicate] = filter[1]
    expect(getAll).to.deep.equal([78, [[15, ['devices']], 'serial-one', 'serial-two']])
    const [, [[, [row]], groupCheck]] = predicate
    expect(groupCheck).to.deep.equal([93, [[2, ['shared-group']], [170, [
      [170, [[10, [row]], 'group']], 'id'
    ]]]])
  })

  it('skips the database when there are no active serials', async function() {
    lastQuery = null
    expect(await dbapi.loadAdbTunnelStatusDevices(['shared-group'], [])).to.deep.equal([])
    expect(lastQuery).to.equal(null)
  })
})

describe('dbapi device usage', function() {
  beforeEach(function() {
    queries = []
  })

  afterEach(function() {
    runResult = null
  })

  // The user row goes only once their history no longer names them, so a failed anonymization
  // leaves the user in place and a retry of the deletion does the rest
  it('anonymizes the history before it deletes the user and stops when that fails'
  , async function() {
    const users = (query: any) => JSON.stringify(query).includes('"users"')
    runResult = query => users(query) ? {deleted: 1} : {replaced: 2, errors: 0}
    expect(await dbapi.deleteUser('user@example.com')).to.include({deleted: 1})
    expect(queries.map(users)).to.deep.equal([false, true])
    expect(JSON.stringify(queries[0])).to.include('deviceUsage')

    queries = []
    runResult = query => users(query) ? {deleted: 1} :
      {replaced: 0, errors: 1, first_error: 'boom'}
    let failure: unknown = null
    await dbapi.deleteUser('user@example.com').catch(err => {
      failure = err
    })
    expect(String(failure)).to.include('boom')
    expect(queries.some(users)).to.equal(false)
  })

  // One query uses one index: a filter on email or serial reads that user's or device's rows,
  // and the unfiltered list reads the rows ended after from and the open ones, never all history
  it('bounds every history query by an index', async function() {
    const from = new Date('2026-05-01T00:00:00Z')
    const to = new Date('2026-05-02T00:00:00Z')
    const indexes = () => queries.map(query => JSON.stringify(query).match(/"index":"(\w+)"/)?.[1])
    await dbapi.listDeviceUsage({from, to, email: 'user@example.com', serial: 'serial'})
    expect(indexes()).to.deep.equal(['email'])
    queries = []
    await dbapi.listDeviceUsage({from, to, serial: 'serial'})
    expect(indexes()).to.deep.equal(['serial'])
    queries = []
    await dbapi.listDeviceUsage({from, to})
    expect(indexes().sort()).to.deep.equal(['end', 'open'])
  })
})

describe('dbapi access tokens', function() {
  afterEach(function() {
    runResult = null
  })

  // RethinkDB errors quote the failed query, and callers log the whole stack
  const token = {title: 'ci', id: 'token-id', jwt: 'token-jwt'}
  const table = r.table('accessTokens')
  const queries: [string, () => Promise<unknown>, unknown][] = [
    ['saveUserAccessToken', () => dbapi.saveUserAccessToken('me@example.test', token)
    , table.insert(token)]
  , ['loadAccessToken', () => dbapi.loadAccessToken(token.id), table.get(token.id)]
  , ['removeAccessToken', () => dbapi.removeAccessToken(token.id), table.get(token.id).delete()]
  ]
  queries.forEach(function([name, run, query]) {
    it(name + ' should keep the token out of the error when it fails', async function() {
      const {ReqlOpFailedError} = createRequire(import.meta.url)('rethinkdb/errors')
      const failure = new ReqlOpFailedError('primary replica not available', query, [])
      expect(failure.stack).to.include('token-id')
      runResult = async() => {
        throw failure
      }
      const err = await run().then(() => null, (e: Error) => e)
      expect(err!.message).to.equal('ReqlOpFailedError: primary replica not available')
      expect(err!.stack).not.to.include('token-id').and.not.to.include('token-jwt')
    })
  })
})

// The time between two tries of a lock is random
var random = Math.random
function fixRandom(value: number) {
  Math.random = () => value
}
function restoreRandom() {
  Math.random = random
}

describe('dbapi writes to several documents', function() {
  var UPDATE = 53
  var DELETE = 54
  var INSERT = 56
  var GET = 16
  var root = {
    id: 'root', name: 'Common', privilege: 'root', class: 'standard', users: ['admin@example.com']
  , owner: {name: 'admin', email: 'admin@example.com'}, devices: [], repetitions: 0
  , dates: [{start: new Date(0), stop: new Date(1)}], duration: 0, envUserGroupsNumber: 5
  , envUserGroupsDuration: 1, envUserGroupsRepetitions: 1
  }
  var admin = {
    email: 'admin@example.com', privilege: 'admin', settings: {}
  , groups: {quotas: {
      defaultGroupsNumber: 0, defaultGroupsDuration: 0, defaultGroupsRepetitions: 0
    }}
  }
  var cursor = (rows: unknown[]) => ({toArray: async() => rows})

  // The table and the key a query is about, or no key for the whole table
  function target(query: any): {table: string, key: string | null} {
    var terms: any[] = []
    for (var term = query; Array.isArray(term) && Array.isArray(term[1]); term = term[1][0]) {
      terms.push(term)
    }
    var get = terms.find(([type]) => type === GET)
    return {table: terms.at(-1)[1][0], key: get ? get[1][1] : null}
  }

  beforeEach(function() {
    queries = []
  })

  afterEach(function() {
    runResult = null
  })

  it('updates every group and device when the root group is renamed with a new administrator'
  , async function() {
    runResult = function(query) {
      var {table, key} = target(query)
      if (query[0] === UPDATE || query[0] === DELETE) {
        return {replaced: 1}
      }
      if (query[0] === INSERT) {
        return {inserted: 1, changes: [{new_val: {}}]}
      }
      if (table === 'users') {
        return {...admin, email: key}
      }
      return cursor(table === 'devices' ? [{serial: 'one'}, {serial: 'two'}] :
        [root, {...root, id: 'other', privilege: 'user'}])
    }
    expect(Boolean(await dbapi.updateBootStrap(root as any, {
      STF_ROOT_GROUP_NAME: 'Renamed', STF_ADMIN_NAME: 'new', STF_ADMIN_EMAIL: 'new@example.com'
    }))).to.equal(true)
    var updated = queries.filter(query => query[0] === UPDATE).map(target)
    expect(updated.filter(({table}) => table === 'devices').map(({key}) => key))
      .to.eql(['one', 'two'])
    expect(updated.filter(({table, key}) => table === 'groups' && key === 'other'))
      .to.have.length(1)
  })

  it('rejects once when several devices fail to update', async function() {
    runResult = function(query) {
      if (query[0] !== UPDATE) {
        return cursor([{serial: 'one'}, {serial: 'two'}, {serial: 'three'}])
      }
      var {table, key} = target(query)
      return table === 'devices' ? Promise.reject(new Error('failed ' + key)) : {replaced: 1}
    }
    var reason: any = null
    var unhandled = await unhandledRejections(() => dbapi.updateBootStrap(root as any, {
      STF_ROOT_GROUP_NAME: 'Renamed'
    , STF_ADMIN_NAME: root.owner.name
    , STF_ADMIN_EMAIL: root.owner.email
    }).catch((err: Error) => {
      reason = err
    }))
    expect(reason.message).to.equal('failed one')
    expect(unhandled).to.eql([])
  })

  it('removes every user from a deleted group before it gives the quota back', async function() {
    var group = {...root, id: 'group', privilege: 'user', users: ['a@example.com', 'b@example.com']}
    runResult = query => query[0] === UPDATE || query[0] === DELETE ? {replaced: 1} : group
    expect(await dbapi.deleteUserGroup('group')).to.equal('deleted')
    var users = queries.filter(query => query[0] === UPDATE).map(target)
      .filter(({table}) => table === 'users').map(({key}) => key)
    expect(users).to.eql(['a@example.com', 'b@example.com', 'admin@example.com'
      , 'admin@example.com'])
  })

  ;([
    ['the device', 'devices'], ['its origin group', 'groups']
  ] as const).forEach(function([missing, table]) {
    it(`leaves the current group of a device alone when ${missing} is gone`, async function() {
      runResult = query => target(query).table === table ? null : {group: {origin: 'root'}}
      expect(await dbapi.updateDeviceCurrentGroupFromOrigin('one')).to.equal(null)
      expect(queries.filter(query => query[0] === UPDATE)).to.eql([])
    })
  })

  it('gives a device back to its origin group', async function() {
    runResult = function(query) {
      if (query[0] === UPDATE) {
        return {replaced: 1}
      }
      return target(query).table === 'devices' ? {group: {origin: 'root'}} : root
    }
    expect(await dbapi.updateDeviceCurrentGroupFromOrigin('one')).to.eql({replaced: 1})
  })

  // Fails every update of one document. Returns why the call was rejected and all that was updated,
  // and checks that no failure got lost.
  async function failing(table: string, failingKey: string, call: () => PromiseLike<unknown>) {
    var answer = runResult!
    runResult = function(query) {
      var {table: updated, key} = target(query)
      return query[0] === UPDATE && updated === table && key === failingKey ?
        new Promise((_resolve, reject) => {
          setImmediate(reject, new Error('failed ' + key))
        }) : answer(query)
    }
    var reason: any = null
    var unhandled = await unhandledRejections(() => call().then(() => {}, err => {
      reason = err
    }))
    expect(unhandled).to.eql([])
    return {
      reason: reason && reason.message
    , updated: queries.filter(query => query[0] === UPDATE).map(target)
        .map(({table, key}) => table + ' ' + key)
    }
  }

  it('keeps the quota when a user can not be removed from the group', async function() {
    var group = {...root, id: 'group', privilege: 'user', users: ['a@example.com', 'b@example.com']}
    runResult = query => query[0] === UPDATE || query[0] === DELETE ? {replaced: 1} : group
    var {reason, updated} = await failing('users', 'b@example.com'
    , () => dbapi.deleteUserGroup('group'))
    expect(reason).to.equal('failed b@example.com')
    expect(updated).not.to.include('users admin@example.com')
  })

  it('rejects when a group can not be updated for a new administrator', async function() {
    runResult = function(query) {
      var {table, key} = target(query)
      if (query[0] === UPDATE || query[0] === DELETE) {
        return {replaced: 1}
      }
      if (query[0] === INSERT) {
        return {inserted: 1, changes: [{new_val: {}}]}
      }
      return table === 'users' ? {...admin, email: key} :
        cursor(table === 'devices' ? [] : [root, {...root, id: 'other', privilege: 'user'}])
    }
    var {reason} = await failing('groups', 'other', () => dbapi.updateBootStrap(root as any, {
      STF_ROOT_GROUP_NAME: 'Renamed', STF_ADMIN_NAME: 'new', STF_ADMIN_EMAIL: 'new@example.com'
    }))
    expect(reason).to.equal('failed other')
  })

  describe('createBootStrap', function() {
    var env = {
      STF_ROOT_GROUP_NAME: 'Common', STF_ADMIN_NAME: 'admin', STF_ADMIN_EMAIL: 'admin@example.com'
    }

    beforeEach(function() {
      runResult = function(query) {
        var {table, key} = target(query)
        if (query[0] === UPDATE || query[0] === DELETE) {
          return {replaced: 1, changes: [{new_val: root}]}
        }
        if (query[0] === INSERT) {
          return {inserted: 1, changes: [{new_val: root}]}
        }
        if (key) {
          return table === 'users' ? {...admin, name: 'admin', email: key} : {...root, id: key}
        }
        return cursor(table === 'devices' ? [{serial: 'one'}, {serial: 'two'}] :
          [admin, {...admin, email: 'b@example.com'}])
      }
    })

    it('moves every user and device into the new root group', async function() {
      await dbapi.createBootStrap(env)
      var updated = queries.filter(query => query[0] === UPDATE).map(target)
        .map(({table, key}) => table + ' ' + key)
      expect(updated).to.include.members(['users admin@example.com', 'users b@example.com'
        , 'devices one', 'devices two'])
    })

    it('leaves the devices alone when a user can not be updated', async function() {
      var {reason, updated} = await failing('users', 'b@example.com'
      , () => dbapi.createBootStrap(env))
      expect(reason).to.equal('failed b@example.com')
      expect(updated).not.to.include('devices one')
    })

    it('rejects when a device can not be updated', async function() {
      var {reason} = await failing('devices', 'two', () => dbapi.createBootStrap(env))
      expect(reason).to.equal('failed two')
    })
  })

  it('rejects with the same string when the quota is reached', async function() {
    runResult = () => ({replaced: 0, unchanged: 1})
    expect(await dbapi.addGroupDevices(root as any, ['one']).catch((err: unknown) => err))
      .to.equal('quota is reached')
  })

  it('tries a lock again and rejects when a later try fails', async function() {
    fixRandom(0)
    var tries = 0
    runResult = function() {
      if (++tries === 3) {
        return Promise.reject(new Error('connection lost'))
      }
      return {unchanged: 1}
    }
    var reason: any = null
    var unhandled: unknown[]
    try {
      unhandled = await unhandledRejections(() => dbapi.lockGroup('id').catch((err: Error) => {
        reason = err
      }))
    }
    finally {
      restoreRandom()
    }
    expect(reason.message).to.equal('connection lost')
    expect(tries).to.equal(3)
    expect(unhandled).to.eql([])
  })
})
