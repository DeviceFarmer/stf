import {libraryBodies, type BodyCamera, type CameraKind} from './bodies'

export type CameraPosition = 'left' | 'center' | 'right'

export interface CameraChoice {
  kind: CameraKind

  /** Only a pinhole can be in a corner. */
  position: CameraPosition
}

// The library draws phones in tenths of a millimeter
const unitsPerInch = 254

export const cameraKinds: CameraKind[] = ['punch', 'island', 'notch']
export const cameraPositions: CameraPosition[] = ['left', 'center', 'right']

const cameras = libraryBodies.flatMap(({camera}) => (camera ? [camera] : []))

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

/** What a camera of that kind usually measures, in inches, going by the phones in the library. */
function typicalCamera(kind: CameraKind): BodyCamera {
  const centered = cameras.filter((camera) => camera.kind === kind && camera.side === undefined)
  const inches = (measure: 'width' | 'height' | 'top') => (
    median(centered.map((camera) => camera[measure])) / unitsPerInch)
  return {kind, width: inches('width'), height: inches('height'), top: inches('top')}
}

export const typicalCameras = Object.fromEntries(cameraKinds.map((kind) => [kind, typicalCamera(kind)])) as
  Record<CameraKind, BodyCamera>

/** A pinhole in a corner. Those in the library have other sizes, so their distances are taken by their height. */
function cornerCamera(): BodyCamera & {side: number} {
  const {kind, width, height} = typicalCameras.punch
  const corners = cameras.flatMap(({side, top, height: size}) => (
    side === undefined ? [] : [{side: side / size, top: top / size}]))
  return {
    kind, width, height
    , top: median(corners.map(({top}) => top)) * height
    , side: median(corners.map(({side}) => side)) * height
  }
}

export const typicalCornerCamera = cornerCamera()
