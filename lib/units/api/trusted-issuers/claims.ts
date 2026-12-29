// Checks a verified token's claims against an issuer's conditions and maps it to an email.
// Claim values must be strings. Nothing is Unicode-normalised.

import type {JWTPayload} from 'jose'

import type {Condition, UserMapping} from './config.js'
import {TokenRejectedError} from './errors.js'
import {safe} from './format.js'

// Lower-cases the ASCII letters A-Z only. toLowerCase() is not used because it maps some
// non-ASCII characters (such as the Kelvin sign, U+212A) to ASCII letters.
export function asciiLower(value: string) {
  return value.replace(/[A-Z]/g, c => String.fromCharCode(c.charCodeAt(0) + 32))
}

// eslint-disable-next-line no-control-regex
const NON_ASCII = /[^\x00-\x7F]/

function stringClaim(payload: JWTPayload, claim: string): string {
  if (!Object.hasOwn(payload, claim)) {
    throw new TokenRejectedError('claim_invalid', `claim "${claim}" is missing`)
  }
  const value = payload[claim]
  if (typeof value !== 'string') {
    throw new TokenRejectedError('claim_invalid', `claim "${claim}" is not a string`)
  }
  return value
}

// Matches if the value equals a prefix, or starts with a prefix followed by '/', ignoring the
// case of ASCII letters. A value containing any non-ASCII character never matches.
function matchesPathPrefix(value: string, prefixes: string[]) {
  if (NON_ASCII.test(value)) {
    return false
  }
  const lowerValue = asciiLower(value)
  return prefixes.some(prefix => {
    const lowerPrefix = asciiLower(prefix)
    return lowerValue === lowerPrefix || lowerValue.startsWith(lowerPrefix + '/')
  })
}

function checkCondition(condition: Condition, payload: JWTPayload) {
  const value = stringClaim(payload, condition.claim)
  if ('equals' in condition) {
    if (!condition.equals.includes(value)) {
      throw new TokenRejectedError('condition_failed',
        `claim "${condition.claim}" value ${safe(value)} is not an allowed value`)
    }
  }
  else if (!matchesPathPrefix(value, condition.pathPrefix)) {
    throw new TokenRejectedError('condition_failed',
      `claim "${condition.claim}" value ${safe(value)} is not under an allowed path`)
  }
}

// Throws TokenRejectedError for the first condition that fails.
export function checkConditions(conditions: Condition[], payload: JWTPayload) {
  conditions.forEach(condition => checkCondition(condition, payload))
}

// Returns the email of the STF user the token maps to, exactly as found.
export function mapUserEmail(mapping: UserMapping, payload: JWTPayload): string {
  const value = stringClaim(payload, mapping.claim)
  if (mapping.kind === 'emailClaim') {
    return value
  }
  const email = mapping.emails.get(value)
  if (typeof email !== 'string') {
    throw new TokenRejectedError('not_in_table',
      `claim "${mapping.claim}" value ${safe(value)} is not in the user table`)
  }
  return email
}
