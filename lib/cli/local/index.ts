/**
* Copyright © 2019 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {randomBytes} from 'crypto'
import {createRequire} from 'module'
import net from 'net'
import os from 'os'
import type {Argv} from 'yargs'
import type {CommandArgv} from '../../types/cli.js'
import {originUrl} from '../../units/adb-gateway/types.js'
import {prepareLocalIos} from '../../units/ios-provider/local.js'
import {prepareMacIos} from '../../units/ios-provider/mac-local.js'
import cookieutil from '../../util/cookieutil.js'

var require = createRequire(import.meta.url)

var command = 'local [serial..]'

var describe = 'Start a complete local development environment.'

var builder = function(yargs: Argv) {
  var y = yargs
    .env('STF_LOCAL')
    .strict()
    .positional('serial', {
      describe: 'Only handle devices with these serial numbers.'
    , array: true
    , default: []
    })
    .option('adb-gateway', {
      describe: 'Start the ADB gateway, so that the stc CLI on this machine can use the ' +
        'Android devices with its own ADB. Needs a loopback --public-ip or an HTTPS --app-url.'
    , type: 'boolean'
    , default: false
    })
    .option('adb-gateway-port', {
      describe: 'The port the adb-gateway unit should run at.'
    , type: 'number'
    , default: 7107
    })
    .option('adb-host', {
      describe: 'The ADB server host.'
    , type: 'string'
    , default: '127.0.0.1'
    })
    .option('adb-port', {
      describe: 'The ADB server port.'
    , type: 'number'
    , default: 5037
    })
    .option('allow-remote', {
      alias: 'R'
    , describe: 'Whether to allow remote devices in STF. Highly ' +
        'unrecommended due to almost unbelievable slowness on the ADB side ' +
        'and duplicate device issues when used locally while having a ' +
        'cable connected at the same time.'
    , type: 'boolean'
    })
    .option('api-port', {
      describe: 'The port the api unit should run at.'
    , type: 'number'
    , default: 7106
    })
    .option('app-port', {
      describe: 'The port the app unit should run at.'
    , type: 'number'
    , default: 7105
    })
    .option('app-url', {
      describe: 'Publicly accessible URL to the app unit.'
    , type: 'string'
    })
    .option('auth-options', {
      describe: 'JSON array of options to pass to the auth unit.'
    , type: 'string'
    , default: '[]'
    })
    .option('auth-port', {
      describe: 'The port the auth unit should run at.'
    , type: 'number'
    , default: 7120
    })
    .option('auth-secret', {
      describe: 'The secret to use for auth JSON Web Tokens. Anyone who ' +
        'knows this token can freely enter the system if they want, so keep ' +
        'it safe.'
    , type: 'string'
    , default: 'kute kittykat'
    })
    .option('auth-type', {
      describe: 'The type of auth unit to start. openid (OpenID 2.0) is deprecated, ' +
        'use oauth2 instead.'
    , type: 'string'
    , choices: ['mock', 'ldap', 'oauth2', 'saml2', 'openid']
    , default: 'mock'
    })
    .option('auth-url', {
      alias: 'a'
    , describe: 'URL to the auth unit.'
    , type: 'string'
    })
    .option('bind-app-dealer', {
      describe: 'The address to bind the app-side ZeroMQ DEALER endpoint to.'
    , type: 'string'
    , default: 'tcp://127.0.0.1:7112'
    })
    .option('bind-app-pub', {
      describe: 'The address to bind the app-side ZeroMQ PUB endpoint to.'
    , type: 'string'
    , default: 'tcp://127.0.0.1:7111'
    })
    .option('bind-app-pull', {
      describe: 'The address to bind the app-side ZeroMQ PULL endpoint to.'
    , type: 'string'
    , default: 'tcp://127.0.0.1:7113'
    })
    .option('bind-dev-dealer', {
      describe: 'The address to bind the device-side ZeroMQ DEALER endpoint to.'
    , type: 'string'
    , default: 'tcp://127.0.0.1:7115'
    })
    .option('bind-dev-pub', {
      describe: 'The address to bind the device-side ZeroMQ PUB endpoint to.'
    , type: 'string'
    , default: 'tcp://127.0.0.1:7114'
    })
    .option('bind-dev-pull', {
      describe: 'The address to bind the device-side ZeroMQ PULL endpoint to.'
    , type: 'string'
    , default: 'tcp://127.0.0.1:7116'
    })
    .option('cleanup', {
      describe: 'Attempt to reset the device between uses by uninstalling ' +
        'apps, stopping processes left running over adb, removing new files ' +
        'from /data/local/tmp and clearing caches. Does not do a perfect ' +
        'job currently. Negate with --no-cleanup.'
    , type: 'boolean'
    , default: true
    })
    .option('cleanup-disable-bluetooth', {
      describe: 'Whether to disable Bluetooth during cleanup.'
    , type: 'boolean'
    , default: false
    })
    .option('cleanup-bluetooth-bonds', {
      describe: 'Whether to remove Bluetooth bonds during cleanup.'
    , type: 'boolean'
    , default: false
    })
    .option('cleanup-restore-settings', {
      describe: 'Whether to put some device settings back during cleanup to what they were ' +
        'before the session: Wi-Fi, airplane mode (Android 11 and later), HTTP proxy, ringer ' +
        'mode, font size (Android 7 and later), and screen size and density. Also undoes what ' +
        'an operator changed on the device while somebody used it. Wi-Fi and airplane mode are ' +
        'left alone on devices connected over the network.'
    , type: 'boolean'
    , default: false
    })
    .option('cleanup-folder', {
      describe: 'Whether to remove pre-defined folder during cleanup. ' +
        'eg. "--cleanup-folder /data/local /tmp"'
    , type: 'array'
    , default: []
    })
    .option('group-timeout', {
      alias: 't'
    , describe: 'Timeout in seconds for automatic release of inactive devices.'
    , type: 'number'
    , default: 900
    })
    .option('auto-restore-owner', {
      describe: 'Keep a device for the same user whenever it disappears, goes offline or loses ' +
        'its device worker while in use, not only when a reboot asked for it. Off by default: ' +
        'such a device is released.'
    , type: 'boolean'
    , default: false
    })
    .option('usage-retention-days', {
      describe: 'Delete device usage history older than this many days. ' +
        '0 keeps it forever.'
    , type: 'number'
    , default: 365
    })
    .option('lock-rotation', {
      describe: 'Whether to lock rotation when devices are being used. ' +
        'Otherwise changing device orientation may not always work due to ' +
        'sensitive sensors quickly or immediately reverting it back to the ' +
        'physical orientation.'
    , type: 'boolean'
    })
    .option('mute-master', {
      describe: 'Whether to mute master volume.'
    , choices: ['always', 'inuse', 'never']
    , default: 'never'
    , coerce: val => {
        if (val === true) {
          return 'inuse' // For backwards compatibility.
        }

        if (val === false) {
          return 'never' // For backwards compatibility.
        }

        return val
      }
    })
    .option('port', {
      alias: ['p', 'poorxy-port']
    , describe: 'The port STF should run at.'
    , type: 'number'
    , default: 7100
    })
    .option('provider', {
      describe: 'Name shown in the UI. Defaults to the hostname for Android and the Mac ' +
        'computer name for local iOS devices. Use --no-provider to disable Android only.'
    , type: 'string'
    })
    .middleware(argv => {
      // Resolve the Android name once, before migration. A bare --provider parses as ''.
      // Keep the original option for Mac discovery and --no-provider.
      argv.androidProviderName = String(argv.provider || os.hostname())
    })
    .option('ios-config', {
      describe: 'JSON configuration of explicitly selected Linux USB iPhones.'
    , type: 'string'
    })
    .option('ios-state-dir', {
      describe: 'Private persistent iOS state directory (default ~/.stf-ios-local).'
    , type: 'string'
    })
    .option('ios', {
      describe: 'On macOS, expose booted iOS simulators and connected iPhones. ' +
        'Negate with --no-ios.'
    , type: 'boolean'
    , default: true
    })
    .option('provider-max-port', {
      describe: 'Highest port number for device workers to use.'
    , type: 'number'
    , default: 7700
    })
    .option('provider-min-port', {
      describe: 'Lowest port number for device workers to use.'
    , type: 'number'
    , default: 7400
    })
    .option('public-ip', {
      describe: 'The IP or hostname to use in URLs.'
    , type: 'string'
    , default: 'localhost'
    })
    .option('device-audio', {
      describe: 'Let viewers listen to the media sound of Android 12+ devices in the ' +
        'browser. Needs the scrcpy-server jar. The speaker of the device is silent ' +
        'while somebody listens.'
    , type: 'boolean'
    , default: false
    })
    .option('screen-codec', {
      describe: 'The codec of the Android screen stream: auto (default) uses ' +
        'H.264 from scrcpy-server where the browser and device support it ' +
        'and minicap JPEG elsewhere, jpeg always uses minicap.'
    , type: 'string'
    , choices: ['auto', 'jpeg']
    , coerce: function(val: string) {
        return String(val).trim().toLowerCase()
      }
    , default: 'auto'
    })
    .option('screen-access', {
      describe: 'Let only viewers with an STF session or token that may see the ' +
        'device open its screen. Negate with --no-screen-access.'
    , type: 'boolean'
    , default: true
    })
    .option('screen-reset', {
      describe: 'Go back to home screen and reset screen rotation ' +
        'when user releases device. Negate with --no-screen-reset.'
    , type: 'boolean'
    , default: true
    })
    .option('screen-ws-url-pattern', {
      describe: 'Publicly accessible URL pattern to use for the screen WebSocket.'
    , type: 'string'
    , default: 'ws://${publicIp}:${publicPort}'
    })
    .option('scrcpy-server', {
      describe: 'Path to scrcpy-server v5.0.1 for the H.264 screen. ' +
        'Without it the screen uses minicap only.'
    , type: 'string'
    , default: process.env.STF_SCRCPY_SERVER
    })
    .option('serial', {
      describe: 'Only use devices with these serial numbers.'
    , type: 'array'
    })
    .option('storage-options', {
      describe: 'JSON array of options to pass to the storage unit.'
    , type: 'string'
    , default: '[]'
    })
    .option('storage-plugin-apk-port', {
      describe: 'The port the storage-plugin-apk unit should run at.'
    , type: 'number'
    , default: 7104
    })
    .option('storage-plugin-image-port', {
      describe: 'The port the storage-plugin-image unit should run at.'
    , type: 'number'
    , default: 7103
    })
    .option('storage-port', {
      describe: 'The port the storage unit should run at.'
    , type: 'number'
    , default: 7102
    })
    .option('storage-type', {
      describe: 'The type of storage unit to start.'
    , type: 'string'
    , choices: ['temp', 's3']
    , default: 'temp'
    })
    .option('trusted-issuers-config', {
      describe: 'Path to a JSON file listing OIDC issuers (such as GitLab CI or GitHub ' +
        'Actions) whose ID tokens the API accepts as bearer tokens. Passed to the api ' +
        'unit. See doc/trusted-issuers.md.'
    , type: 'string'
    })
    .option('user-profile-url', {
      describe: 'URL to external user profile page'
    , type: 'string'
    })
    .option('vnc-initial-size', {
      describe: 'The initial size to use for the experimental VNC server.'
    , type: 'string'
    , default: '600x800'
    , coerce: function(val: string) {
        var size = val.split('x').map(Number)
        if (size.length !== 2 || !size.every(function(n) {
          return Number.isInteger(n) && n > 0
        })) {
          throw new Error('Invalid --vnc-initial-size "' + val + '", expected WIDTHxHEIGHT')
        }
        return size
      }
    })
    .option('websocket-port', {
      describe: 'The port the websocket unit should run at.'
    , type: 'number'
    , default: 7110
    })
    .option('websocket-url', {
      describe: 'Publicly accessible URL to the websocket unit.'
    , type: 'string'
    })
    .epilog('Each option can be be overwritten with an environment variable ' +
      'by converting the option to uppercase, replacing dashes with ' +
      'underscores and prefixing it with `STF_LOCAL_` (e.g. ' +
      '`STF_LOCAL_ALLOW_REMOTE`).')

  return cookieutil.addCookieOptions(y)
}

type CliArg = string | number
// yargs also returns false for --no-provider, even though --provider takes a string.
type LocalArgs = CommandArgv<typeof builder, {
  provider: string | false | undefined
  androidProviderName: string
}>

// The serials go right after the command name. Placed last they would be
// swallowed by an array option such as --cleanup-folder, and the provider
// would then handle every device.
var providerArgs = function(argv: LocalArgs) {
  var util = require('util')

  return ([
      'provider'
    ] as CliArg[])
    .concat(argv.serial as CliArg[])
    .concat([
      '--name', argv.androidProviderName
    , '--min-port', argv.providerMinPort
    , '--max-port', argv.providerMaxPort
    , '--connect-sub', argv.bindDevPub
    , '--connect-push', argv.bindDevPull
    , '--group-timeout', argv.groupTimeout
    , '--public-ip', argv.publicIp
    , '--storage-url'
    , util.format('http://localhost:%d/', argv.port)
    , '--adb-host', argv.adbHost
    , '--adb-port', argv.adbPort
    , '--vnc-initial-size', argv.vncInitialSize.join('x')
    , '--mute-master', argv.muteMaster
    , '--screen-ws-url-pattern', argv.screenWsUrlPattern
    , '--screen-codec', argv.screenCodec
    ])
    .concat(argv.allowRemote ? ['--allow-remote'] : [])
    .concat(argv.screenAccess ? [
      '--screen-access-api-url', util.format('http://127.0.0.1:%d', argv.apiPort)
    , '--screen-access-origin', new URL(argv.appUrl || util.format('http://%s:%d', argv.publicIp, argv.port)).origin
    ] : [])
    .concat(argv.deviceAudio ? ['--device-audio'] : [])
    .concat(argv.lockRotation ? ['--lock-rotation'] : [])
    .concat(!argv.cleanup ? ['--no-cleanup'] : [])
    .concat(argv.cleanupDisableBluetooth ? ['--cleanup-disable-bluetooth'] : [])
    .concat(argv.cleanupBluetoothBonds ? ['--cleanup-bluetooth-bonds'] : [])
    .concat(argv.cleanupRestoreSettings ? ['--cleanup-restore-settings'] : [])
    .concat(argv.cleanupFolder.length ?
      ['--cleanup-folder' as CliArg].concat(argv.cleanupFolder) : [])
    .concat(!argv.screenReset ? ['--no-screen-reset'] : [])
    .concat(argv.scrcpyServer ? ['--scrcpy-server', argv.scrcpyServer] : [])
}

// Throws when the gateway cannot work with the public address or the provider, so that STF stops
// before it starts any unit.
var adbGatewayArgs = function(argv: Pick<LocalArgs, 'adbGatewayPort' | 'androidProviderName'
  | 'apiPort' | 'appUrl' | 'port' | 'provider' | 'providerMaxPort' | 'providerMinPort' | 'publicIp'>
): CliArg[] {
  var util = require('util')
  var provider = argv.androidProviderName

  if (argv.provider === false) {
    throw new Error('--adb-gateway needs the local Android provider, which is turned off')
  }
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(provider)) {
    throw new Error('--adb-gateway needs a --provider name of letters, digits, dots, ' +
      'underscores and hyphens only')
  }

  var publicUrl = new URL(argv.appUrl ||
    util.format('http://%s:%d', argv.publicIp, argv.port)).origin + '/'
  try {
    originUrl(publicUrl, 'The public URL')
  }
  catch {
    throw new Error(util.format('--adb-gateway cannot serve %s, because stc accepts plain HTTP ' +
      'only on loopback. Use --public-ip localhost, or put STF behind HTTPS and set --app-url.'
    , publicUrl))
  }

  var listen = util.format('127.0.0.1:%d', argv.adbGatewayPort)
  var stfUrl = util.format('http://127.0.0.1:%d/', argv.apiPort)
  var route = util.format('%s=127.0.0.1:%d-%d'
  , provider, argv.providerMinPort, argv.providerMaxPort)

  // The gateway's own checks, which would otherwise stop it after the other units have started
  var {StfAccess} = require('../../units/adb-gateway/access.js')
  var {parseListen, parseProvider} = require('../../units/adb-gateway/settings.js')
  function check(ports: string, run: () => unknown) {
    try {
      run()
    }
    catch (err) {
      throw new Error(util.format('--adb-gateway cannot use %s: %s', ports, (err as Error).message))
    }
  }
  check(util.format('--adb-gateway-port %d', argv.adbGatewayPort), () => parseListen(listen))
  check(util.format('--api-port %d', argv.apiPort)
  , () => parseListen(util.format('127.0.0.1:%d', argv.apiPort)))
  check(util.format('--provider-min-port %d with --provider-max-port %d'
  , argv.providerMinPort, argv.providerMaxPort), () => new StfAccess({
    stfUrl
  , providers: Object.fromEntries([parseProvider(route)])
  }))

  return [
    'adb-gateway'
  , '--listen', listen
  , '--stf-url', stfUrl
  , '--public-url', publicUrl
  , '--provider', route
  ]
}

// --trusted-issuers-config is passed only when set, so the api unit's own default (and its
// STF_API_ environment variable) apply otherwise.
var apiArgs = function(argv: LocalArgs) {
  var util = require('util')
  return ([
      'api'
    , '--port', argv.apiPort
    , '--secret', argv.authSecret
    , '--storage-url'
    , util.format('http://localhost:%d/', argv.port)
    , '--connect-push', argv.bindAppPull
    , '--connect-sub', argv.bindAppPub
    , '--connect-push-dev', argv.bindDevPull
    , '--connect-sub-dev', argv.bindDevPub
    ] as CliArg[])
    .concat(argv.trustedIssuersConfig ?
      ['--trusted-issuers-config', argv.trustedIssuersConfig] : [])
}

var authArgs = function(
  argv: {
    authType: string
    authPort: number
    authSecret: string
    appUrl?: string | undefined
    publicIp: string
    port: number
    authOptions: string
  }
, cookieArgs: CliArg[] = []
): CliArg[] {
  var util = require('util')
  var args: CliArg[] = [
    util.format('auth-%s', argv.authType)
  , '--port', argv.authPort
  , '--secret', argv.authSecret
  , '--app-url', argv.appUrl || util.format(
      'http://%s:%d/'
    , argv.publicIp
    , argv.port
    )
  ]
  if (argv.authType === 'mock' || argv.authType === 'ldap') {
    args = args.concat(cookieArgs)
  }
  return args.concat(JSON.parse(argv.authOptions))
}

// Options named like a port that no unit listens on: the ADB server's port, an alias of --port,
// and the range for the devices. A busy port in that range only matters to the device that gets
// it, and does not stop STF.
var otherPorts = ['adb-port', 'poorxy-port', 'provider-min-port', 'provider-max-port']

// Finds the options whose port is already in use. Goes by the names of the options, so that a new
// unit with a --*-port or --bind-* option is checked too, and listens like the unit will, because
// the address decides whether two programs can share a port.
var busyPorts = async function(argv: Record<string, unknown>): Promise<string[]> {
  const servers: net.Server[] = []

  function isBusy(port: number, host?: string) {
    return new Promise<boolean>((resolve, reject) => {
      // A client that reconnects to its old port would keep the server from closing
      const server = net.createServer(socket => socket.destroy())
      server.once('error', reject)
      server.listen({port, host}, () => {
        servers.push(server)
        resolve(false)
      })
    })
      // The unit itself reports anything else, such as a port that needs more rights
      .catch((err: NodeJS.ErrnoException) => err.code === 'EADDRINUSE')
  }

  const busy: string[] = []
  // The ports stay open until all are checked, which also finds two options with the same port
  for (const [option, value] of Object.entries(argv)) {
    if (/(^|-)port$/.test(option) && !otherPorts.includes(option)) {
      const gateway = option === 'adb-gateway-port'
      if ((!gateway || argv.adbGateway) &&
        await isBusy(value as number, gateway ? '127.0.0.1' : undefined)) {
        // --ios-config replaces --port
        busy.push(option === 'port' && argv.iosConfig ?
          `the publicOrigin port ${value} in --ios-config` : `--${option} ${value}`)
      }
    }
    else if (option.startsWith('bind-')) {
      const [, host, port] = /^tcp:\/\/(.+):(\d+)$/.exec(String(value)) || []
      if (host && await isBusy(Number(port)
      , host === '*' ? '0.0.0.0' : host.replace(/^\[|\]$/g, ''))) {
        busy.push(`--${option} ${value}`)
      }
    }
  }
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  return busy
}

var handler = async function(argv: LocalArgs) {
  var util = require('util')
  var path = require('path')

  var logger = require('../../util/logger.js').default
  var log = logger.createLogger('cli:local')
  var procutil = require('../../util/procutil.js').default

  if (argv.adbGateway && !argv.iosConfig) {
    try {
      adbGatewayArgs(argv)
    }
    catch (err) {
      log.fatal((err as Error).message)
      process.exit(1)
    }
  }

  // Each forked process waits for signals to stop, and so we run over the
  // default limit of 10. So, it's not a leak, but a refactor wouldn't hurt.
  process.setMaxListeners(20)

  const iosPorts = [argv.port, argv.appPort, argv.apiPort, argv.authPort, argv.websocketPort
    , argv.storagePort, argv.storagePluginImagePort, argv.storagePluginApkPort
    , ...(argv.adbGateway ? [argv.adbGatewayPort] : [])
    , ...Array.from({length: Math.max(0, argv.providerMaxPort - argv.providerMinPort + 1)}
      , (_, index) => argv.providerMinPort + index)]
  let ios: Awaited<ReturnType<typeof prepareLocalIos | typeof prepareMacIos>> | undefined
  if (argv.iosConfig) {
    ios = await prepareLocalIos({
      configFile: argv.iosConfig
    , ...(argv.iosStateDir ? {stateDirectory: argv.iosStateDir} : {})
    , apiPort: argv.apiPort, storagePort: argv.storagePort
    , push: argv.bindDevPull, sub: argv.bindDevPub
    , excludedPorts: iosPorts
    })
  }
  else if (process.platform === 'darwin' && argv.ios) {
    ios = await prepareMacIos({
      publicOrigin: new URL(argv.appUrl ||
        util.format('http://%s:%d', argv.publicIp, argv.port)).origin
    , provider: argv.provider
    , apiPort: argv.apiPort, storagePort: argv.storagePort
    , push: argv.bindDevPull, sub: argv.bindDevPub
    , excludedPorts: iosPorts
    })
  }
  if (argv.iosConfig && ios && 'config' in ios) {
    const origin = new URL(ios.config.publicOrigin)
    argv.port = Number(origin.port || 80)
    argv.publicIp = origin.hostname
    argv.websocketUrl = ios.config.publicOrigin + '/'
    if (!ios.config.android) {
      argv.provider = false
    }
  }

  function run(gatewayArgs: CliArg[] | undefined) {
    // Shared by the app and the gateway for the ADB badge. It goes through the environment,
    // because the arguments of every unit are logged.
    var gatewayUrl = util.format('http://127.0.0.1:%d', argv.adbGatewayPort)
    var gatewayEnv = gatewayArgs ? {
      env: {
        ...process.env
      , STF_ADB_TUNNEL_GATEWAY_URL: gatewayUrl
      , STF_ADB_TUNNEL_GATEWAY_TOKEN: randomBytes(32).toString('hex')
      }
    } : {}

    var cookieArgs: CliArg[] = argv.cookieSameSite ?
      ['--cookie-same-site', argv.cookieSameSite] :
      []
    var cookieSecure = cookieutil.resolveCookieSecure(argv.cookieSecure)
    if (cookieSecure === true) {
      cookieArgs.push('--cookie-secure')
    }
    else if (cookieSecure === false) {
      cookieArgs.push('--no-cookie-secure')
    }

    var procs = [
      // app triproxy
      procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'triproxy', 'app001'
        , '--bind-pub', argv.bindAppPub
        , '--bind-dealer', argv.bindAppDealer
        , '--bind-pull', argv.bindAppPull
        ])

      // device triproxy
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'triproxy', 'dev001'
        , '--bind-pub', argv.bindDevPub
        , '--bind-dealer', argv.bindDevDealer
        , '--bind-pull', argv.bindDevPull
        ])

      // processor one
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'processor', 'proc001'
        , '--connect-app-dealer', argv.bindAppDealer
        , '--connect-dev-dealer', argv.bindDevDealer
        ]
        .concat(argv.autoRestoreOwner ? ['--auto-restore-owner'] : []))

      // processor two
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'processor', 'proc002'
        , '--connect-app-dealer', argv.bindAppDealer
        , '--connect-dev-dealer', argv.bindDevDealer
        ]
        .concat(argv.autoRestoreOwner ? ['--auto-restore-owner'] : []))

      // reaper one
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'reaper', 'reaper001'
        , '--connect-push', argv.bindDevPull
        , '--connect-sub', argv.bindAppPub
        , '--usage-retention-days', argv.usageRetentionDays
        ])

      // auth
    , procutil.fork(path.resolve(import.meta.dirname, '..'), authArgs(argv, cookieArgs))

      // app
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'app'
        , '--port', argv.appPort
        , '--secret', argv.authSecret
        , '--auth-url', argv.authUrl || util.format(
            'http://%s:%d/auth/%s/'
          , argv.publicIp
          , argv.port
          , {
            oauth2: 'oauth'
          , saml2: 'saml'
          }[argv.authType] || argv.authType
          )
        , '--websocket-url', argv.websocketUrl || util.format(
            'http://%s:%d/'
          , argv.publicIp
          , argv.websocketPort
          )
        ]
        .concat(cookieArgs)
        .concat((function() {
          var extra: CliArg[] = []
          if (argv.userProfileUrl) {
            extra.push('--user-profile-url', argv.userProfileUrl)
          }
          return extra
        })()), gatewayEnv)

      // api
    , procutil.fork(path.resolve(import.meta.dirname, '..'), apiArgs(argv))

      // groups engine
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'groups-engine'
        , '--connect-push', argv.bindAppPull
        , '--connect-sub', argv.bindAppPub
        , '--connect-push-dev', argv.bindDevPull
        , '--connect-sub-dev', argv.bindDevPub
      ])

      // websocket
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'websocket'
        , '--port', argv.websocketPort
        , '--secret', argv.authSecret
        , '--storage-url'
        , util.format('http://localhost:%d/', argv.port)
        , '--connect-sub', argv.bindAppPub
        , '--connect-push', argv.bindAppPull
        ])

      // storage
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          util.format('storage-%s', argv.storageType)
        , '--port', argv.storagePort
        , '--api-url', util.format('http://127.0.0.1:%d', argv.apiPort)
        ].concat(JSON.parse(argv.storageOptions)))

      // image processor
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'storage-plugin-image'
        , '--port', argv.storagePluginImagePort
        , '--storage-url'
        , util.format('http://localhost:%d/', argv.port)
        ])

      // apk processor
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'storage-plugin-apk'
        , '--port', argv.storagePluginApkPort
        , '--storage-url'
        , util.format('http://localhost:%d/', argv.port)
        ])

      // poorxy
    , procutil.fork(path.resolve(import.meta.dirname, '..'), [
          'poorxy'
        , '--port', argv.port
        , '--app-url'
        , util.format('http://localhost:%d/', argv.appPort)
        , '--auth-url'
        , util.format('http://localhost:%d/', argv.authPort)
        , '--api-url'
        , util.format('http://localhost:%d/', argv.apiPort)
        , '--websocket-url'
        , util.format('http://localhost:%d/', argv.websocketPort)
        , '--storage-url'
        , util.format('http://localhost:%d/', argv.storagePort)
        , '--storage-plugin-image-url'
        , util.format('http://localhost:%d/', argv.storagePluginImagePort)
        , '--storage-plugin-apk-url'
        , util.format('http://localhost:%d/', argv.storagePluginApkPort)
        , '--ios-screen-routes', JSON.stringify(ios?.routes || {})
        ]
        .concat(gatewayArgs ? ['--adb-gateway-url', gatewayUrl] : []))
    ]

    if (gatewayArgs) {
      procs.push(procutil.fork(path.resolve(import.meta.dirname, '..'), gatewayArgs, gatewayEnv))
    }

    if (argv.provider !== false) {
      procs.push(procutil.fork(path.resolve(import.meta.dirname, '..')
        , providerArgs(argv)))
    }

    ios?.start().catch(error => {
      log.fatal('Unable to start local iOS devices', error)
      shutdown().then(() => process.exit(1))
    })

    function shutdown() {
      log.info('Shutting down all child processes')
      return Promise.all([ios?.stop(), ...procs.map(function(proc) {
        return proc.stop()
      })])
    }

    process.on('SIGINT', function() {
      log.info('Received SIGINT, waiting for processes to terminate')
      ios?.stop()
    })

    process.on('SIGTERM', function() {
      log.info('Received SIGTERM, waiting for processes to terminate')
      ios?.stop()
    })

    return Promise.all(procs)
      .then(function() {
        return shutdown().then(() => process.exit(0))
      })
      .catch(function(err) {
        log.fatal('Child process had an error', err.stack)
        return shutdown()
          .then(function() {
            process.exit(1)
          })
      })
  }

  try {
    // --ios-config may have changed the public address or turned the Android provider off
    const gatewayArgs = argv.adbGateway ? adbGatewayArgs(argv) : undefined
    const busy = await busyPorts(argv)
    if (busy.length) {
      log.fatal('Already in use: %s. Stop the other program or choose another port.'
      , busy.join(', '))
      await ios?.stop()
      process.exit(1)
    }
    await procutil.fork(path.resolve(import.meta.dirname, '..'), ['migrate'])
    return await run(gatewayArgs)
  }
  finally {
    await ios?.stop()
  }
}

export {
  command, describe, builder, handler, providerArgs, apiArgs, adbGatewayArgs, authArgs, busyPorts
}
