import type {ServicePlugin} from '../../../../types/device-plugins.js'

// The device's own rotation settings, saved when a user takes it and put back when they leave.
export interface RotationState {
  // Auto-rotate (system setting accelerometer_rotation).
  auto: boolean
  // The locked rotation in degrees (system setting user_rotation, a Surface.ROTATION_* index).
  rotation: 0 | 90 | 180 | 270
}

export const rotationSettingsCommand =
  'settings get system accelerometer_rotation; settings get system user_rotation'

const degrees = [0, 90, 180, 270] as const

// Parses the output of rotationSettingsCommand, exactly one value per setting. Returns null for
// anything else. An unset user_rotation is Android's default, ROTATION_0.
export function parseRotationSettings(output: string): RotationState | null {
  const values = output.trim().split(/\s+/)
  const [auto, user] = values
  if (values.length !== 2 || !/^[01]$/.test(auto!) || !/^([0-3]|null)$/.test(user!)) {
    return null
  }
  return {auto: auto === '1', rotation: user === 'null' ? 0 : degrees[Number(user)]!}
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
