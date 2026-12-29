// Loads and validates the trusted issuers configuration (--trusted-issuers-config).
// Read once at startup; any problem throws TrustedIssuersConfigError and the api unit
// refuses to start.

/* eslint-disable no-sync -- files are read once, at startup, before the server listens */

import fs from 'node:fs'
import path from 'node:path'

import {Ajv2020} from 'ajv/dist/2020.js'
import type {ErrorObject, ValidateFunction} from 'ajv/dist/2020.js'

const CONFIG_SCHEMA_FILE = 'trusted-issuers.schema.json'
const USERS_SCHEMA_FILE = 'trusted-issuers-users.schema.json'

export interface EqualsCondition {
  claim: string
  equals: string[]
}

export interface PathPrefixCondition {
  claim: string
  pathPrefix: string[]
}

export type Condition = EqualsCondition | PathPrefixCondition

export type UserMapping =
  | {kind: 'emailClaim', claim: string}
  | {kind: 'table', claim: string, emails: ReadonlyMap<string, string>}

export interface IssuerConfig {
  issuer: string
  audience: string
  conditions: Condition[]
  user: UserMapping
}

export interface TrustedIssuersConfig {
  // Keyed by the exact issuer string.
  issuers: ReadonlyMap<string, IssuerConfig>
  // Problems worth logging that don't stop STF starting (e.g. an email listed twice).
  warnings: string[]
}

export class TrustedIssuersConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TrustedIssuersConfigError'
  }
}

interface UserEntryFile {
  id: string
  email: string
  login?: string
}

interface IssuerFile {
  issuer: string
  audience: string
  requiredClaims: {allOf: Condition[]}
  user:
    | {emailClaim: string}
    | {claim: string, users: UserEntryFile[]}
    | {claim: string, usersFile: string}
}

interface ConfigFile {
  version: 1
  trustedIssuers: IssuerFile[]
}

interface UsersFile {
  version: 1
  generatedAt?: string
  users: UserEntryFile[]
}

let validators: {config: ValidateFunction, users: ValidateFunction} | undefined

function getValidators() {
  if (!validators) {
    const ajv = new Ajv2020({strict: true, allErrors: true})
    const load = (file: string) =>
      JSON.parse(fs.readFileSync(path.join(import.meta.dirname, file), 'utf8'))
    validators = {
      config: ajv.compile(load(CONFIG_SCHEMA_FILE))
    , users: ajv.compile(load(USERS_SCHEMA_FILE))
    }
  }
  return validators
}

function describeError(error: ErrorObject) {
  const where = error.instancePath || '(top level)'
  const params = error.params as Record<string, unknown>
  let detail = ''
  if (typeof params.additionalProperty === 'string') {
    detail = ` (${JSON.stringify(params.additionalProperty)})`
  }
  else if ('allowedValue' in params) {
    detail = ` (${JSON.stringify(params.allowedValue)})`
  }
  return `${where}: ${error.message}${detail}`
}

function readBytes(file: string, what: string): Buffer {
  try {
    return fs.readFileSync(file)
  }
  catch (err) {
    throw new TrustedIssuersConfigError(
      `${what} "${file}" cannot be read: ${(err as Error).message}`)
  }
}

// Invalid UTF-8 is an error. A leading byte order mark is removed.
function decodeUtf8(bytes: Buffer, file: string, what: string): string {
  let text
  try {
    text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes)
  }
  catch {
    throw new TrustedIssuersConfigError(`${what} "${file}" is not valid UTF-8`)
  }
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
}

function readJson(file: string, what: string): unknown {
  const text = decodeUtf8(readBytes(file, what), file, what)
  try {
    return JSON.parse(text)
  }
  catch (err) {
    throw new TrustedIssuersConfigError(
      `${what} "${file}" is not valid JSON: ${(err as Error).message}`)
  }
}

function validate<T>(validator: ValidateFunction, data: unknown, file: string, what: string): T {
  if (!validator(data)) {
    const errors = (validator.errors || []).map(describeError)
    throw new TrustedIssuersConfigError(
      `${what} "${file}" is invalid:\n  ` + [...new Set(errors)].join('\n  '))
  }
  return data as T
}

// Builds the id -> email lookup for one user table, checking the rules the schema can't express.
function buildTable(
  users: UserEntryFile[]
, where: string
, warnings: string[]
): Map<string, string> {
  const emails = new Map<string, string>()
  const seenEmails = new Set<string>()
  for (const entry of users) {
    if (emails.has(entry.id)) {
      throw new TrustedIssuersConfigError(
        `${where}: id ${JSON.stringify(entry.id)} is listed more than once`)
    }
    if (seenEmails.has(entry.email)) {
      warnings.push(`${where}: email ${JSON.stringify(entry.email)} is listed more than once`)
    }
    emails.set(entry.id, entry.email)
    seenEmails.add(entry.email)
  }
  return emails
}

export function loadTrustedIssuersConfig(configPath: string): TrustedIssuersConfig {
  const file = path.resolve(configPath)
  const what = 'Trusted issuers config file'
  const {config: configValidator, users: usersValidator} = getValidators()
  const config = validate<ConfigFile>(configValidator, readJson(file, what), file, what)

  const issuers = new Map<string, IssuerConfig>()
  const warnings: string[] = []

  config.trustedIssuers.forEach((entry, index) => {
    const where = `${what} "${file}", trustedIssuers[${index}] (${entry.issuer})`
    if (issuers.has(entry.issuer)) {
      throw new TrustedIssuersConfigError(`${where}: issuer is listed more than once`)
    }

    let user: UserMapping
    if ('emailClaim' in entry.user) {
      user = {kind: 'emailClaim', claim: entry.user.emailClaim}
    }
    else if ('users' in entry.user) {
      user = {
        kind: 'table'
      , claim: entry.user.claim
      , emails: buildTable(entry.user.users, `${where}, user.users`, warnings)
      }
    }
    else {
      // Relative paths are resolved from the directory of the main config file.
      const usersPath = path.resolve(path.dirname(file), entry.user.usersFile)
      const usersWhat = `Trusted issuers users file (from ${where})`
      const table = validate<UsersFile>(
        usersValidator, readJson(usersPath, usersWhat), usersPath, usersWhat)
      user = {
        kind: 'table'
      , claim: entry.user.claim
      , emails: buildTable(table.users, `Trusted issuers users file "${usersPath}"`, warnings)
      }
    }

    issuers.set(entry.issuer, {
      issuer: entry.issuer
    , audience: entry.audience
    , conditions: entry.requiredClaims.allOf
    , user
    })
  })

  return {issuers, warnings}
}
