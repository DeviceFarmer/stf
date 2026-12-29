// Contacts an issuer and checks what it answers. Nothing is stored or logged in this file.
//
// A request fails in one of two ways, which matters for cached keys (see key-limits.ts):
// - an outage: no answer (network error or timeout), or HTTP 429 or 5xx.
// - an unusable answer: anything else that isn't a usable document, such as a redirect,
//   another HTTP error, invalid JSON, or a discovery document naming a different issuer.
//   Usually a configuration problem.

import {safe, wholeSeconds} from './format.js'

// Time allowed for each request to an issuer.
export const FETCH_TIMEOUT_MS = 5_000

export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>

export interface Failure {
  kind: 'outage' | 'unusable'
  // For the log. Any value from the issuer in it has already been made safe.
  reason: string
}

// The issuer answered, but with something STF can't use.
class UnusableResponse extends Error {}

// The issuer answered with HTTP 429 or 5xx.
class IssuerOutage extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// In the functions below, `shown` is the URL as messages show it.

// Throws unless the response is HTTP 200.
function checkStatus(shown: string, response: Response) {
  const status = response.status
  if (status === 200) {
    return
  }
  if (status >= 300 && status < 400) {
    const location = response.headers.get('location')
    throw new UnusableResponse(`redirects aren't followed: ${shown} answered HTTP ${status}` +
      (location ? ` redirecting to ${safe(location)}` : ''))
  }
  if (status === 429 || status >= 500) {
    throw new IssuerOutage(`${shown} answered HTTP ${status}`)
  }
  throw new UnusableResponse(`${shown} answered HTTP ${status}`)
}

function parseJson(shown: string, body: string): unknown {
  try {
    return JSON.parse(body)
  }
  catch {
    throw new UnusableResponse(`${shown} did not return valid JSON`)
  }
}

function checkIssuer(shown: string, configured: string, discovered: unknown) {
  if (discovered === configured) {
    return
  }
  const hint = typeof discovered === 'string' &&
    discovered.replace(/\/$/, '') === configured.replace(/\/$/, '') ?
    ' (they differ only by a trailing slash)' :
    ''
  throw new UnusableResponse(`${shown} names issuer ${safe(discovered)}, but the ` +
    `configured issuer is ${JSON.stringify(configured)}${hint}`)
}

function checkJwksUri(shown: string, value: unknown): URL {
  let jwksUri
  try {
    jwksUri = new URL(value as string)
  }
  catch {
    throw new UnusableResponse(`${shown} has no valid jwks_uri`)
  }
  if (jwksUri.protocol !== 'https:') {
    throw new UnusableResponse(`${shown} has a jwks_uri that is not HTTPS: ${safe(jwksUri.href)}`)
  }
  return jwksUri
}

// OpenID Connect Discovery 1.0, section 4: remove a trailing '/' before appending.
export function discoveryUrl(issuer: string) {
  return issuer.replace(/\/$/, '') + '/.well-known/openid-configuration'
}

// Fetches and checks the issuer's discovery document. Resolves to its key list URL (jwks_uri).
export async function fetchJwksUri(
  fetch: FetchFunction
, issuer: string
, timeoutMs: number
): Promise<URL> {
  const url = discoveryUrl(issuer)
  const response = await fetch(url, {
    headers: {accept: 'application/json'}
  , redirect: 'manual'
  , signal: AbortSignal.timeout(timeoutMs)
  })
  checkStatus(url, response)
  const doc = parseJson(url, await response.text())
  if (!isObject(doc)) {
    throw new UnusableResponse(`${url} did not return a JSON object`)
  }
  checkIssuer(url, issuer, doc.issuer)
  return checkJwksUri(url, doc.jwks_uri)
}

// Fetches and checks the issuer's key list, with the headers and timeout that jose gives.
export async function fetchKeyList(
  fetch: FetchFunction
, url: string
, init: RequestInit
): Promise<Response> {
  // The URL comes from the issuer's discovery document, so it is quoted in messages. The
  // discovery URL, built from the config, is not.
  const shown = safe(url)
  // Already checked in discovery; checked again so no other URL can ever be fetched.
  if (new URL(url).protocol !== 'https:') {
    throw new UnusableResponse(`key list URL ${shown} is not HTTPS`)
  }
  const response = await fetch(url, {...init, redirect: 'manual'})
  checkStatus(shown, response)
  const body = await response.text()
  const json = parseJson(shown, body)
  if (!isObject(json) || !Array.isArray(json.keys) || !json.keys.every(isObject)) {
    throw new UnusableResponse(`${shown} did not return a JSON Web Key Set`)
  }
  return new Response(body, {status: 200, headers: response.headers})
}

// Sorts an error from either fetch into one of the two kinds, and describes it for the log.
export function describeFailure(shown: string, err: unknown, timeoutMs: number): Failure {
  if (err instanceof UnusableResponse) {
    return {kind: 'unusable', reason: err.message}
  }
  if (err instanceof IssuerOutage) {
    return {kind: 'outage', reason: err.message}
  }
  if (err instanceof Error && err.name === 'TimeoutError') {
    return {kind: 'outage', reason: `${shown}: no answer within ${wholeSeconds(timeoutMs)} s`}
  }
  // fetch's messages can include text from the issuer, such as the names in its TLS
  // certificate, so they are quoted like any other value from the issuer.
  if (err instanceof Error) {
    const cause = err.cause instanceof Error ? ` (${err.cause.message})` : ''
    return {kind: 'outage', reason: `${shown}: ${safe(err.message + cause)}`}
  }
  return {kind: 'outage', reason: `${shown}: ${safe(err)}`}
}
