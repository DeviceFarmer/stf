import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  loadTrustedIssuersConfig
, TrustedIssuersConfigError
} from '../../../lib/units/api/trusted-issuers/config.js'

const gitlab = {
  issuer: 'https://gitlab.example.com'
, audience: 'https://stf.example.com'
, requiredClaims: {
    allOf: [
      {claim: 'project_path', pathPrefix: ['mycompany', 'partner-lab/device-tests']}
    , {claim: 'user_access_level', equals: ['developer', 'maintainer', 'owner']}
    ]
  }
, user: {emailClaim: 'user_email'}
}

const github = {
  issuer: 'https://token.actions.githubusercontent.com'
, audience: 'https://stf.example.com'
, requiredClaims: {allOf: [{claim: 'repository_owner_id', equals: ['987654']}]}
, user: {
    claim: 'actor_id'
  , users: [
      {id: '1234567', email: 'mr.pink@example.com', login: 'mrpink'}
    , {id: '7654321', email: 'mr.white@example.com'}
    ]
  }
}

const ghes = {
  issuer: 'https://github.example.com/_services/token'
, audience: 'https://stf.example.com'
, requiredClaims: {allOf: [{claim: 'repository_owner_id', equals: ['12', '34']}]}
, user: {claim: 'actor_id', usersFile: 'github-enterprise-users.json'}
}

const ghesUsers = {
  version: 1
, generatedAt: '2026-12-13T07:30:00Z'
, users: [
    {id: '101', email: 'mr.pink@example.com', login: 'mrpink'}
  , {id: '102', email: 'mr.white@example.com'}
  ]
}

describe('api/trusted-issuers/config', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-trusted-issuers-'))
  })

  afterEach(() => {
    fs.rmSync(dir, {recursive: true, force: true})
  })

  function write(name: string, content: unknown) {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), {recursive: true})
    fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ?
      content :
      JSON.stringify(content, null, 2))
    return file
  }

  function writeConfig(trustedIssuers: unknown[], extra: Record<string, unknown> = {}) {
    return write('trusted-issuers.json', {version: 1, trustedIssuers, ...extra})
  }

  function assertRefuses(file: string, pattern: RegExp) {
    assert.throws(() => loadTrustedIssuersConfig(file), (err: Error) => {
      assert.ok(err instanceof TrustedIssuersConfigError, `unexpected error: ${err.stack}`)
      assert.match(err.message, pattern)
      return true
    })
  }

  describe('valid configuration', () => {
    it('loads all three user mapping forms', () => {
      write('github-enterprise-users.json', ghesUsers)
      const config = loadTrustedIssuersConfig(writeConfig([gitlab, github, ghes]))

      assert.deepEqual([...config.issuers.keys()], [gitlab.issuer, github.issuer, ghes.issuer])
      assert.deepEqual(config.warnings, [])

      const gl = config.issuers.get(gitlab.issuer)!
      assert.equal(gl.audience, 'https://stf.example.com')
      assert.deepEqual(gl.conditions, gitlab.requiredClaims.allOf)
      assert.deepEqual(gl.user, {kind: 'emailClaim', claim: 'user_email'})

      const gh = config.issuers.get(github.issuer)!
      assert.equal(gh.user.kind, 'table')
      assert.equal(gh.user.claim, 'actor_id')
      assert.deepEqual(gh.user.kind === 'table' && [...gh.user.emails], [
        ['1234567', 'mr.pink@example.com']
      , ['7654321', 'mr.white@example.com']
      ])

      const ge = config.issuers.get(ghes.issuer)!
      assert.deepEqual(ge.user.kind === 'table' && [...ge.user.emails], [
        ['101', 'mr.pink@example.com']
      , ['102', 'mr.white@example.com']
      ])
    })

    it('resolves usersFile relative to the config file, not the working directory', () => {
      write('tables/users.json', ghesUsers)
      const file = write('conf/trusted-issuers.json', {
        version: 1
      , trustedIssuers: [{...ghes, user: {claim: 'actor_id', usersFile: '../tables/users.json'}}]
      })
      const cwd = process.cwd()
      try {
        process.chdir(os.tmpdir())
        assert.equal(loadTrustedIssuersConfig(file).issuers.size, 1)
      }
      finally {
        process.chdir(cwd)
      }
    })

    it('accepts an absolute usersFile path', () => {
      const users = write('elsewhere/users.json', ghesUsers)
      const file = writeConfig([{...ghes, user: {claim: 'actor_id', usersFile: users}}])
      assert.equal(loadTrustedIssuersConfig(file).issuers.size, 1)
    })

    it('ignores a leading byte order mark in both files', () => {
      const bom = Buffer.from([0xEF, 0xBB, 0xBF])
      write('github-enterprise-users.json',
        Buffer.concat([bom, Buffer.from(JSON.stringify(ghesUsers))]))
      const file = write('trusted-issuers.json', Buffer.concat([
        bom
      , Buffer.from(JSON.stringify({version: 1, trustedIssuers: [ghes]}))
      ]))
      assert.equal(loadTrustedIssuersConfig(file).issuers.size, 1)
    })

    it('warns, but loads, when an email is listed more than once', () => {
      const config = loadTrustedIssuersConfig(writeConfig([{
        ...github
      , user: {
          claim: 'actor_id'
        , users: [
            {id: '1', email: 'same@example.com'}
          , {id: '2', email: 'same@example.com'}
          ]
        }
      }]))
      assert.equal(config.warnings.length, 1)
      assert.match(config.warnings[0]!, /"same@example\.com" is listed more than once/)
    })
  })

  describe('file problems', () => {
    it('refuses a missing config file', () => {
      assertRefuses(path.join(dir, 'nope.json'),
        /Trusted issuers config file .*nope\.json" cannot be read/)
    })

    it('refuses a config path that is a directory', () => {
      assertRefuses(dir, /Trusted issuers config file .* cannot be read/)
    })

    it('refuses invalid JSON', () => {
      assertRefuses(write('trusted-issuers.json', '{"version": 1,'), /is not valid JSON/)
    })

    it('refuses invalid UTF-8', () => {
      assertRefuses(write('trusted-issuers.json', Buffer.from([0x7B, 0xFF, 0x7D])),
        /is not valid UTF-8/)
    })

    it('refuses a byte order mark that is not at the start', () => {
      assertRefuses(write('trusted-issuers.json', ' \uFEFF{"version": 1}'), /is not valid JSON/)
    })
  })

  describe('schema violations', () => {
    const config = (trustedIssuers: unknown[]) => ({version: 1, trustedIssuers})
    const withIssuer = (fields: Record<string, unknown>) => config([{...gitlab, ...fields}])
    const {audience: _audience, ...noAudience} = gitlab

    const cases: [string, unknown, RegExp][] = [
      [
        'a wrong version'
      , {version: 2, trustedIssuers: [gitlab]}
      , /\/version: must be equal to constant \(1\)/
      ]
    , ['no trustedIssuers', {version: 1}, /must have required property 'trustedIssuers'/]
    , ['an empty trustedIssuers', config([]), /must NOT have fewer than 1 items/]
    , [
        'an unknown top-level property'
      , {version: 1, trustedIssuers: [gitlab], extra: 1}
      , /must NOT have additional properties \("extra"\)/
      ]
    , [
        'an http issuer'
      , withIssuer({issuer: 'http://gitlab.example.com'})
      , /\/trustedIssuers\/0\/issuer: must match pattern/
      ]
    , ['a missing audience', config([noAudience]), /must have required property 'audience'/]
    , [
        'an empty audience'
      , withIssuer({audience: ''})
      , /\/trustedIssuers\/0\/audience: must NOT have fewer than 1 characters/
      ]
    , [
        'anyOf in requiredClaims'
      , withIssuer({requiredClaims: {anyOf: []}})
      , /\/trustedIssuers\/0\/requiredClaims: must have required property 'allOf'/
      ]
    , [
        'a condition with both methods'
      , withIssuer({requiredClaims: {allOf: [{claim: 'a', equals: ['x'], pathPrefix: ['x']}]}})
      , /\/requiredClaims\/allOf\/0: must match exactly one schema in oneOf/
      ]
    , [
        'a pathPrefix with a trailing slash'
      , withIssuer({requiredClaims: {allOf: [{claim: 'project_path', pathPrefix: ['mycompany/']}]}})
      , /\/pathPrefix\/0: must match pattern/
      ]
    , [
        'a claim name with a space'
      , withIssuer({user: {emailClaim: 'user email'}})
      , /\/user\/emailClaim: must match pattern/
      ]
    , [
        'two user mapping forms'
      , withIssuer({
          user: {emailClaim: 'user_email', claim: 'actor_id', users: [{id: '1', email: 'a@b'}]}
        })
      , /\/trustedIssuers\/0\/user: must match exactly one schema in oneOf/
      ]
    , [
        'a malformed email in an inline table'
      , config([{...github, user: {claim: 'actor_id', users: [{id: '1', email: 'not-an-email'}]}}])
      , /\/user\/users\/0\/email: must match pattern/
      ]
    ]

    for (const [name, content, pattern] of cases) {
      it(`refuses ${name}`, () => {
        assertRefuses(write('trusted-issuers.json', content), pattern)
      })
    }

    it('reports every problem, not just the first', () => {
      const file = write('trusted-issuers.json',
        {version: 2, trustedIssuers: [{...gitlab, audience: ''}]})
      assertRefuses(file, /\/version: .*\n.*\/trustedIssuers\/0\/audience: /s)
    })
  })

  describe('checks beyond the schema', () => {
    it('refuses an issuer listed twice', () => {
      assertRefuses(writeConfig([gitlab, github, {...gitlab, audience: 'other'}]),
        /trustedIssuers\[2\] \(https:\/\/gitlab\.example\.com\): issuer is listed more than once/)
    })

    it('treats issuers that differ only by a trailing slash as different', () => {
      const config = loadTrustedIssuersConfig(
        writeConfig([gitlab, {...gitlab, issuer: gitlab.issuer + '/'}]))
      assert.equal(config.issuers.size, 2)
    })

    it('refuses an id listed twice in an inline table', () => {
      assertRefuses(writeConfig([{
        ...github
      , user: {claim: 'actor_id', users: [{id: '1', email: 'a@b'}, {id: '1', email: 'c@d'}]}
      }]), /user\.users: id "1" is listed more than once/)
    })

    it('refuses an id listed twice in a users file', () => {
      write('github-enterprise-users.json', {
        version: 1
      , users: [{id: '7', email: 'a@b'}, {id: '7', email: 'c@d'}]
      })
      assertRefuses(writeConfig([ghes]),
        /users file ".*github-enterprise-users\.json": id "7" is listed more than once/)
    })

    it('allows the same id in different tables', () => {
      write('github-enterprise-users.json', {version: 1, users: [{id: '1234567', email: 'x@y'}]})
      assert.equal(loadTrustedIssuersConfig(writeConfig([github, ghes])).issuers.size, 2)
    })

    it('refuses a missing users file', () => {
      assertRefuses(writeConfig([ghes]), new RegExp(
        'Trusted issuers users file \\(from .*trustedIssuers\\[0\\].*\\) ' +
        '".*github-enterprise-users\\.json" cannot be read'))
    })

    it('refuses an unreadable users file', function() {
      if (process.getuid?.() === 0) {
        this.skip() // root can read anything
      }
      const users = write('github-enterprise-users.json', ghesUsers)
      fs.chmodSync(users, 0o000)
      assertRefuses(writeConfig([ghes]), /Trusted issuers users file .* cannot be read: .*EACCES/)
    })

    it('refuses a users file with invalid JSON', () => {
      write('github-enterprise-users.json', '[')
      assertRefuses(writeConfig([ghes]), /users file .* is not valid JSON/)
    })

    it('refuses a users file that fails its schema', () => {
      write('github-enterprise-users.json', {version: 1, users: [{id: '', email: 'a@b'}]})
      assertRefuses(writeConfig([ghes]),
        /users file .* is invalid:\n {2}\/users\/0\/id: must NOT have fewer than 1 characters/)
    })

    it('refuses a users file with the wrong version', () => {
      write('github-enterprise-users.json', {...ghesUsers, version: 2})
      assertRefuses(writeConfig([ghes]),
        /users file .* is invalid:\n {2}\/version: must be equal to constant/)
    })
  })
})
