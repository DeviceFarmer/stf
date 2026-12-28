/**
* Copyright © 2022 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import {createRequire} from 'module'
import type {Argv} from 'yargs'
import type {CommandArgv} from '../../types/cli.js'
import {normalizeOrigin} from '../../util/screen-access.js'

var require = createRequire(import.meta.url)

var command = 'device'

var builder = function(yargs: Argv) {
  return yargs
    .strict()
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
    .option('boot-complete-timeout', {
      describe: 'How long to wait for boot to complete during device setup.'
    , type: 'number'
    , default: 60000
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
    .option('connect-port', {
      describe: 'Port allocated to adb connections.'
    , type: 'number'
    , demand: true
    })
    .option('connect-push', {
      alias: 'p'
    , describe: 'ZeroMQ PULL endpoint to connect to.'
    , array: true
    , demand: true
    })
    .option('connect-sub', {
      alias: 's'
    , describe: 'ZeroMQ PUB endpoint to connect to.'
    , array: true
    , demand: true
    })
    .option('connect-url-pattern', {
      describe: 'The URL pattern to use for `adb connect`.'
    , type: 'string'
    , default: '${publicIp}:${publicPort}'
    })
    .option('group-timeout', {
      alias: 't'
    , describe: 'Timeout in seconds for automatic release of inactive devices.'
    , type: 'number'
    , default: 900
    })
    .option('heartbeat-interval', {
      describe: 'Send interval in milliseconds for heartbeat messages.'
    , type: 'number'
    , default: 10000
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
    .option('provider', {
      alias: 'n'
    , describe: 'Name of the provider.'
    , type: 'string'
    , demand: true
    })
    .option('public-ip', {
      describe: 'The IP or hostname to use in URLs.'
    , type: 'string'
    , demand: true
    })
    .option('screen-frame-rate', {
      describe: 'The frame rate (frames/s) to be used for screen transport on the network. ' +
        'Float value must be > 0.0 otherwise the default behavior is kept'
    , type: 'number'
    , default: process.env.SCREEN_FRAME_RATE || -1
    })
    .option('screen-jpeg-quality', {
      describe: 'The JPG quality to use for the screen.'
    , type: 'number'
    , default: process.env.SCREEN_JPEG_QUALITY || 80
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
    .option('screen-h264-bit-rate', {
      describe: 'The H.264 screen bit rate (bits/s).'
    , type: 'number'
    , default: 4000000
    })
    .option('screen-h264-keyframe-interval', {
      describe: 'Seconds between periodic H.264 screen keyframes. Unset keeps ' +
        'the scrcpy default (10 s); keyframes are also sent on demand. Setting it ' +
        'can break H.264 on some Samsung Android 9 phones.'
    , type: 'number'
    , coerce: function(val: number) {
        if (!Number.isSafeInteger(val) || val <= 0) {
          throw new Error('--screen-h264-keyframe-interval must be a positive integer')
        }
        return val
      }
    })
    .option('screen-h264-max-fps', {
      describe: 'The highest H.264 screen frame rate.'
    , type: 'number'
    , default: 60
    })
    .option('screen-grabber', {
      describe: 'The tool to be used for screen capture: auto (default), ' +
        'minicap-bin or minicap-apk. auto uses minicap-bin where a native ' +
        'library exists for the device (Android 11 and earlier) and ' +
        'minicap-apk elsewhere.'
    , type: 'string'
    , choices: ['auto', 'minicap-bin', 'minicap-apk']
    , coerce: function(val: string) {
        return String(val).trim().toLowerCase()
      }
    , default: process.env.SCREEN_GRABBER || 'auto'
    })
    .option('screen-access-api-url', {
      describe: 'STF API URL that authorizes screen viewers. With ' +
        '--screen-access-origin, a viewer must have an STF session or token that may ' +
        'see the device; its screen closes when the owner changes.'
    , type: 'string'
    })
    .option('screen-access-origin', {
      describe: 'STF web origin, such as https://stf.example.org, that browsers ' +
        'open the screen from. Requires --screen-access-api-url.'
    , type: 'string'
    , coerce: function(val: string) {
        const origin = normalizeOrigin(val)
        if (!origin) {
          throw new Error('--screen-access-origin must be an http(s) origin without a path')
        }
        return origin
      }
    })
    .implies('screen-access-api-url', 'screen-access-origin')
    .implies('screen-access-origin', 'screen-access-api-url')
    .option('screen-ping-interval', {
      describe: 'The interval at which to send ping messages to keep the ' +
        'screen WebSocket alive.'
    , type: 'number'
    , default: 30000
    })
    .option('screen-port', {
      describe: 'Port allocated to the screen WebSocket.'
    , type: 'number'
    , demand: true
    })
    .option('screen-reset', {
      describe: 'Go back to home screen and reset screen rotation ' +
        'when user releases device. Negate with --no-screen-reset.'
    , type: 'boolean'
    , default: true
    })
    .option('screen-ws-url-pattern', {
      describe: 'The URL pattern to use for the screen WebSocket.'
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
      describe: 'The USB serial number of the device.'
    , type: 'string'
    , demand: true
    })
    .option('sim-refresh-interval', {
      describe: 'How often in milliseconds to re-read phone/SIM info while the ' +
        'device stays connected, so that a SIM card swap gets noticed without a ' +
        'reconnect. Zero by default: apart from the network type, the info is ' +
        'only read when the device connects.'
    , type: 'number'
    , default: 0
    })
    .option('storage-url', {
      alias: 'r'
    , describe: 'The URL to the storage unit.'
    , type: 'string'
    , demand: true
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
    .option('vnc-port', {
      describe: 'Port allocated to VNC connections.'
    , type: 'number'
    , demand: true
    })
}

var handler = function(argv: CommandArgv<typeof builder>) {
  return require('../../units/device/index.js').default({
    serial: argv.serial
  , provider: argv.provider
  , publicIp: argv.publicIp
  , endpoints: {
      sub: argv.connectSub
    , push: argv.connectPush
    }
  , groupTimeout: argv.groupTimeout * 1000 // change to ms
  , storageUrl: argv.storageUrl
  , adbHost: argv.adbHost
  , adbPort: argv.adbPort
  , screenFrameRate: argv.screenFrameRate
  , screenJpegQuality: argv.screenJpegQuality
  , screenGrabber: argv.screenGrabber
  , deviceAudio: argv.deviceAudio
  , screenCodec: argv.screenCodec
  , screenH264BitRate: argv.screenH264BitRate
  , screenH264MaxFps: argv.screenH264MaxFps
  , screenH264KeyframeInterval: argv.screenH264KeyframeInterval
  , screenAccessApiUrl: argv.screenAccessApiUrl
  , screenAccessOrigin: argv.screenAccessOrigin
  , scrcpyServer: argv.scrcpyServer
  , screenPingInterval: argv.screenPingInterval
  , screenPort: argv.screenPort
  , screenWsUrlPattern: argv.screenWsUrlPattern
  , connectUrlPattern: argv.connectUrlPattern
  , connectPort: argv.connectPort
  , vncPort: argv.vncPort
  , vncInitialSize: argv.vncInitialSize
  , heartbeatInterval: argv.heartbeatInterval
  , bootCompleteTimeout: argv.bootCompleteTimeout
  , muteMaster: argv.muteMaster
  , lockRotation: argv.lockRotation
  , cleanup: argv.cleanup
  , cleanupDisableBluetooth: argv.cleanupDisableBluetooth
  , cleanupBluetoothBonds: argv.cleanupBluetoothBonds
  , cleanupRestoreSettings: argv.cleanupRestoreSettings
  , cleanupFolder: argv.cleanupFolder
  , screenReset: argv.screenReset
  , simRefreshInterval: argv.simRefreshInterval
  })
}

export {command, builder, handler}
