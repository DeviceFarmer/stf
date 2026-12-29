import assert from 'node:assert/strict'

// Signs in to a running STF with mock auth and checks the attributes of the cookies it sets.
// usage: node cookie-attributes.mts <url> [SameSite=Strict] [Secure]
const [url, ...expected] = process.argv.slice(2)
assert(url, 'usage: node cookie-attributes.mts <url> [attribute...]')

// cookie-session sends no Secure cookie unless the request came over HTTPS, so say that a TLS
// proxy forwarded it, but only when Secure is expected: without the option the app would mark
// its session cookie Secure by itself.
const proxied: Record<string, string> =
  expected.includes('Secure') ? {'X-Forwarded-Proto': 'https'} : {}

async function request(path: string, init: RequestInit = {}) {
  const response = await fetch(new URL(path, url), {
    ...init
  , redirect: 'manual'
  , headers: {...proxied, ...init.headers as Record<string, string>}
  })
  const cookies = response.headers.getSetCookie()
  return {response, cookies}
}

function pairs(cookies: string[]) {
  return cookies.map(cookie => cookie.split(';')[0]!).join('; ')
}

// Each named cookie must be there, with exactly the expected SameSite and Secure attributes
function check(unit: string, cookies: string[], names: string[]) {
  for (const name of names) {
    const cookie = cookies.find(candidate => candidate.startsWith(name + '='))
    assert(cookie, `${unit} sets no ${name} cookie, only: ${pairs(cookies) || 'none'}`)
    const attributes = cookie.split(/;\s*/).slice(1)
      .filter(attribute => /^(samesite=|secure$)/i.test(attribute))
      .map(attribute => attribute.toLowerCase())
    assert.deepEqual(attributes.sort(), expected.map(value => value.toLowerCase()).sort()
      , `${name} cookie of ${unit}`)
    process.stdout.write(`${unit} ${name}: ${attributes.join(', ') || 'no SameSite or Secure'}\n`)
  }
}

const page = await request('/auth/mock/')
assert.equal(page.response.status, 200)
check('auth-mock', page.cookies, ['ssid', 'ssid.sig', 'XSRF-TOKEN'])

// Over HTTPS the session cookie is Secure even without the option. Only with it does the unit
// refuse to send the cookie over plain HTTP.
if (expected.includes('Secure')) {
  const plain = await fetch(new URL('/auth/mock/', url))
  assert.equal(plain.status, 200)
  assert(!plain.headers.getSetCookie().some(cookie => cookie.startsWith('ssid='))
    , 'auth-mock sends its Secure session cookie over plain HTTP')
}

const token = page.cookies.find(cookie => cookie.startsWith('XSRF-TOKEN='))!
const login = await request('/auth/api/v1/mock', {
  method: 'POST'
, headers: {
    'Content-Type': 'application/json'
  , Cookie: pairs(page.cookies)
  , 'X-XSRF-TOKEN': decodeURIComponent(token.split(';')[0]!.slice('XSRF-TOKEN='.length))
  }
, body: JSON.stringify({name: 'ci_cookie_user', email: 'ci_cookie_user@ci.local'})
})
const body = await login.response.text()
assert.equal(login.response.status, 200, body)

// The app turns the token of the redirect into a session, then sets its own CSRF cookie
const {redirect} = JSON.parse(body) as {redirect: string}
const session = await request(redirect)
assert.equal(session.response.status, 302)
check('app', session.cookies, ['ssid', 'ssid.sig'])
const home = await request('/', {headers: {Cookie: pairs(session.cookies)}})
assert.equal(home.response.status, 200)
check('app', home.cookies, ['XSRF-TOKEN'])
