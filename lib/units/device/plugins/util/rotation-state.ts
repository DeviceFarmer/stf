import type {ServicePlugin} from '../../../../types/device-plugins.js'

// The device's own rotation settings, saved when a user takes it and put back when they leave.
export interface RotationState {
  // Auto-rotate (system setting accelerometer_rotation).
  auto: boolean
  // The locked rotation in degrees (system setting user_rotation, a Surface.ROTATION_* index).
  rotation: 0 | 90 | 180 | 270
}

// A session keeps the device's own settings here until it puts them back, so one that ends without
// that (worker crash, device gone) does not make its rotation look like the device's own setting to
// the next session. The content is in the rotation settings format.
export const rotationBaselinePath = '/data/local/tmp/stf-rotation-baseline-v1'

const liveSettingsCommand =
  'settings get system accelerometer_rotation; settings get system user_rotation'

// Prints the saved baseline (if any), a separator line, then the live settings.
export const rotationSettingsCommand =
  `cat ${rotationBaselinePath} 2>/dev/null; echo; echo --; ${liveSettingsCommand}`

const degrees = [0, 90, 180, 270] as const

// Parses rotation settings, exactly one value per setting. Returns null for anything else. An
// unset user_rotation is Android's default, ROTATION_0.
export function parseRotationSettings(output: string): RotationState | null {
  const values = output.trim().split(/\s+/)
  const [auto, user] = values
  if (values.length !== 2 || !/^[01]$/.test(auto!) || !/^([0-3]|null)$/.test(user!)) {
    return null
  }
  return {auto: auto === '1', rotation: user === 'null' ? 0 : degrees[Number(user)]!}
}

// Parses the output of rotationSettingsCommand. An invalid baseline counts as none. The live
// settings never print a separator, so the last one is the command's own.
export function parseRotationSettingsOutput(output: string) {
  const separators = [...output.matchAll(/^--\r?$/mg)]
  const separator = separators.at(-1)
  return {
    saved: separator ? parseRotationSettings(output.slice(0, separator.index)) : null
  , live: separator ?
      parseRotationSettings(output.slice(separator.index + separator[0].length)) : null
  }
}

export function formatRotationSettings(state: RotationState) {
  return `${state.auto ? 1 : 0} ${degrees.indexOf(state.rotation)}`
}

// Writes a temporary file and renames it, so a failed write cannot truncate a saved baseline. Until
// the new file is in storage, a device that loses power loses it. Older devices have no fsync.
export function persistRotationBaselineCommand(state: RotationState) {
  return `echo '${formatRotationSettings(state)}' > ${rotationBaselinePath}.tmp && ` +
    `mv ${rotationBaselinePath}.tmp ${rotationBaselinePath} && ` +
    `{ fsync ${rotationBaselinePath} >/dev/null 2>&1; echo ok; }`
}

// The live settings that match a saved state, as the shell prints them on one line. An unset
// user_rotation reads as "null", which the saved state stores as ROTATION_0.
function liveSettingsPatterns(state: RotationState) {
  const formatted = formatRotationSettings(state)
  return state.rotation === 0 ? `'${formatted}'|'${state.auto ? 1 : 0} null'` : `'${formatted}'`
}

// The restore goes through the agent, which does not confirm it. Removes the baseline once the
// live settings match it, waiting up to 2 seconds; otherwise the next session uses it again.
// Prints "ok" once there is no baseline left (adb shell does not report exit codes).
// Turning auto-rotate on makes Android save the rotation it has in memory, which can still be the
// one from before the restore, so the saved one is written again.
export function clearRotationBaselineCommand(state: RotationState) {
  const repair = state.auto ? 'case "$(settings get system accelerometer_rotation)" in ' +
    `1) settings put system user_rotation ${degrees.indexOf(state.rotation)};; esac; ` : ''
  return `[ -f ${rotationBaselinePath} ] || { echo ok; exit; }; i=0; while [ $i -lt 10 ]; do ` +
    `case "$(echo $(${liveSettingsCommand}))" in ${liveSettingsPatterns(state)}) ` +
    `rm -f ${rotationBaselinePath} && echo ok; exit;; esac; ${repair}` +
    'sleep 0.2; i=$((i+1)); done; ' +
    'echo the settings did not come back'
}

export function restoreRotationState(
  service: Pick<ServicePlugin, 'freezeRotation' | 'thawRotation'>, state: RotationState
) {
  if (state.auto) {
    // Thawing also sets user_rotation, so it keeps the saved one.
    service.thawRotation(state.rotation)
  }
  else {
    service.freezeRotation(state.rotation)
  }
}
