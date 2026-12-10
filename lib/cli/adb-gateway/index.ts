import {createRequire} from 'module'
import type {Argv} from 'yargs'
import type {CommandArgv} from '../../types/cli.js'

var require = createRequire(import.meta.url)

var command = 'adb-gateway'

var describe = 'Start the ADB gateway that tunnels Remote ADB for the stc CLI.'

var builder = function(yargs: Argv) {
  return yargs
    .env('STF_ADB_GATEWAY')
    .strict()
    .option('config', {
      describe: 'JSON config file. Command line options override its values.'
    , type: 'string'
    })
    .option('listen', {
      describe: 'Address to listen on, as HOST:PORT. Keep it private and publish only ' +
        '/adb-tunnel/ through the HTTPS proxy.'
    , type: 'string'
    , default: '127.0.0.1:8080'
    })
    .option('stf-url', {
      describe: 'Origin of the STF API that the gateway calls with each user\'s token.'
    , type: 'string'
    })
    .option('public-url', {
      describe: 'Public HTTPS origin that stc connects to. HTTP is accepted only on loopback.'
    , type: 'string'
    })
    .option('provider', {
      describe: 'Android provider as NAME=HOST:MIN_PORT-MAX_PORT, with the provider\'s --name, ' +
        'a host the gateway can reach and its --min-port and --max-port. Repeat for each provider.'
    , type: 'string'
    , array: true
    })
    .option('allow-http-stf-url', {
      describe: 'Accept a plain HTTP --stf-url on a private network, not only on loopback. ' +
        'Off unless set here or in the config file.'
    , type: 'boolean'
    })
    .option('session-ttl', {
      describe: 'Longest tunnel lifetime in milliseconds, at most 2147483647 (24.8 days).'
    , type: 'number'
    })
    .option('max-sessions', {
      describe: 'Most tunnels open at once.'
    , type: 'number'
    })
    .option('poll-interval', {
      describe: 'How often an open tunnel rechecks the device with STF, in milliseconds, ' +
        'at most 60000.'
    , type: 'number'
    })
    .epilog('Each option can be be overwritten with an environment variable ' +
      'by converting the option to uppercase, replacing dashes with ' +
      'underscores and prefixing it with `STF_ADB_GATEWAY_` (e.g. ' +
      '`STF_ADB_GATEWAY_PUBLIC_URL`). Set the same `STF_ADB_TUNNEL_GATEWAY_TOKEN` ' +
      'in the gateway and the app unit to show the ADB badge in the device list.')
}

var handler = function(argv: CommandArgv<typeof builder>) {
  return require('../../units/adb-gateway/server.js').default({
    listen: argv.listen
  , ...typeof argv.allowHttpStfUrl === 'boolean' ? {allowHttpStfUrl: argv.allowHttpStfUrl} : {}
  , ...argv.config ? {config: argv.config} : {}
  , ...argv.stfUrl ? {stfUrl: argv.stfUrl} : {}
  , ...argv.publicUrl ? {publicUrl: argv.publicUrl} : {}
  , ...argv.provider ? {providers: argv.provider} : {}
  , ...typeof argv.sessionTtl === 'number' ? {sessionTtlMs: argv.sessionTtl} : {}
  , ...typeof argv.maxSessions === 'number' ? {maxSessions: argv.maxSessions} : {}
  , ...typeof argv.pollInterval === 'number' ? {pollMs: argv.pollInterval} : {}
  , ...process.env.STF_ADB_TUNNEL_GATEWAY_TOKEN ?
    {internalToken: process.env.STF_ADB_TUNNEL_GATEWAY_TOKEN} : {}
  })
}

export {command, describe, builder, handler}
