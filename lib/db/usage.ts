import r from 'rethinkdb'
import _ from 'lodash'

import db from './index.js'
import logger from '../util/logger.js'
import type {DeviceDocument, DeviceUsageDocument} from '../types/stf.js'

const log = logger.createLogger('db:usage')

// Each change of a device write, as returnChanges gives it
type DeviceChange = {old_val?: any, new_val?: any}

// The sweep closes a session it cannot account for as lost; any reason that comes from the
// device or its owner says more, so it is kept over lost whichever lands first.
function rank(session: r.Expression<any>) {
  return r.branch(session('endReason').default(null).eq('lost'), 1, 0)
}

// Writes the open and the close of a session in any order. A doc without an end never clears one,
// a real reason beats lost, and among equals the earlier end wins.
function upsert(docs: Partial<DeviceUsageDocument>[]) {
  return r.table('deviceUsage').insert(docs, {
    // The typings know neither a conflict function nor without/pluck on a single document
    conflict: function(_id: r.Expression<string>, oldDoc: any, newDoc: any) {
      // Identity stays as the first write left it, even null: user deletion anonymizes a row
      // while the device may still name the owner in a later write
      const merged = oldDoc.merge(newDoc.without('end', 'endReason'))
        .merge(oldDoc.pluck('email', 'name'))
      const newWins = newDoc.hasFields('end').and(
        oldDoc.hasFields('end').not()
          .or(rank(newDoc).lt(rank(oldDoc)))
          .or(rank(newDoc).eq(rank(oldDoc)).and(newDoc('end').lt(oldDoc('end'))))
      )
      return r.branch(newWins, merged.merge(newDoc.pluck('end', 'endReason')), merged)
    }
  } as unknown as r.InsertOptions)
}

// Runs an upsert and rejects when a document failed to write. The driver refuses undefined
// fields, and a missing end is what marks a session open, so undefined ones are left out.
async function save(docs: object[]): Promise<void> {
  const result = await db.run(upsert(docs.map(doc =>
    _.omitBy(doc, _.isUndefined) as Partial<DeviceUsageDocument>)))
  if (result.errors) {
    throw new Error(`Failed to write device usage: ${result.first_error}`)
  }
}

// Whether the session stamped on a device belongs to the owner the same row names. An older
// processor changes the owner without touching the stamp, so during a rolling upgrade a device
// can name one owner and carry another's session. Reservation IDs compare like sameReservation.
function stampMatches(
  stamp: DeviceDocument['ownerSession'] | undefined
, owner: DeviceDocument['owner'] | undefined
): boolean {
  return Boolean(stamp && owner) && stamp!.email === owner!.email &&
    (stamp!.reservationId || null) === (owner!.reservationId || null)
}

// What the device says about the session: a close carries it as well as the open, so a session
// whose open write failed still ends up complete
function details(device: Partial<DeviceDocument>) {
  return {
    usage: device.usage ?? null
  , automation: Boolean(device.automationLeaseId)
  , model: device.model
  , manufacturer: device.manufacturer
  , platform: device.platform
  , provider: device.provider?.name
  }
}

function closed(device: Partial<DeviceDocument>, reason: string, at: Date) {
  return {
    id: device.ownerSession!.id
  , serial: device.serial
  , email: device.owner?.email ?? null
  , name: device.owner?.name ?? null
  , start: device.ownerSession!.start
  , ...details(device)
  , end: at
  , endReason: reason
  }
}

function opened(device: Partial<DeviceDocument>) {
  return {
    id: device.ownerSession!.id
  , serial: device.serial
  , email: device.owner?.email ?? null
  , name: device.owner?.name ?? null
  , start: device.ownerSession!.start
  , ...details(device)
  }
}

// Records the sessions an ownership write ended and started. Never rejects: the ownership write
// has already happened, and the reaper sweep heals a session that failed to record.
async function recordTransitions(
  changes: DeviceChange[] | undefined, reason: string, at: Date
): Promise<void> {
  try {
    const docs: object[] = []
    for (const change of changes || []) {
      const before = change.old_val?.ownerSession?.id ?? null
      const after = change.new_val?.ownerSession?.id ?? null
      if (before !== after) {
        // A stamp another owner left behind is not closed in this owner's name; the sweep
        // closes it as lost
        if (before && stampMatches(change.old_val.ownerSession, change.old_val.owner)) {
          docs.push(closed(change.old_val, reason, at))
        }
        if (after && stampMatches(change.new_val.ownerSession, change.new_val.owner)) {
          docs.push(opened(change.new_val))
        }
      }
    }
    if (!docs.length) {
      return
    }
    await save(docs)
  }
  catch (err) {
    log.error('Failed to record device usage', err)
  }
}

export default {
  upsert
, save
, stampMatches
, closed
, opened
, recordTransitions
}
