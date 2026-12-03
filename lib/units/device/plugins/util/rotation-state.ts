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

// Parses the output of rotationSettingsCommand. Returns null if it can't tell whether auto-rotate
// is on. An unset user_rotation is Android's default, ROTATION_0.
export function parseRotationSettings(output: string): RotationState | null {
  const [auto, user = 'null'] = output.trim().split(/\s+/)
  if (auto !== '0' && auto !== '1') {
    return null
  }
  const rotation = user === 'null' ? 0 : degrees[['0', '1', '2', '3'].indexOf(user)]
  if (typeof rotation !== 'number') {
    return null
  }
  return {auto: auto === '1', rotation}
}

export function restoreRotationState(
  service: Pick<ServicePlugin, 'freezeRotation' | 'thawRotation'>, state: RotationState
) {
  if (state.auto) {
    service.thawRotation()
  }
  else {
    service.freezeRotation(state.rotation)
  }
}
