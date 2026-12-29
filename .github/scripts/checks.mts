//
// The per-leg check columns, in the order a leg proves them, in one place.
//
// The order is semantic: android-verdict.mts names the deepest layer that broke
// by walking it, and render-report.mts renders one table column per entry in the
// same order. Splitting the list across files let the two disagree.
//
// All but the last are device capability, most fundamental first. `teardown` is
// last because it is about the runner rather than the device, and it is only
// knowable once the leg script has exited.
//
// usage: node checks.mts seed <checks.json>
//

import fs from 'fs'

export interface Layer {
  key: string
  label: string
  seed: string
  gating: boolean
  failure: string
  blurb: string
}

// A value is `pass`, `fail`, `warn`, `skip` (the leg never got there) or
// `na: <reason>`: the layer was reached, and this Android version cannot do it.
export type Checks = Record<string, string | undefined>

// seed    what a leg records before it has reached the layer. `image` is the
//         exception: reaching the leg script at all proves the image exists,
//         and an unpublished one is recorded by the workflow instead.
// gating  whether a failure fails the leg. A new check can start without it until
//         it has a clean history.
// failure how android-verdict.mts words a failure of this layer.
// blurb   how the report's legend explains the column.
var LAYERS: Layer[] = [
  {
    key: 'image'
  , label: 'Image'
  , seed: 'pass'
  , gating: true
  , failure: 'no published system image for that api and arch'
  , blurb: 'a system image is published for that API and arch'
  }
, {
    key: 'emulator_boot'
  , label: 'Boot'
  , seed: 'skip'
  , gating: true
  , failure: 'the emulator never booted'
  , blurb: 'emulator reached `sys.boot_completed` and answers adb'
  }
, {
    key: 'stf_device_present'
  , label: 'In STF'
  , seed: 'skip'
  , gating: true
  , failure: 'STF never saw the device'
  , blurb: 'the device registered with the STF provider'
  }
, {
    key: 'stf_device_usable'
  , label: 'Usable'
  , seed: 'skip'
  , gating: true
  , failure: 'STF never marked the device present and ready'
  , blurb: 'STF offered it as `Use` and handed over control'
  }
, {
    key: 'subscriber_properties'
  , label: 'SIM IDs'
  , seed: 'skip'
  , gating: true
  , failure: 'the SIM identifiers never reached the device document'
  , blurb: 'imei, imsi, iccid and phoneNumber landed on the device ' +
      'document, which from API 23 up needs an STFService build whose agent ' +
      'answers `--telephony` (a leg whose emulator reports no usable SIM ' +
      'records a pass, because there is nothing to read)'
  }
, {
    key: 'screen_stream'
  , label: 'Screen'
  , seed: 'skip'
  , gating: true
  , failure: 'no minicap frames reached the browser'
  , blurb: 'minicap frames reached the browser canvas and kept changing'
  }
, {
    key: 'touch_roundtrip'
  , label: 'Touch'
  , seed: 'skip'
  , gating: true
  , failure: 'browser gestures did not reach the device'
  , blurb: 'a browser tap and swipe showed up in `getevent` on the device, at ' +
      'the coordinates they were aimed at: the tap within 5% of the centre of ' +
      'the touch axes, the swipe descending monotonically from 0.75 to 0.25 ' +
      '(on the emulator SELinux is permissive, or adbd is root from boot below ' +
      'API 24, which minitouch needs to open `/dev/input`)'
  }
, {
    key: 'device_shell'
  , label: 'Shell'
  , seed: 'skip'
  , gating: true
  , failure: 'the shell widget did not run a command'
  , blurb: 'the dashboard shell widget ran a command on it'
  }
, {
    key: 'h264_screen'
  , label: 'H.264'
  , seed: 'skip'
  , gating: true
  , failure: 'the screen did not stream H.264'
  , blurb: 'the browser drew the H.264 stream from scrcpy-server, and it lasted. On API 21 ' +
      'and 22, whose images have no working encoder, the minicap fallback is ' +
      'accepted if the STF log says why'
  }
, {
    key: 'file_upload'
  , label: 'Upload'
  , seed: 'skip'
  , gating: true
  , failure: 'the File Explorer did not upload a file to the device'
  , blurb: 'a file uploaded from the File Explorer reached `/data/local/tmp` with the same bytes'
  }
, {
    key: 'app_install'
  , label: 'Install'
  , seed: 'skip'
  , gating: true
  , failure: 'STF did not install and start an app'
  , blurb: 'an APK dropped on the dashboard was installed and started by STF'
  }
, {
    key: 'device_input'
  , label: 'Input'
  , seed: 'skip'
  , gating: true
  , failure: 'text, BACK or the mouse wheel did not reach an app'
  , blurb: 'the app got the typed text, Backspace, BACK and the mouse wheel in ' +
      'both directions'
  }
, {
    key: 'screenshot'
  , label: 'Screenshot'
  , seed: 'skip'
  , gating: true
  , failure: 'a screenshot did not show the screen'
  , blurb: 'a screenshot had the size of the display and showed the app'
  }
, {
    key: 'device_logs'
  , label: 'Logs'
  , seed: 'skip'
  , gating: true
  , failure: 'the Logs pane showed nothing from the device'
  , blurb: 'a line logged on the device showed up in the Logs pane'
  }
, {
    key: 'playwright_ui'
  , label: 'UI E2E'
  , seed: 'skip'
  , gating: true
  , failure: 'the web UI suite failed'
  , blurb: 'the rest of the Playwright web UI suite'
  }
, {
    key: 'remote_adb'
  , label: 'Remote ADB'
  , seed: 'skip'
  , gating: true
  , failure: 'Remote ADB did not work as on the device itself'
  , blurb: 'over `adb connect` to STF, `adb features` and exit codes were what ' +
      'that API level supports (`shell_v2` from API 24), 8 MiB came back from a ' +
      'push and pull unchanged, and an APK installed'
  }
, {
    key: 'session_cleanup'
  , label: 'Cleanup'
  , seed: 'skip'
  , gating: true
  , failure: 'a released session left something behind'
  , blurb: 'a release removed the app, the file and the background process of ' +
      'the session and kept STF running, and a session that ended with `adb root` ' +
      'left neither root nor its file to the next one (API 24 up, older images ' +
      'run adbd as root from boot)'
  }
, {
    key: 'battery_metrics'
  , label: 'Battery'
  , seed: 'skip'
  , gating: true
  , failure: 'the metrics did not have the battery of the device'
  , blurb: 'a new battery level reached the metrics, and the voltage, temperature ' +
      'and health there were those of the device'
  }
, {
    key: 'screen_access'
  , label: 'Screen access'
  , seed: 'skip'
  , gating: true
  , failure: 'the screen was not open to exactly the user of the device'
  , blurb: 'the user of the device could open its screen stream, and another user ' +
      'and a visitor without a session could not'
  }
, {
    key: 'input_access'
  , label: 'Input access'
  , seed: 'skip'
  , gating: true
  , failure: 'touch and shell did not work for exactly the user of the device'
  , blurb: 'taps and a shell command of the user of the device arrived on it, and ' +
      'those of another user did not'
  }
, {
    key: 'admin_release'
  , label: 'Admin release'
  , seed: 'skip'
  , gating: true
  , failure: 'an administrator could not take the device from its user, or anybody could'
  , blurb: 'an administrator released the device of another user, in the web UI and ' +
      'through the API, whose screen stream then ended, and an ordinary user could not'
  }
, {
    key: 'teardown'
  , label: 'Teardown'
  , seed: 'skip'
  , gating: false
  , failure: 'the emulator step did not exit cleanly after every check had passed'
  , blurb: 'the emulator action shut the AVD down and exited on its own'
  }
]

function notApplicable(reason: string) {
  if (!reason.trim()) {
    throw new Error('a check that does not apply needs a reason')
  }
  return 'na: ' + reason.trim()
}

function reasonOf(value: string | undefined) {
  var match = /^na: ([^]*\S)/.exec(value || '')
  return match ? match[1]! : null
}

// `na` without a reason is not a status, so it counts as unreached.
function statusOf(value: string | undefined) {
  return reasonOf(value) ? 'na' : value
}

// Precedence when two sources report the same layer: a failure anywhere wins,
// and one source reaching a layer beats another that never got to it. So a
// single `pass` does promote a `skip`; it is only `fail` that is sticky. A part
// that does not apply is not hidden by one that passed.
var RANK: Record<string, number> = {fail: 4, na: 3, pass: 2, skip: 1}

function rank(value: string | undefined) {
  return RANK[statusOf(value) || ''] || 0
}

function merge(current: string | undefined, incoming: string) {
  return rank(incoming) > rank(current) ? incoming : current
}

function seed() {
  var values: Checks = {}
  LAYERS.forEach(function(layer) {
    values[layer.key] = layer.seed
  })
  return values
}

function legend() {
  return LAYERS.map(function(layer) {
    return layer.label + ' = ' + layer.blurb + '.'
  }).join(' ')
}

export {
  LAYERS
, merge
, notApplicable
, reasonOf
, statusOf
, seed
, legend
}

if (import.meta.main) {
  if (process.argv[2] !== 'seed' || !process.argv[3]) {
    console.error('usage: checks.js seed <checks.json>')
    process.exit(2)
  }
  var values = seed()
  fs.writeFileSync(process.argv[3], JSON.stringify(values, null, 2))
  Object.keys(values).forEach(function(key) {
    console.log('check ' + key + ' = ' + values[key])
  })
}
