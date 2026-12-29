import {createRequire} from 'node:module'
import type net from 'node:net'

import * as chai from 'chai'
import * as ldapts from 'ldapts'
import sinon from 'sinon'
var expect = chai.expect

import ldaputil from '../../lib/util/ldaputil.js'

interface LdapRequest {
  dn: object
  credentials: string
  filter: {matches(entry: object): boolean}
}

interface LdapResponse {
  send(entry: object): void
  end(): void
}

type LdapHandler = (req: LdapRequest, res: LdapResponse, next: (err?: Error) => void) => void

interface LdapServer {
  server: net.Server
  bind(base: string, handler: LdapHandler): void
  search(base: string, handler: LdapHandler): void
  listen(port: number, host: string, callback: () => void): void
  close(callback: () => void): void
}

interface Ldapjs {
  createServer(): LdapServer
  InvalidCredentialsError: new() => Error
  InappropriateAuthenticationError: new() => Error
  ConstraintViolationError: new() => Error
  UnwillingToPerformError: new() => Error
  BusyError: new() => Error
  UnavailableError: new() => Error
}

type LdapOptions = Parameters<typeof ldaputil.login>[0] & {username: {field: string}}

const require = createRequire(import.meta.url)
var ldap: Ldapjs = require('ldapjs')

describe('ldaputil', function() {
  describe('login', function() {
    var BASE = 'dc=example,dc=com'
    var ADMIN_DN = 'cn=admin,' + BASE
    var ALICE_DN = 'cn=alice,ou=people,' + BASE
    var GROUPS = ['cn=devs,' + BASE, 'cn=ops,' + BASE]

    var server: LdapServer, options: LdapOptions, lastFilter: string | null
      , sockets: net.Socket[]
      // Replaces the answer to the bind of the user
      , answerUser: ((next: (err?: Error) => void) => void) | null

    function normalize(dn: object) {
      return dn.toString().replace(/, /g, ',')
    }

    beforeEach(function(done) {
      lastFilter = null
      answerUser = null
      server = ldap.createServer()
      sockets = []
      server.server.on('connection', socket => sockets.push(socket))

      server.bind(BASE, function(req, res, next) {
        var dn = normalize(req.dn)
        if (dn === ALICE_DN && answerUser) {
          return answerUser(next)
        }
        var accepted = (dn === ADMIN_DN && req.credentials === 'adminpw') ||
          (dn === ALICE_DN && req.credentials === 'alicepw')

        if (!accepted) {
          return next(new ldap.InvalidCredentialsError())
        }

        res.end()
        return next()
      })

      server.search(BASE, function(req, res, next) {
        lastFilter = req.filter.toString()

        if (req.filter.matches({objectClass: 'person', cn: 'alice', uid: 'alice'})) {
          res.send({
            dn: ALICE_DN
          , attributes: {
              objectClass: ['person']
            , cn: 'alice'
            , mail: 'alice@example.com'
            , memberOf: GROUPS
            }
          })
        }

        res.end()
        return next()
      })

      server.listen(0, '127.0.0.1', function() {
        options = {
          url: 'ldap://127.0.0.1:' + (server.server.address() as net.AddressInfo).port
        , timeout: 5000
        , bind: {dn: ADMIN_DN, credentials: 'adminpw'}
        , search: {
            dn: BASE
          , scope: 'sub'
          , objectClass: 'person'
          , field: 'cn'
          }
        , username: {field: 'cn'}
        }
        done()
      })
    })

    afterEach(function(done) {
      sockets.forEach(socket => socket.destroy())
      server.close(done)
    })

    // Fails unless the login connected and the client closed every connection it opened
    async function expectClosed() {
      expect(sockets).to.have.length(1)
      for (let i = 0; i < 100 && !sockets[0]!.destroyed; i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(sockets[0]!.destroyed).to.equal(true)
    }

    async function failure(password = 'alicepw') {
      return ldaputil.login(options, 'alice', password).then(function() {
        throw new Error('should not have resolved')
      }, (err: Error) => err)
    }

    it('should close the connection after a login', async function() {
      await ldaputil.login(options, 'alice', 'alicepw')
      await expectClosed()
    })

    it('should close the connection when the user does not bind', async function() {
      expect(await failure('wrongpw')).to.be.an.instanceof(ldaputil.InvalidCredentialsError)
      await expectClosed()
    })

    it('should close the connection when the service bind fails', async function() {
      options.bind.credentials = 'wrongpw'
      const err = await failure()
      expect(err).to.not.be.an.instanceof(ldaputil.InvalidCredentialsError)
      expect(err.constructor.name).to.equal('InvalidCredentialsError')
      await expectClosed()
    })

    it('should close the connection when the search filter is invalid', async function() {
      options.search.filter = '(uid=alice'
      expect((await failure()).message).to.match(/paren/i)
      await expectClosed()
    })

    it('should report the failure of the login when closing fails too', async function() {
      const unbind = sinon.stub(ldapts.Client.prototype, 'unbind').rejects(new Error('unbind'))
      try {
        expect(await failure('wrongpw')).to.be.an.instanceof(ldaputil.InvalidCredentialsError)
        expect(unbind.callCount).to.equal(1)
      }
      finally {
        unbind.restore()
      }
    })

    it('should resolve the entry attributes when the user binds', function() {
      return ldaputil.login(options, 'alice', 'alicepw')
        .then(function(user) {
          expect(user.dn).to.equal(ALICE_DN)
          expect(user.cn).to.equal('alice')
          expect(user.mail).to.equal('alice@example.com')
          expect(user.objectClass).to.equal('person')
        })
    })

    it('should keep a multi valued attribute as an array', function() {
      return ldaputil.login(options, 'alice', 'alicepw')
        .then(function(user) {
          expect(user.memberOf).to.eql(GROUPS)
        })
    })

    it('should reject with InvalidCredentialsError on a wrong password', function() {
      return ldaputil.login(options, 'alice', 'wrongpw')
        .then(function() {
          throw new Error('should not have resolved')
        }
        , function(err) {
            expect(err).to.be.an.instanceof(ldaputil.InvalidCredentialsError)
            expect(err.user).to.equal('alice')
            expect(err.message).to.equal('Invalid credentials for user "alice"')
          })
    })

    ;(['InappropriateAuthenticationError', 'ConstraintViolationError', 'UnwillingToPerformError'
    ] as const).forEach(function(name) {
      it('should reject with InvalidCredentialsError on ' + name, async function() {
        answerUser = next => next(new ldap[name]())
        expect(await failure()).to.be.an.instanceof(ldaputil.InvalidCredentialsError)
      })
    })

    ;([
      ['the connection drops', () => sockets.forEach(socket => socket.destroy()), /closed/]
    , ['the server does not answer', () => {}, /timed out/]
    , ['the server is busy', next => next(new ldap.BusyError()), /0x33/]
    , ['the server is unavailable', next => next(new ldap.UnavailableError()), /0x34/]
    ] as [string, NonNullable<typeof answerUser>, RegExp][]
    ).forEach(function([when, answer, message]) {
      it('should not blame the password when ' + when, async function() {
        options.timeout = 200
        answerUser = answer
        const err = await failure()
        expect(err).to.not.be.an.instanceof(ldaputil.InvalidCredentialsError)
        expect(err.message).to.match(message)
        await expectClosed()
      })
    })

    it('should reject with InvalidCredentialsError when no entry matches', function() {
      return ldaputil.login(options, 'bob', 'alicepw')
        .then(function() {
          throw new Error('should not have resolved')
        }
        , function(err) {
            expect(err).to.be.an.instanceof(ldaputil.InvalidCredentialsError)
            expect(err.user).to.equal('bob')
            expect(err.message).to.equal('Invalid credentials for user "bob"')
          })
    })

    it('should add a configured search filter to the query', function() {
      options.search.filter = '(uid=alice)'

      return ldaputil.login(options, 'alice', 'alicepw')
        .then(function() {
          expect(lastFilter).to.equal('(&(objectClass=person)(cn=alice)(uid=alice))')
        })
    })
  })

  describe('email', function() {
    it('should prefer mail, then email, then userPrincipalName', function() {
      expect(ldaputil.email({
        mail: 'mail@example.com'
      , email: 'email@example.com'
      , userPrincipalName: 'upn@example.com'
      })).to.equal('mail@example.com')

      expect(ldaputil.email({
        email: 'email@example.com'
      , userPrincipalName: 'upn@example.com'
      })).to.equal('email@example.com')

      expect(ldaputil.email({userPrincipalName: 'upn@example.com'}))
        .to.equal('upn@example.com')
    })
  })
})
