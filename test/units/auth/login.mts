import http from 'node:http'
import type {AddressInfo} from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'

import ldaputil from '../../../lib/util/ldaputil.js'
import lifecycle from '../../../lib/util/lifecycle.js'
import requtil from '../../../lib/util/requtil.js'
import {importFresh, mockModule} from '../../helpers/module-mock.mts'
import {onLoopback} from '../../helpers/on-loopback.mts'
import {unhandledRejections} from '../../helpers/unhandled-rejections.mts'

// The other auth suites mock this module too, so the unit gets this one explicitly
const dbapi = {checkUserBeforeLogin: async(_user: object) => true}

interface Backend {
  name: 'mock' | 'ldap'
  options: object
  valid: Record<string, string>
  // Makes the backend accept the login, refuse it, or fail
  accept(sandbox: sinon.SinonSandbox): sinon.SinonStub<any[], any>
  refuse(sandbox: sinon.SinonSandbox): sinon.SinonStub<any[], any>
  fail(sandbox: sinon.SinonSandbox): sinon.SinonStub<any[], any>
}

const backends: Backend[] = [
  {
    name: 'mock'
  , options: {mock: {useBasicAuth: false, basicAuth: {}}}
  , valid: {name: 'alice', email: 'alice@example.com'}
  , accept: sandbox => sandbox.stub(dbapi, 'checkUserBeforeLogin').resolves(true)
  , refuse: sandbox => sandbox.stub(dbapi, 'checkUserBeforeLogin').resolves(false)
  , fail: sandbox => sandbox.stub(dbapi, 'checkUserBeforeLogin').rejects(new Error('db is down'))
  }
, {
    name: 'ldap'
  , options: {ldap: {username: {field: 'cn'}}}
  , valid: {username: 'alice', password: 's3cret'}
  , accept: sandbox => sandbox.stub(ldaputil, 'login').resolves(
      {dn: 'cn=alice', cn: 'alice', mail: 'alice@example.com'} as never)
  , refuse: sandbox => sandbox.stub(ldaputil, 'login').rejects(
      new ldaputil.InvalidCredentialsError('alice'))
  , fail: sandbox => sandbox.stub(ldaputil, 'login').rejects(new Error('ldap is down'))
  }
]

backends.forEach(function(backend) {
  describe('auth-' + backend.name + ' login', function() {
    const sandbox = sinon.createSandbox()
    let server: http.Server, origin: string, shutdown: () => PromiseLike<unknown>

    before(async function() {
      const restoreDb = mockModule(new URL('../../../lib/db/api.js', import.meta.url)
      , {default: dbapi})
      const unit = (await importFresh(
        new URL('../../../lib/units/auth/' + backend.name + '.js', import.meta.url))).default
      restoreDb()
      const createServer = http.createServer
      const capture = sinon.stub(http, 'createServer').callsFake(function(app: any) {
        server = onLoopback(createServer.call(http, app))
        return server
      } as any)
      const observe = sinon.stub(lifecycle, 'observe').callsFake(function(observer) {
        shutdown = observer as typeof shutdown
      })
      try {
        unit(Object.assign({
          port: 0
        , secret: 'test-secret'
        , ssid: 'test-ssid'
        , appUrl: 'http://127.0.0.1:7105/'
        }, backend.options))
      }
      finally {
        capture.restore()
        observe.restore()
      }
      await new Promise<void>(resolve => server.once('listening', resolve))
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    })

    afterEach(function() {
      sandbox.restore()
    })

    after(function(done) {
      server.close(() => done())
    })

    async function login(body: object) {
      const page = await fetch(origin + '/auth/' + backend.name + '/')
      await page.text()
      const cookies = page.headers.getSetCookie().map(cookie => cookie.split(';')[0]!)
      const token = cookies.find(cookie => cookie.startsWith('XSRF-TOKEN='))!.split('=')[1]!
      const response = await fetch(origin + '/auth/api/v1/' + backend.name, {
        method: 'POST'
      , headers: {
          'Content-Type': 'application/json'
        , Accept: 'application/json'
        , Cookie: cookies.join('; ')
        , 'X-XSRF-TOKEN': decodeURIComponent(token)
        }
      , body: JSON.stringify(body)
      , signal: AbortSignal.timeout(1000)
      })
      return {status: response.status, body: await response.json() as Record<string, any>}
    }

    it('should redirect with a token when the login is accepted', async function() {
      const stub = backend.accept(sandbox)
      const result = await login(backend.valid)
      sinon.assert.calledOnce(stub)
      expect(result.status).to.equal(200)
      expect(result.body.success).to.equal(true)
      expect(result.body.redirect).to.match(/^http:\/\/127\.0\.0\.1:7105\/\?jwt=.+/)
    })

    it('should list the errors of an incomplete form', async function() {
      const result = await login({})
      expect(result.status).to.equal(400)
      expect(result.body.error).to.equal('ValidationError')
      expect(result.body.validationErrors).to.be.an('object')
    })

    it('should answer with a server error when it cannot send the form errors', async function() {
      // JSON cannot represent a circular object
      const errors: Record<string, unknown> = {}
      errors.name = errors
      sandbox.stub(requtil, 'validate')
        .rejects(new requtil.ValidationError('validation error', errors as never))
      const unhandled = await unhandledRejections(async function() {
        const result = await login({})
        expect(result.status).to.equal(500)
        expect(result.body).to.eql({success: false, error: 'ServerError'})
      })
      expect(unhandled).to.eql([])
    })

    it('should refuse invalid credentials', async function() {
      const stub = backend.refuse(sandbox)
      const result = await login(backend.valid)
      sinon.assert.calledOnce(stub)
      expect(result.status).to.equal(400)
      expect(result.body).to.eql({success: false, error: 'InvalidCredentialsError'})
    })

    it('should report an unexpected failure as a server error', async function() {
      const stub = backend.fail(sandbox)
      const result = await login(backend.valid)
      sinon.assert.calledOnce(stub)
      expect(result.status).to.equal(500)
      expect(result.body).to.eql({success: false, error: 'ServerError'})
    })

    it('should close the server on shutdown, also when it is closed already', async function() {
      server.closeIdleConnections()
      await shutdown()
      expect(server.listening).to.equal(false)
      await shutdown()
    })
  })
})
