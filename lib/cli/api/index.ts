/**
* Copyright © 2019 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import type {Argv} from 'yargs'
import type {CommandArgv} from '../../types/cli.js'

var require = createRequire(import.meta.url)

var command = 'api'

var describe = 'Start an API unit.'

var builder = function(yargs: Argv) {
  return yargs
    .env('STF_API')
    .strict()
    .option('connect-push', {
      alias: 'c'
    , describe: 'App-side ZeroMQ PULL endpoint to connect to.'
    , array: true
    , demand: true
    })
    .option('connect-sub', {
      alias: 'u'
    , describe: 'App-side ZeroMQ PUB endpoint to connect to.'
    , array: true
    , demand: true
    })
    .option('connect-push-dev', {
      alias: 'pd'
    , describe: 'Device-side ZeroMQ PULL endpoint to connect to.'
    , array: true
    , demand: true
    })
    .option('connect-sub-dev', {
      alias: 'sd'
    , describe: 'Device-side ZeroMQ PUB endpoint to connect to.'
    , array: true
    , demand: true
    })
    .option('port', {
      alias: 'p'
    , describe: 'The port to bind to.'
    , type: 'number'
    , default: process.env.PORT || 7106
    })
    .option('secret', {
      alias: 's'
    , describe: 'The secret to use for auth JSON Web Tokens. Anyone who ' +
        'knows this token can freely enter the system if they want, so keep ' +
        'it safe.'
    , type: 'string'
    , default: process.env.SECRET
    , demand: true
    })
    .option('ssid', {
      alias: 'i'
    , describe: 'The name of the session ID cookie.'
    , type: 'string'
    , default: process.env.SSID || 'ssid'
    })
    .option('storage-url', {
      alias: 'r'
    , describe: 'URL to the storage unit. Needed for the screenshots of the API.'
    , type: 'string'
    })
    .option('automation-lease-accounts', {
      type: 'string'
    , default: ''
    , describe: 'Comma-separated STF service account emails authorized to create and renew ' +
        'managed automation leases.'
    })
    .option('trusted-issuers-config', {
      describe: 'Path to a JSON file listing OIDC issuers (such as GitLab CI or GitHub ' +
        'Actions) whose ID tokens are accepted as bearer tokens. See ' +
        'doc/trusted-issuers.md. Not set: only STF access tokens are accepted.'
    , type: 'string'
    })
    .epilog('Each option can be be overwritten with an environment variable ' +
      'by converting the option to uppercase, replacing dashes with ' +
      'underscores and prefixing it with `STF_API_` (e.g. ' +
      '`STF_API_PORT`).')
}

var handler = function(argv: CommandArgv<typeof builder>) {
  return require('../../units/api/index.js').default({
    port: argv.port
  , ssid: argv.ssid
  , secret: argv.secret
  , storageUrl: argv.storageUrl
  , automationLeaseAccounts: argv.automationLeaseAccounts.split(',').map(email => email.trim())
      .filter(Boolean)
  , trustedIssuersConfig: argv.trustedIssuersConfig
  , endpoints: {
      push: argv.connectPush
    , sub: argv.connectSub
    , pushdev: argv.connectPushDev
    , subdev: argv.connectSubDev
    }
  })
}

export {command, describe, builder, handler}
