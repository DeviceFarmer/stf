import dbapi from '../../../db/api.js'
import apiutil from '../../../util/apiutil.js'
import csvutil from '../../../util/csvutil.js'
import type {Response} from 'express'
import type {DeviceUsageDocument} from '../../../types/stf.js'
import type {ApiParams, ApiRequest} from '../../../types/units-api.js'

const DEFAULT_WINDOW = 30 * apiutil.ONE_DAY

const CSV_COLUMNS = [
  'id', 'serial', 'model', 'manufacturer', 'platform', 'provider', 'email', 'name', 'usage'
, 'automation', 'start', 'end', 'durationSeconds', 'endReason'
] as const

type Session = DeviceUsageDocument & {durationSeconds: number, open: boolean}

// A parameter the operation does not declare, such as email on /user/usage, is not there at all
function param(req: ApiRequest, name: keyof ApiParams): unknown {
  return req.swagger.params[name]?.value
}

// An empty or missing value is null
function optionalString(req: ApiRequest, name: keyof ApiParams): string | null {
  const value = param(req, name)
  return typeof value === 'string' && value.length ? value : null
}

// The middleware has already checked the date-time format; it may hand over a string or a Date.
// A missing value is null; one that does not parse is an invalid Date.
function date(value: unknown): Date | null {
  if (typeof value === 'undefined' || value === null || value === '') {
    return null
  }
  return new Date(value as string | Date)
}

function invalid(value: Date | null): boolean {
  return value !== null && isNaN(value.getTime())
}

// RethinkDB refuses a time outside the years 1400 to 9999
function storable(value: Date): boolean {
  const year = value.getUTCFullYear()
  return year >= 1400 && year <= 9999
}

// Rows are picked field by field, so a column added to the table does not leak by default.
// An open session runs until now; durations are not clipped to the requested window.
function session(row: DeviceUsageDocument, now: number): Session {
  const open = !row.end
  const until = row.end ? row.end.getTime() : now
  return {
    id: row.id
  , serial: row.serial
  , email: row.email ?? null
  , name: row.name ?? null
  , start: row.start
  , ...row.end ? {end: row.end} : {}
  , ...row.endReason ? {endReason: row.endReason} : {}
  , ...typeof row.usage !== 'undefined' ? {usage: row.usage} : {}
  , ...typeof row.automation === 'boolean' ? {automation: row.automation} : {}
  , ...row.model ? {model: row.model} : {}
  , ...row.manufacturer ? {manufacturer: row.manufacturer} : {}
  , ...row.platform ? {platform: row.platform} : {}
  , ...row.provider ? {provider: row.provider} : {}
  , durationSeconds: Math.max(0, Math.round((until - row.start.getTime()) / 1000))
  , open
  }
}

// The validator only checks requests: the swagger_validator fitting ignores validateResponse,
// and swagger-node-runner hooks responses only when something listens for
// responseValidationError, which the API unit does not. The CSV body therefore leaves as sent;
// test/units/api/usage.mts checks that through the real middleware.
function sendCsv(res: Response, sessions: Session[]) {
  res.set('Content-Disposition', 'attachment; filename="stf-usage.csv"')
  res.type('text/csv; charset=utf-8')
  res.status(200).send(csvutil.toCsv([...CSV_COLUMNS]
    , sessions.map(row => CSV_COLUMNS.map(column => row[column]))))
}

function listUsage(req: ApiRequest, res: Response, email: string | null) {
  const from = date(param(req, 'from'))
  const to = date(param(req, 'to'))
  if (invalid(from) || invalid(to)) {
    apiutil.respond(res, 400, 'Bad Request (from and to must be ISO 8601 date-times)')
    return
  }
  const end = to || new Date()
  const start = from || new Date(end.getTime() - DEFAULT_WINDOW)
  if (!storable(start) || !storable(end)) {
    apiutil.respond(res, 400, 'Bad Request (from and to must be between the years 1400 and 9999)')
    return
  }
  if (start.getTime() >= end.getTime()) {
    apiutil.respond(res, 400, 'Bad Request (from must be before to)')
    return
  }

  const serial = optionalString(req, 'serial')
  dbapi.listDeviceUsage({from: start, to: end, ...email ? {email} : {}, ...serial ? {serial} : {}})
    .then(function(rows) {
      const now = Date.now()
      const sessions = rows.map(row => session(row, now))
      if (param(req, 'format') === 'csv') {
        sendCsv(res, sessions)
        return
      }
      apiutil.respond(res, 200, 'Device Usage Sessions', {sessions})
    })
    .catch(function(err) {
      apiutil.internalError(res, 'Failed to list device usage: ', err.stack)
    })
}

// Admin only (tagged admin in the spec): the sessions of every user, optionally of one
function getUsage(req: ApiRequest, res: Response) {
  listUsage(req, res, optionalString(req, 'email'))
}

// The caller's own sessions, whatever the query says
function getUserUsage(req: ApiRequest, res: Response) {
  listUsage(req, res, req.user.email)
}

export {
  getUsage
, getUserUsage
}
