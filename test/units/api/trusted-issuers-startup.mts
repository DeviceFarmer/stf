import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import type {AddressInfo} from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

import {generateKeyPair, SignJWT} from 'jose'

// Starts `stf api` for real, to check --trusted-issuers-config and its environment variable
// reach the unit, and that a bad config stops it before it starts listening. Nothing else
// is running, so the unit would stop by itself later (it can't reach the database): each
// test stops it as soon as it has seen what it needs.

const repository = fileURLToPath(new URL('../../../', import.meta.url))
const BASE_ARGS = [
  'api'
, '--secret', 'test'
, '--connect-push', 'tcp://127.0.0.1:1'
, '--connect-sub', 'tcp://127.0.0.1:2'
, '--connect-push-dev', 'tcp://127.0.0.1:3'
, '--connect-sub-dev', 'tcp://127.0.0.1:4'
]

interface Run {
  // null when the test stopped the unit.
  code: number | null
  output: string
}

function spawnApi(args: string[], env: Record<string, string>, port = 0) {
  const childEnv = {...process.env, ...env}
  if (!('STF_API_TRUSTED_ISSUERS_CONFIG' in env)) {
    delete childEnv.STF_API_TRUSTED_ISSUERS_CONFIG
  }
  // The swagger library reads its config (which names the security handlers) from
  // NODE_CONFIG_DIR when it is set, and sets it otherwise. An earlier test in this process may
  // have left it pointing at a folder that no longer exists.
  delete childEnv.NODE_CONFIG_DIR
  return spawn(process.execPath, ['bin/stf', ...BASE_ARGS, '--port', String(port), ...args],
    {cwd: repository, env: childEnv})
}

// Runs the unit until its output matches `until`, or it exits.
function runApi(args: string[], env: Record<string, string>, until: RegExp): Promise<Run> {
  const child = spawnApi(args, env)
  let output = ''
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`timed out; output so far:\n${output}`))
    }, 15_000)
    const collect = (chunk: Buffer) => {
      output += chunk.toString()
      if (until.test(output)) {
        clearTimeout(timer)
        child.kill('SIGKILL')
        resolve({code: null, output})
      }
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('exit', code => {
      clearTimeout(timer)
      resolve({code, output})
    })
  })
}

describe('api/trusted-issuers startup', function() {
  this.timeout(20_000)

  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-trusted-issuers-startup-'))
  })

  afterEach(() => {
    fs.rmSync(dir, {recursive: true, force: true})
  })

  function writeConfig(content: unknown) {
    const file = path.join(dir, 'trusted-issuers.json')
    fs.writeFileSync(file, JSON.stringify(content))
    return file
  }

  const validConfig = {
    version: 1
  , trustedIssuers: [
      {
        issuer: 'https://gitlab.example.com'
      , audience: 'https://stf.example.com'
      , requiredClaims: {allOf: [{claim: 'project_path', pathPrefix: ['mycompany']}]}
      , user: {emailClaim: 'user_email'}
      }
    , {
        issuer: 'https://token.actions.githubusercontent.com'
      , audience: 'stf-ci'
      , requiredClaims: {allOf: [{claim: 'repository_owner_id', equals: ['987654']}]}
      , user: {claim: 'actor_id', users: [{id: '1', email: 'a@example.com'}]}
      }
    ]
  }

  it('lists each issuer and its audience only, then starts', async() => {
    const run = await runApi(['--trusted-issuers-config', writeConfig(validConfig)], {},
      /Listening on port/)
    const line = run.output.split('\n').find(text => text.includes('Accepting ID tokens'))
    assert.ok(line, run.output)
    assert.match(line, / INF\/api .*\] Accepting ID tokens from trusted issuers: /)
    assert.ok(line.endsWith(': https://gitlab.example.com (audience "https://stf.example.com"), ' +
      'https://token.actions.githubusercontent.com (audience "stf-ci")'), line)
    assert.ok(!/mycompany|987654|a@example\.com/.test(run.output), run.output)
  })

  it('reads the option from STF_API_TRUSTED_ISSUERS_CONFIG', async() => {
    const run = await runApi([], {STF_API_TRUSTED_ISSUERS_CONFIG: writeConfig(validConfig)},
      /Listening on port/)
    assert.match(run.output, /Accepting ID tokens from trusted issuers: https:\/\/gitlab/)
  })

  it('does not mention trusted issuers when the option is not set', async() => {
    const run = await runApi([], {}, /Listening on port/)
    assert.ok(!/trusted issuers/i.test(run.output), run.output)
  })

  // Proves the verifier reaches the security handler of a running unit: only the verifier
  // answers 503. A local socket that accepts but never answers stands in for the database,
  // so the unit keeps running; the issuer at https://127.0.0.1:1 refuses connections.
  it('answers a request with an ID token through the running unit', async() => {
    const database = net.createServer(() => {
      // Holds the connection open without answering.
    })
    await new Promise<void>(resolve => database.listen(0, '127.0.0.1', resolve))
    const free = net.createServer()
    await new Promise<void>(resolve => free.listen(0, '127.0.0.1', resolve))
    const port = (free.address() as AddressInfo).port
    await new Promise(resolve => free.close(resolve))

    const issuer = 'https://127.0.0.1:1'
    const file = writeConfig({version: 1, trustedIssuers: [
      {...validConfig.trustedIssuers[0], issuer}
    ]})
    const child = spawnApi(
      ['--trusted-issuers-config', file]
    , {RETHINKDB_PORT_28015_TCP: `tcp://127.0.0.1:${(database.address() as AddressInfo).port}`}
    , port)
    try {
      let output = ''
      await new Promise<void>((resolve, reject) => {
        const collect = (chunk: Buffer) => {
          output += chunk.toString()
          if (output.includes('Listening on port')) {
            resolve()
          }
        }
        child.stdout.on('data', collect)
        child.stderr.on('data', collect)
        child.on('exit', () => reject(new Error(`the unit stopped:\n${output}`)))
      })

      const {privateKey} = await generateKeyPair('RS256')
      const token = await new SignJWT({iss: issuer, aud: 'https://stf.example.com'})
        .setProtectedHeader({alg: 'RS256', kid: 'k'})
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey)
      let response: Response | undefined
      for (let attempt = 0; !response; attempt++) {
        try {
          response = await fetch(`http://127.0.0.1:${port}/api/v1/user`,
            {headers: {authorization: `Bearer ${token}`}})
        }
        catch (err) {
          // The swagger middleware may still be loading.
          if (attempt === 50) {
            throw err
          }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
      const body = await response.text()
      assert.equal(response.status, 503, body)
      assert.equal(response.headers.get('retry-after'), '30')
      assert.deepEqual(JSON.parse(body), {
        success: false
      , description: 'Service Unavailable: the token cannot be checked now; try again later'
      })
    }
    finally {
      child.kill('SIGKILL')
      database.close()
    }
  })

  it('refuses to start when the config file is missing', async() => {
    const missing = path.join(dir, 'missing.json')
    const run = await runApi(['--trusted-issuers-config', missing], {}, /Listening on port/)
    assert.equal(run.code, 1)
    assert.match(run.output,
      / FTL\/api .*\] Trusted issuers config file ".*missing\.json" cannot be read: .*ENOENT/)
    assert.ok(!run.output.includes('Listening on port'), run.output)
  })

  it('refuses to start, naming every problem, when the config is invalid', async() => {
    const file = writeConfig({version: 2, trustedIssuers: [
      {...validConfig.trustedIssuers[0], issuer: 'http://gitlab.example.com'}
    ]})
    const run = await runApi([], {STF_API_TRUSTED_ISSUERS_CONFIG: file}, /Listening on port/)
    assert.equal(run.code, 1)
    assert.match(run.output, /FTL\/api .*Trusted issuers config file ".*" is invalid:/)
    assert.match(run.output, /\/version: must be equal to constant/)
    assert.match(run.output, /\/trustedIssuers\/0\/issuer: must match pattern/)
    assert.ok(!run.output.includes('Listening on port'), run.output)
  })
})
