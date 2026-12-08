import type {ServicePlugin} from '../../../../types/device-plugins.js'

// The device's own rotation settings, saved when a user takes it and put back when they leave.
export interface RotationState {
  // Auto-rotate (system setting accelerometer_rotation).
  auto: boolean
  // The locked rotation in degrees (system setting user_rotation, a Surface.ROTATION_* index).
  rotation: 0 | 90 | 180 | 270
}

// A --lock-rotation session keeps the device's own settings here until it puts them back, so a
// session that ends without that (worker crash, device gone) does not make its lock look like the
// device's own setting to the next session. The content is in the rotation settings format.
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

// Parses the output of rotationSettingsCommand. A valid saved baseline wins over the live
// settings; an invalid one is ignored. With savedOnly, only the baseline counts.
export function parseRotationSettingsOutput(
  output: string, savedOnly = false
): RotationState | null {
  const separator = output.search(/^--\r?$/m)
  if (separator < 0) {
    return null
  }
  const saved = parseRotationSettings(output.slice(0, separator))
  return saved || savedOnly ? saved :
    parseRotationSettings(output.slice(separator).replace(/^--/, ''))
}

export function formatRotationSettings(state: RotationState) {
  return `${state.auto ? 1 : 0} ${degrees.indexOf(state.rotation)}`
}

// Writes a temporary file and renames it, so a failed write cannot truncate a saved baseline.
export function persistRotationBaselineCommand(state: RotationState) {
  return `echo '${formatRotationSettings(state)}' > ${rotationBaselinePath}.tmp && ` +
    `mv ${rotationBaselinePath}.tmp ${rotationBaselinePath} && echo ok`
}

// The restore goes through the agent, which does not confirm it. Removes the baseline once the
// live settings match it, waiting up to 2 seconds; otherwise the next session uses it again.
// Prints "ok" once there is no baseline left (adb shell does not report exit codes).
export function clearRotationBaselineCommand(state: RotationState) {
  return `[ -f ${rotationBaselinePath} ] || { echo ok; exit; }; i=0; while [ $i -lt 10 ]; do ` +
    `[ "$(echo $(${liveSettingsCommand}))" = '${formatRotationSettings(state)}' ] && ` +
    `{ rm -f ${rotationBaselinePath} && echo ok; exit; }; sleep 0.2; i=$((i+1)); done; ` +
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
