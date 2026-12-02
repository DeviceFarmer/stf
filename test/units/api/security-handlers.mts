import assert from 'node:assert/strict'
import type {Response} from 'express'
import type {SecurityRequest} from '../../../lib/types/units-api.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

// Users keyed by email, returned by the mocked dbapi.loadUser.
const users: Record<string, {email: string, privilege?: string}> = {
  'admin@example.test': {email: 'admin@example.test', privilege: 'admin'}
, 'user@example.test': {email: 'user@example.test', privilege: 'user'}
, 'legacy@example.test': {email: 'legacy@example.test'} // no privilege field
}

const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {
  default: {
    loadUser: (email: string) => email === 'broken@example.test' ?
      Promise.reject(new Error('database unavailable')) :
      Promise.resolve(users[email])
  , loadAccessToken: (tokenId: string) =>
      Promise.resolve(tokenId ? {jwt: `jwt:${tokenId}`} : null)
  }
})
const restoreJwt = mockModule(new URL('../../../lib/util/jwtutil.js', import.meta.url), {
  default: {
    // jwt is "jwt:<email>"; decode just unpacks the email we encoded above.
    decode: (jwt: string) => ({email: jwt.replace(/^jwt:/, '')})
  }
})

let accessTokenAuth: (
  req: SecurityRequest, res: Response, next: (err?: unknown) => void
) => void
try {
  const handlers = await importFresh(
    new URL('../../../lib/units/api/helpers/securityHandlers.js', import.meta.url)
  )
  accessTokenAuth = handlers.accessTokenAuth
}
finally {
  restoreJwt()
  restoreDb()
}

// Minimal request/response doubles. `admin` toggles the swagger admin tag,
// and `untagged` leaves the operation without tags.
function makeReq(opts: {
  admin: boolean
  untagged?: boolean
  authorization?: string
  session?: {jwt: {email: string}}
}): SecurityRequest {
  const definition: {tags?: string[]} = {}
  if (!opts.untagged) {
    definition.tags = [opts.admin ? 'admin' : 'users']
  }
  return {
    headers: opts.authorization ? {authorization: opts.authorization} : {}
  , session: opts.session
  , options: {secret: 'secret'}
  , swagger: {operation: {definition}}
  } as unknown as SecurityRequest
}

function makeRes() {
  const result: {statusCode: number, body: unknown} = {statusCode: 0, body: null}
  const res = {
    status(code: number) {
      result.statusCode = code
      return this
    }
  , json(body: unknown) {
      result.body = body
      return this
    }
  }
  return {res: res as unknown as Response, result}
}

function run(req: SecurityRequest, res: Response) {
  return new Promise<{nextCalled: boolean}>((resolve, reject) => {
    let settled = false
    const done = (nextCalled: boolean) => {
      if (!settled) {
        settled = true
        resolve({nextCalled})
      }
    }
    const next = (err?: unknown) => {
      if (err) {
        reject(err)
      }
      else {
        done(true)
      }
    }
    // Patch res.json so the "no next()" paths also resolve once they respond.
    const originalJson = res.json.bind(res)
    res.json = (body: unknown) => {
      const out = originalJson(body)
      setImmediate(() => done(false))
      return out
    }
    const maybePromise = accessTokenAuth(req, res, next) as unknown as Promise<unknown>
    if (maybePromise && typeof maybePromise.then === 'function') {
      maybePromise.catch(reject)
    }
  })
}

describe('api/helpers/securityHandlers accessTokenAuth', () => {
  describe('browser session path', () => {
    it('forbids a normal user on an admin-tagged operation', async() => {
      const req = makeReq({admin: true, session: {jwt: {email: 'user@example.test'}}})
      const {res, result} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, false)
      assert.equal(result.statusCode, 403)
    })

    it('allows an admin user on an admin-tagged operation', async() => {
      const req = makeReq({admin: true, session: {jwt: {email: 'admin@example.test'}}})
      const {res} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, true)
    })

    it('allows a normal user on a non-admin operation', async() => {
      const req = makeReq({admin: false, session: {jwt: {email: 'user@example.test'}}})
      const {res} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, true)
    })

    it('forbids a user with no privilege field on an admin op (fail closed)', async() => {
      const req = makeReq({admin: true, session: {jwt: {email: 'legacy@example.test'}}})
      const {res, result} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, false)
      assert.equal(result.statusCode, 403)
    })

    it('allows a normal user on an operation without tags', async() => {
      const req = makeReq({
        admin: false, untagged: true, session: {jwt: {email: 'user@example.test'}}
      })
      const {res} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, true)
    })

    it('passes a failure to load the user on to next', async() => {
      const req = makeReq({admin: false, session: {jwt: {email: 'broken@example.test'}}})
      const {res} = makeRes()
      await assert.rejects(run(req, res), /database unavailable/)
    })
  })

  describe('bearer token path', () => {
    it('forbids a normal user on an admin-tagged operation', async() => {
      const req = makeReq({admin: true, authorization: 'Bearer user@example.test'})
      const {res, result} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, false)
      assert.equal(result.statusCode, 403)
    })

    it('allows an admin user on an admin-tagged operation', async() => {
      const req = makeReq({admin: true, authorization: 'Bearer admin@example.test'})
      const {res} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, true)
    })

    it('forbids a user with no privilege field on an admin op (fail closed)', async() => {
      const req = makeReq({admin: true, authorization: 'Bearer legacy@example.test'})
      const {res, result} = makeRes()
      const {nextCalled} = await run(req, res)
      assert.equal(nextCalled, false)
      assert.equal(result.statusCode, 403)
    })

    it('passes a failure to load the user on to next', async() => {
      const req = makeReq({admin: false, authorization: 'Bearer broken@example.test'})
      const {res} = makeRes()
      await assert.rejects(run(req, res), /database unavailable/)
    })
  })
})
