export interface NaturalDisplaySize {
  readonly width: number
  readonly height: number
}

interface TouchTarget extends NaturalDisplaySize {
  readonly rotation: number
}

/**
 * Where the touch backend has to press for a point of the screen. Both are fractions, of the
 * screen as it is now and of the range of the backend. They only differ after "wm size".
 */
export function nativeTouchPoint(
  point: {x: number, y: number}
, target: TouchTarget
, range: NaturalDisplaySize
, kind: 'panel' | 'agent'
): {x: number, y: number} {
  const {width, height, rotation} = target
  if (width === range.width && height === range.height) {
    return point
  }
  if (kind === 'agent') {
    // STFService takes pixels, but turns them on a screen of the size it started with
    const right = rotation === 90 || rotation === 180 ? range.width - width : 0
    const bottom = rotation === 180 || rotation === 270 ? range.height - height : 0
    return {
      x: (point.x * width + right) / range.width
    , y: (point.y * height + bottom) / range.height
    }
  }
  // Android scales the screen to the panel and centers it, with bars if the shape is another one
  const scale = Math.min(range.width / width, range.height / height)
  const place = (fraction: number, size: number, panel: number) =>
    (fraction - 0.5) * size * scale / panel + 0.5
  return {x: place(point.x, width, range.width), y: place(point.y, height, range.height)}
}

/** Legacy touch backends are bound to the primary display and its starting axes. */
export function requiresDisplayInput(
  target: NaturalDisplaySize, primary: NaturalDisplaySize
): boolean {
  return target.width !== primary.width || target.height !== primary.height
}
