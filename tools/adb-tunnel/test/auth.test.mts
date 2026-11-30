import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {auth} from '../auth.mts'

const server = 'https://farm.example.com:8443'
const email = 'engineer@example.com'
const token = 'stf-test-token'
const profile = {server, email, token}
const savedProfile = JSON.stringify(profile)
const statusLine = `Logged in to ${server} as ${email}.\n`

function accountResponse(accountEmail = email) {
  return Response.json({success: true, user: {email: accountEmail}})
}

function fixture(saved: string | null = null) {
  const output: string[] = []
  const requests: {url: string, options: RequestInit | undefined}[] = []
  let prompts = 0
  let response = () => accountResponse()
  const deps: NonNullable<Parameters<typeof auth>[1]> = {
    keychain: {
      async read() {
        return saved
      },
      async write(value) {
        saved = value
      },
      async remove() {
        saved = null
      }
    },
    async promptToken() {
      prompts += 1
      return ` ${token}\n`
    },
    async request(input, options) {
      requests.push({url: String(input), options})
      return response()
    },
    print: message => {
      output.push(message)
    }
  }
  return {
    deps, output, requests,
    get profile() {
      return saved
    },
    get prompts() {
      return prompts
    },
    respond(makeResponse: () => Response) {
      response = makeResponse
    }
  }
}

function assertAccountRequest(request: ReturnType<typeof fixture>['requests'][number]) {
  assert.equal(request.url, `${server}/api/v1/user`)
  assert.equal(new Headers(request.options?.headers).get('Authorization'), `Bearer ${token}`)
  assert.equal(request.options?.redirect, 'error')
  assert.ok(request.options?.signal instanceof AbortSignal)
}

describe('stc token authentication', () => {
  it('verifies the token against the farm and saves the verified account', async () => {
    const session = fixture()
    await auth(['login', '--server', 'HTTPS://FARM.EXAMPLE.COM:8443/'], session.deps)
    assert.equal(session.prompts, 1)
    assert.equal(session.profile, savedProfile)
    assert.equal(session.requests.length, 1)
    assertAccountRequest(session.requests[0]!)
    assert.deepEqual(session.output, [statusLine])
  })

  it('rejects invalid farm addresses before reading the token', async () => {
    const session = fixture()
    for (const url of ['http://farm.example.com', `${server}/api`, `${server}?token=${token}`,
      `${server}#`, `https://${token}@farm.example.com`, 'https:\\farm.example.com']) {
      await assert.rejects(auth(['login', '--server', url], session.deps), (error: Error) => {
        assert.match(error.message, /farm HTTPS origin/)
        assert.doesNotMatch(error.message, new RegExp(token))
        return true
      })
    }
    assert.equal(session.prompts, 0)
    assert.deepEqual(session.requests, [])
    assert.equal(session.profile, null)
  })

  it('keeps the existing login when a new token is rejected', async () => {
    const session = fixture(savedProfile)
    session.deps.promptToken = async () => 'bad-token'
    session.respond(() => Response.json({description: 'bad-token'}, {status: 401}))
    await assert.rejects(auth(['login', '--server', server], session.deps), (error: Error) => {
      assert.match(error.message, /STF rejected the access token/)
      assert.doesNotMatch(error.message, /bad-token/)
      return true
    })
    assert.equal(session.profile, savedProfile)
    assert.deepEqual(session.output, [])
  })

  it('rejects a malformed token before contacting the farm', async () => {
    const session = fixture()
    session.deps.promptToken = async () => `${token}\ninvalid`
    await assert.rejects(auth(['login', '--server', server], session.deps), /Paste a valid STF/)
    assert.deepEqual(session.requests, [])
    assert.equal(session.profile, null)
  })

  it('revalidates the saved login and reports revocation and account changes', async () => {
    const session = fixture(savedProfile)
    await auth(['status'], session.deps)
    assertAccountRequest(session.requests[0]!)

    session.respond(() => new Response(null, {status: 403}))
    await assert.rejects(auth(['status'], session.deps), /STF rejected the access token/)
    session.respond(() => accountResponse('someone-else@example.com'))
    await assert.rejects(auth(['status'], session.deps), /STF account changed/)
    assert.equal(session.requests.length, 3)
    assert.equal(session.prompts, 0)
    assert.deepEqual(session.output, [statusLine])
  })

  it('reports a missing or damaged login without making a request', async () => {
    const missing = fixture()
    await assert.rejects(auth(['status'], missing.deps), /No STF login is saved/)
    assert.deepEqual(missing.requests, [])

    const damaged = fixture(JSON.stringify({...profile, server: 'http://farm.example.com'}))
    await assert.rejects(auth(['status'], damaged.deps), /saved STF login is invalid/)
    assert.deepEqual(damaged.requests, [])
  })

  it('reports network and account response errors without leaking the token', async () => {
    const session = fixture(savedProfile)
    session.respond(() => {
      throw new Error(token)
    })
    await assert.rejects(auth(['status'], session.deps), (error: Error) => {
      assert.match(error.message, /Could not reach the STF API over HTTPS/)
      assert.doesNotMatch(error.message, new RegExp(token))
      return true
    })
    session.respond(() => new Response(`<body>${token}</body>`))
    await assert.rejects(auth(['status'], session.deps), /invalid account response/)
    assert.deepEqual(session.output, [])
  })

  it('logs out locally and can be called again with no login saved', async () => {
    const session = fixture(savedProfile)
    await auth(['logout'], session.deps)
    assert.equal(session.profile, null)
    await auth(['logout'], session.deps)
    assert.equal(session.profile, null)
    assert.deepEqual(session.requests, [])
    assert.equal(session.prompts, 0)
    assert.deepEqual(session.output, Array(2).fill('Removed the local STF login from Keychain.\n'))
  })
})
