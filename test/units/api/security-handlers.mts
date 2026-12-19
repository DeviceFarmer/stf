import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import type {Response} from 'express'
import {exportJWK, generateKeyPair, SignJWT} from 'jose'
import type {CryptoKey, JWTPayload} from 'jose'
import {load as loadYaml} from 'js-yaml'
import type {SecurityRequest} from '../../../lib/types/units-api.js'
import {
  IssuerUnavailableError
, TokenRejectedError
} from '../../../lib/units/api/trusted-issuers/errors.js'
import type {IssuerConfig} from '../../../lib/units/api/trusted-issuers/config.js'
import {TrustedIssuerVerifier} from '../../../lib/units/api/trusted-issuers/verifier.js'
import type {VerifiedToken} from '../../../lib/units/api/trusted-issuers/verifier.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'

// Users keyed by email, returned by the mocked dbapi.loadUser.
const users: Record<string, {email: string, privilege?: string}> = {
  'admin@example.test': {email: 'admin@example.test', privilege: 'admin'}
, 'user@example.test': {email: 'user@example.test', privilege: 'user'}
, 'legacy@example.test': {email: 'legacy@example.test'} // no privilege field
}

// A realistic STF access token (64 hex characters) and the user it belongs to.
const ACCESS_TOKEN = 'a1b2c3d4'.repeat(8)
const accessTokens: Record<string, string> = {[ACCESS_TOKEN]: 'user@example.test'}

// What the handler asked the database for, so tests can tell which path a request took.
const dbCalls = {loadUser: [] as string[], loadAccessToken: [] as string[]}

const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url), {
  default: {
    loadUser: (email: string) => {
      dbCalls.loadUser.push(email)
      return email === 'broken@example.test' ?
        Promise.reject(new Error('database unavailable')) :
        Promise.resolve(users[email])
    }
    // The tests above use the email as the token. Any other unknown token isn't found.
  , loadAccessToken: (tokenId: string) => {
      dbCalls.loadAccessToken.push(tokenId)
      const email = accessTokens[tokenId] ?? (tokenId.includes('@') ? tokenId : null)
      return Promise.resolve(email ? {jwt: `jwt:${email}`} : null)
    }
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

// Every operation in the swagger spec, with its path as written there.
function specOperations() {
  const spec = loadYaml(fs.readFileSync(new URL(
    '../../../lib/units/api/swagger/api_v1.yaml', import.meta.url), 'utf8')) as {
    paths: Record<string, Record<string, {tags?: string[]}>>
  }
  const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch']
  return Object.entries(spec.paths).flatMap(([path, item]) => Object.entries(item)
    .filter(([method]) => methods.includes(method))
    .map(([method, operation]) => ({
      name: `${method.toUpperCase()} ${path}`
    , path
    , admin: operation.tags?.includes('admin') ?? false
    })))
}

// Minimal request/response doubles. `admin` toggles the swagger admin tag,
// and `untagged` leaves the operation without tags. `path` is the operation's path in the
// swagger spec, and `trustedIssuers` the verifier set by --trusted-issuers-config.
function makeReq(opts: {
  admin: boolean
  untagged?: boolean
  authorization?: string
  session?: {jwt: {email: string}}
  path?: string
  trustedIssuers?: TrustedIssuerVerifier
}): SecurityRequest {
  const definition: {tags?: string[]} = {}
  if (!opts.untagged) {
    definition.tags = [opts.admin ? 'admin' : 'users']
  }
  return {
    headers: opts.authorization ? {authorization: opts.authorization} : {}
  , session: opts.session
  , options: {secret: 'secret', trustedIssuers: opts.trustedIssuers}
  , swagger: {operation: {definition, pathObject: {path: opts.path ?? '/user/devices'}}}
  } as unknown as SecurityRequest
}

function makeRes() {
  const result: {statusCode: number, body: unknown, headers: Record<string, string>} = {
    statusCode: 0, body: null, headers: {}
  }
  const res = {
    status(code: number) {
      result.statusCode = code
      return this
    }
  , json(body: unknown) {
      result.body = body
      return this
    }
  , set(name: string, value: string) {
      result.headers[name] = value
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
  describe('ID token path', () => {
    const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJodHRwczovL2EudGVzdCJ9.c2lnbmF0dXJl'
    const BAD_CREDENTIALS = {success: false, description: 'Bad Credentials'}

    // A verifier double: verify() gives `outcome`, and the outcomes the handler reports are
    // recorded. The real verifier is tested in trusted-issuers-verifier.mts.
    function fakeVerifier(outcome: VerifiedToken | Error) {
      const calls = {verify: [] as string[], refused: [] as string[], accepted: 0}
      const verifier = {
        verify(token: string) {
          calls.verify.push(token)
          return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)
        }
      , refused(token: VerifiedToken, status: number, code: string) {
          calls.refused.push(`${status} ${code}`)
        }
      , accepted() {
          calls.accepted++
          return true
        }
      }
      return {verifier: verifier as unknown as TrustedIssuerVerifier, calls}
    }

    function verified(email: string): VerifiedToken {
      return {
        issuer: 'https://a.test'
      , email
      , claims: {}
      , auditKey: 'key'
      , exp: 0
      , keys: {stale: false, ageMs: 0}
      }
    }

    // A request with the given bearer value, on an operation that isn't admin-tagged unless
    // `admin` is set.
    function bearerReq(
      value: string
    , opts: {verifier?: TrustedIssuerVerifier, path?: string, admin?: boolean} = {}
    ) {
      return makeReq({
        admin: opts.admin ?? false
      , authorization: `Bearer ${value}`
      , ...opts.verifier ? {trustedIssuers: opts.verifier} : {}
      , ...opts.path ? {path: opts.path} : {}
      })
    }

    function idTokenReq(
      verifier: TrustedIssuerVerifier
    , opts: {admin?: boolean, path?: string} = {}
    ) {
      return bearerReq(JWT, {verifier, ...opts})
    }

    function assertNoUser(req: SecurityRequest) {
      assert.ok(!('user' in req), 'req.user was set')
    }

    beforeEach(() => {
      dbCalls.loadUser.length = 0
      dbCalls.loadAccessToken.length = 0
    })

    describe('dispatch', () => {
      it('sends JWT-shaped values down the existing path when no issuers are configured',
        async() => {
          const req = bearerReq(JWT)
          const {res, result} = makeRes()
          const {nextCalled} = await run(req, res)
          assert.equal(nextCalled, false)
          assert.deepEqual(dbCalls.loadAccessToken, [JWT])
          assert.equal(result.statusCode, 401)
          assert.deepEqual(result.body, BAD_CREDENTIALS)
        })

      for (const [name, value] of [
        ['an STF access token', ACCESS_TOKEN]
      , ['two segments', 'abc.def']
      , ['five segments (an encrypted JWT)', 'a.b.c.d.e']
      , ['characters outside base64url', 'ab+c.def.ghi']
      ] as const) {
        it(`keeps ${name} on the existing path when issuers are configured`, async() => {
          const {verifier, calls} = fakeVerifier(verified('user@example.test'))
          const req = bearerReq(value, {verifier})
          await run(req, makeRes().res)
          assert.deepEqual(calls.verify, [])
          assert.deepEqual(dbCalls.loadAccessToken, [value])
        })
      }

      it('lets an STF access token work as before when issuers are configured', async() => {
        const {verifier} = fakeVerifier(verified('admin@example.test'))
        const req = bearerReq(ACCESS_TOKEN, {verifier})
        const {nextCalled} = await run(req, makeRes().res)
        assert.equal(nextCalled, true)
        assert.equal(req.user?.email, 'user@example.test')
      })
    })

    describe('outcomes', () => {
      it('accepts a verified token for an existing user, and logs it once', async() => {
        const {verifier, calls} = fakeVerifier(verified('user@example.test'))
        const req = idTokenReq(verifier)
        const {nextCalled} = await run(req, makeRes().res)
        assert.equal(nextCalled, true)
        assert.deepEqual(calls.verify, [JWT])
        assert.deepEqual(dbCalls.loadUser, ['user@example.test'])
        assert.equal(req.user?.email, 'user@example.test')
        assert.equal(calls.accepted, 1)
        assert.deepEqual(calls.refused, [])
        assert.deepEqual(dbCalls.loadAccessToken, [])
      })

      it('accepts a user without a privilege field (not an administrator)', async() => {
        const {verifier} = fakeVerifier(verified('legacy@example.test'))
        const {nextCalled} = await run(idTokenReq(verifier), makeRes().res)
        assert.equal(nextCalled, true)
      })

      it('answers 401 Bad Credentials for a rejected token, without loading a user',
        async() => {
          const {verifier, calls} = fakeVerifier(new TokenRejectedError('expired', 'x'))
          const req = idTokenReq(verifier)
          const {res, result} = makeRes()
          const {nextCalled} = await run(req, res)
          assert.equal(nextCalled, false)
          assert.equal(result.statusCode, 401)
          assert.deepEqual(result.body, BAD_CREDENTIALS)
          assert.deepEqual(dbCalls.loadUser, [])
          assertNoUser(req)
          // The verifier logs its own rejections.
          assert.deepEqual(calls.refused, [])
        })

      it('answers 503 with Retry-After when the issuer is unavailable', async() => {
        const {verifier} = fakeVerifier(
          new IssuerUnavailableError('issuer_unreachable', 'https://a.test', 17, 'down'))
        const {res, result} = makeRes()
        const {nextCalled} = await run(idTokenReq(verifier), res)
        assert.equal(nextCalled, false)
        assert.equal(result.statusCode, 503)
        assert.deepEqual(result.headers, {'Retry-After': '17'})
        assert.deepEqual(result.body, {
          success: false
        , description: 'Service Unavailable: the token cannot be checked now; try again later'
        })
        assert.deepEqual(dbCalls.loadUser, [])
      })

      it('passes an unexpected verifier error on to next', async() => {
        const {verifier} = fakeVerifier(new Error('verifier bug'))
        await assert.rejects(run(idTokenReq(verifier), makeRes().res), /verifier bug/)
      })

      it('passes a failure to load the user on to next', async() => {
        const {verifier} = fakeVerifier(verified('broken@example.test'))
        await assert.rejects(run(idTokenReq(verifier), makeRes().res), /database unavailable/)
      })

      it('answers 401 Bad Credentials for an unknown user', async() => {
        const {verifier, calls} = fakeVerifier(verified('nobody@example.test'))
        const req = idTokenReq(verifier)
        const {res, result} = makeRes()
        const {nextCalled} = await run(req, res)
        assert.equal(nextCalled, false)
        assert.equal(result.statusCode, 401)
        assert.deepEqual(result.body, BAD_CREDENTIALS)
        assert.deepEqual(calls.refused, ['401 unknown_user'])
        assert.equal(calls.accepted, 0)
        assertNoUser(req)
      })

      it('answers 401 Bad Credentials for an administrator, on any operation', async() => {
        for (const admin of [false, true]) {
          const {verifier, calls} = fakeVerifier(verified('admin@example.test'))
          const req = idTokenReq(verifier, {admin})
          const {res, result} = makeRes()
          const {nextCalled} = await run(req, res)
          assert.equal(nextCalled, false)
          assert.equal(result.statusCode, 401)
          assert.deepEqual(result.body, BAD_CREDENTIALS)
          assert.deepEqual(calls.refused, ['401 admin_user'])
          assertNoUser(req)
        }
      })

      it('answers 403 on an admin-tagged operation with the existing response', async() => {
        const {verifier, calls} = fakeVerifier(verified('user@example.test'))
        const req = idTokenReq(verifier, {admin: true})
        const {res, result} = makeRes()
        const {nextCalled} = await run(req, res)
        assert.equal(nextCalled, false)
        assert.equal(result.statusCode, 403)
        assert.deepEqual(result.body,
          {success: false, description: 'Forbidden: privileged operation (admin)'})
        assert.deepEqual(calls.refused, ['403 admin_operation'])
        assertNoUser(req)
      })
    })

    describe('access token operations', () => {
      const operations = [
        ['GET', '/user/accessTokens']
      , ['POST', '/user/accessTokens']
      , ['DELETE', '/user/accessTokens']
      , ['GET', '/user/accessTokens/{id}']
      , ['DELETE', '/user/accessTokens/{id}']
      , ['GET', '/user/fullAccessTokens']
      ] as const

      // The check is by path only, so the method needs no request double of its own.
      for (const [method, path] of operations) {
        it(`answers 403 to an ID token on ${method} ${path}`, async() => {
          const {verifier, calls} = fakeVerifier(verified('user@example.test'))
          const req = idTokenReq(verifier, {path})
          const {res, result} = makeRes()
          const {nextCalled} = await run(req, res)
          assert.equal(nextCalled, false)
          assert.equal(result.statusCode, 403)
          assert.deepEqual(result.body, {
            success: false
          , description: 'Forbidden: access-token routes aren\'t available to ID-token requests'
          })
          assert.deepEqual(calls.refused, ['403 access_token_route'])
          assertNoUser(req)
        })

        it(`still lets an STF access token use ${method} ${path}`, async() => {
          const {verifier} = fakeVerifier(verified('user@example.test'))
          const req = bearerReq(ACCESS_TOKEN, {verifier, path})
          const {nextCalled} = await run(req, makeRes().res)
          assert.equal(nextCalled, true)
        })
      }

      // Read from the swagger spec, so a new or renamed access token operation that ID tokens
      // could reach fails here. Admin-tagged ones are refused by the admin check instead.
      it('covers every operation in the spec that ID tokens could use on access tokens',
        async() => {
          const tokenOperations = specOperations()
            .filter(operation => /accesstoken/i.test(operation.path))

          assert.deepEqual(
            tokenOperations.filter(operation => !operation.admin).map(op => op.name).sort()
          , operations.map(([method, path]) => `${method} ${path}`).sort())

          for (const {name, path, admin} of tokenOperations) {
            const {verifier} = fakeVerifier(verified('user@example.test'))
            const {res, result} = makeRes()
            await run(idTokenReq(verifier, {path, admin}), res)
            assert.equal(result.statusCode, 403, name)
          }
        })

      for (const path of ['/user/accessTokensx', '/user/devices', '/users/{email}']) {
        it(`does not treat ${path} as an access token operation`, async() => {
          const {verifier} = fakeVerifier(verified('user@example.test'))
          const {nextCalled} = await run(idTokenReq(verifier, {path}), makeRes().res)
          assert.equal(nextCalled, true)
        })
      }
    })

    describe('ADB keys', () => {
      // Deliberately allowed: a CI job registers a throwaway ADB key for the user who
      // triggered it, and deletes it at the end.
      for (const [method, path] of [
        ['POST', '/user/adbPublicKeys']
      , ['DELETE', '/user/adbPublicKeys/{fingerprint}']
      ] as const) {
        it(`lets an ID token ${method} ${path}`, async() => {
          assert.ok(specOperations().some(op => op.name === `${method} ${path}`))
          const {verifier, calls} = fakeVerifier(verified('user@example.test'))
          const req = idTokenReq(verifier, {path})
          const {nextCalled} = await run(req, makeRes().res)
          assert.equal(nextCalled, true)
          assert.equal(req.user?.email, 'user@example.test')
          assert.deepEqual(calls.refused, [])
        })
      }
    })

    // The real verifier, through the handler, against a stub issuer on 127.0.0.1: stubFetch
    // sends https://issuer.test/<path> there. The verifier's own tests cover the details.
    describe('end to end, with the real verifier and a stub issuer', () => {
      const ISSUER = 'https://issuer.test'
      const AUDIENCE = 'https://stf.example.test'
      let server: http.Server, port: number, privateKey: CryptoKey, keys: unknown
      let issuerDown = false

      const issuerEntry: IssuerConfig = {
        issuer: ISSUER
      , audience: AUDIENCE
      , conditions: [{claim: 'project_path', pathPrefix: ['mycompany']}]
      , user: {kind: 'emailClaim', claim: 'user_email'}
      }

      function stubFetch(url: string, init: RequestInit) {
        const target = new URL(url)
        assert.equal(target.protocol, 'https:')
        return fetch(`http://127.0.0.1:${port}/${target.host}${target.pathname}`, init)
      }

      before(async() => {
        const pair = await generateKeyPair('RS256', {extractable: true})
        privateKey = pair.privateKey
        keys = {keys: [{...await exportJWK(pair.publicKey), kid: 'k1', alg: 'RS256'}]}
        server = http.createServer((req, res) => {
          if (issuerDown) {
            req.socket.destroy()
            return
          }
          const bodies: Record<string, unknown> = {
            '/issuer.test/.well-known/openid-configuration':
              {issuer: ISSUER, jwks_uri: 'https://issuer.test/keys'}
          , '/issuer.test/keys': keys
          }
          const body = bodies[req.url ?? '']
          res.writeHead(body ? 200 : 404, {'content-type': 'application/json'})
          res.end(JSON.stringify(body ?? {}))
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        port = (server.address() as AddressInfo).port
      })

      after(async() => {
        server.closeAllConnections()
        await new Promise(resolve => server.close(resolve))
      })

      beforeEach(() => {
        issuerDown = false
      })

      function realVerifier(entries: IssuerConfig[] = [issuerEntry]) {
        return new TrustedIssuerVerifier(
          {issuers: new Map(entries.map(entry => [entry.issuer, entry])), warnings: []}
        , {fetch: stubFetch})
      }

      function sign(claims: JWTPayload) {
        return new SignJWT({
          iss: ISSUER
        , aud: AUDIENCE
        , project_path: 'mycompany/app'
        , user_email: 'user@example.test'
        , ...claims
        })
          .setProtectedHeader({alg: 'RS256', kid: 'k1'})
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey)
      }

      async function call(
        token: string
      , opts: {path?: string, verifier?: TrustedIssuerVerifier} = {}
      ) {
        const req = bearerReq(token, {
          verifier: opts.verifier ?? realVerifier()
        , ...opts.path ? {path: opts.path} : {}
        })
        const {res, result} = makeRes()
        const {nextCalled} = await run(req, res)
        return {req, result, nextCalled}
      }

      it('accepts a valid token and acts as the user it maps to', async() => {
        const {req, nextCalled} = await call(await sign({}))
        assert.equal(nextCalled, true)
        assert.equal(req.user?.email, 'user@example.test')
        assert.deepEqual(dbCalls.loadAccessToken, [])
      })

      it('answers 401 when a condition fails, without loading a user', async() => {
        const {result, nextCalled} = await call(await sign({project_path: 'other/app'}))
        assert.equal(nextCalled, false)
        assert.equal(result.statusCode, 401)
        assert.deepEqual(result.body, BAD_CREDENTIALS)
        assert.deepEqual(dbCalls.loadUser, [])
      })

      it('answers 401 to a token that maps to an administrator', async() => {
        const {result} = await call(await sign({user_email: 'admin@example.test'}))
        assert.equal(result.statusCode, 401)
        assert.deepEqual(result.body, BAD_CREDENTIALS)
      })

      it('answers 403 on /user/fullAccessTokens', async() => {
        const {result} = await call(await sign({}), {path: '/user/fullAccessTokens'})
        assert.equal(result.statusCode, 403)
      })

      it('answers 503 with a Retry-After header when the issuer is unreachable', async() => {
        issuerDown = true
        const {result, nextCalled} = await call(await sign({}))
        assert.equal(nextCalled, false)
        assert.equal(result.statusCode, 503)
        assert.deepEqual(result.headers, {'Retry-After': '30'})
        assert.deepEqual(dbCalls.loadUser, [])
      })

      it('answers 401 to a token from an unconfigured issuer, without contacting anything',
        async() => {
          const verifier = realVerifier([])
          const {result} = await call(await sign({iss: 'https://elsewhere.test'}), {verifier})
          assert.equal(result.statusCode, 401)
          assert.deepEqual(result.body, BAD_CREDENTIALS)
          assert.deepEqual(dbCalls.loadUser, [])
        })
    })
  })
})
