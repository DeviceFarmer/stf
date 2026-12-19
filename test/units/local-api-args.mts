import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

import {expect} from 'chai'
import yargs from 'yargs'

import * as api from '../../lib/cli/api/index.js'
import * as local from '../../lib/cli/local/index.js'

function parse(module: any, args: (string | number)[]): any {
  let parsed: any
  yargs(args.map(String))
    .exitProcess(false)
    .fail((message: string, error: Error) => {
      throw error || new Error(message)
    })
    .command(module.command, module.describe, module.builder, (argv: any) => {
      parsed = argv
    })
    .parseSync()
  return parsed
}

// The arguments stf local gives the api unit, and what the api unit makes of them.
function apiArgs(localArgs: string[]): (string | number)[] {
  return local.apiArgs(parse(local, ['local'].concat(localArgs)))
}

function apiArgv(localArgs: string[]): any {
  return parse(api, apiArgs(localArgs))
}

// The api arguments from `stf local` with no options, worked out in a child process with the
// given STF_LOCAL_TRUSTED_ISSUERS_CONFIG. It can't be done in this process: yargs-parser
// captures process.env when it is loaded, and some existing tests replace process.env, so a
// variable set here may never reach yargs.
function apiArgsWithEnv(value: string): (string | number)[] {
  const env: Record<string, string | undefined> = {
    ...process.env, STF_LOCAL_TRUSTED_ISSUERS_CONFIG: value
  }
  delete env.STF_API_TRUSTED_ISSUERS_CONFIG
  const script = `
    import yargs from 'yargs'
    import * as local from ${JSON.stringify(new URL(
      '../../lib/cli/local/index.js', import.meta.url).href)}
    let argv
    yargs(['local']).exitProcess(false)
      .command(local.command, local.describe, local.builder, parsed => {
        argv = parsed
      })
      .parseSync()
    process.stdout.write(JSON.stringify(local.apiArgs(argv)))
  `
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('../../', import.meta.url))
  , env
  , encoding: 'utf8'
  }))
}

// Runs fn with the given environment variables set (or removed, for null).
function withEnv(vars: Record<string, string | null>, fn: () => void) {
  const saved: Record<string, string | undefined> = {}
  for (const [name, value] of Object.entries(vars)) {
    saved[name] = process.env[name]
    if (typeof value === 'string') {
      process.env[name] = value
    }
    else {
      delete process.env[name]
    }
  }
  try {
    fn()
  }
  finally {
    for (const [name, value] of Object.entries(saved)) {
      if (typeof value === 'string') {
        process.env[name] = value
      }
      else {
        delete process.env[name]
      }
    }
  }
}

const unset = {STF_LOCAL_TRUSTED_ISSUERS_CONFIG: null, STF_API_TRUSTED_ISSUERS_CONFIG: null}

describe('stf local api args', function() {
  it('passes the existing options to the api unit', function() {
    withEnv(unset, () => {
      const args = ['--api-port', '7999', '--auth-secret', 'local-secret']
      const localArgv = parse(local, ['local'].concat(args))
      const argv = apiArgv(args)
      expect(argv.port).to.equal(7999)
      expect(argv.secret).to.equal('local-secret')
      expect(argv.storageUrl).to.equal(`http://localhost:${localArgv.port}/`)
      expect(argv.connectPush).to.deep.equal([localArgv.bindAppPull])
      expect(argv.connectSub).to.deep.equal([localArgv.bindAppPub])
      expect(argv.connectPushDev).to.deep.equal([localArgv.bindDevPull])
      expect(argv.connectSubDev).to.deep.equal([localArgv.bindDevPub])
    })
  })

  it('does not pass --trusted-issuers-config when it is not set', function() {
    withEnv(unset, () => {
      expect(apiArgs([])).to.not.include('--trusted-issuers-config')
      expect(apiArgv([]).trustedIssuersConfig).to.be.undefined
    })
  })

  it('passes --trusted-issuers-config through when it is set', function() {
    withEnv(unset, () => {
      const args = ['--trusted-issuers-config', 'config/trusted-issuers.json']
      expect(apiArgs(args)).to.include('--trusted-issuers-config')
      expect(apiArgv(args).trustedIssuersConfig).to.equal('config/trusted-issuers.json')
    })
  })

  it('reads it from STF_LOCAL_TRUSTED_ISSUERS_CONFIG', function() {
    this.timeout(20_000)
    const args = apiArgsWithEnv('/etc/stf/trusted-issuers.json')
    expect(parse(api, args).trustedIssuersConfig).to.equal('/etc/stf/trusted-issuers.json')
  })

  it('does not pass an empty value', function() {
    this.timeout(20_000)
    expect(apiArgsWithEnv('')).to.not.include('--trusted-issuers-config')
    withEnv(unset, () => {
      expect(apiArgs(['--trusted-issuers-config', ''])).to.not.include('--trusted-issuers-config')
    })
  })
})
