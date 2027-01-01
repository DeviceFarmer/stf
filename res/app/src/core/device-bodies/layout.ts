import type {BodyButton, ButtonKind, ButtonSide, LibraryBody} from './bodies'

interface Size {
  width: number
  height: number
}

interface Rect extends Size {
  x: number
  y: number
}

export interface BodyLayout extends Size {

  /** How often the picture is turned counterclockwise, by a quarter. */
  turns: number

  /** The hole for the screen in the body, and the screen in that hole, in parts of 1 */
  hole: Rect
  screen: Rect
}

const isWide = ({width, height}: Size) => width > height
const turned = ({width, height}: Size): Size => ({width: height, height: width})

/** Where a part of the picture is after a quarter turn counterclockwise. */
function turnRect({x, y, width, height}: Rect, within: Size): Rect {
  return {x: y, y: within.width - x - width, width: height, height: width}
}

/** Laptops and TVs stand on something. */
const turns = ({type}: LibraryBody) => type !== 'laptop' && type !== 'tv'

/**
 * A body around a screen, as large as it has to be for the whole screen to fit.
 * The panel is the screen while the device is upright, as in the record of the device.
 */
export function bodyLayout(body: LibraryBody, panel: Size, rotation = 0): BodyLayout {
  const quarters = Math.round(rotation / 90)
  const shown = quarters % 2 ? turned(panel) : panel

  // A device that is upright while it is wide has a picture that is not
  const extra = isWide(panel) === isWide(body.screen) ? 0 : 1
  const times = turns(body) ? (quarters + extra) % 4 : 0
  let size: Size = {width: body.width, height: body.height}
  let hole: Rect = body.screen
  for (let turn = 0; turn < times; ++turn) {
    hole = turnRect(hole, size)
    size = turned(size)
  }

  const scale = Math.max(shown.width / hole.width, shown.height / hole.height)
  const width = shown.width / scale / hole.width
  const height = shown.height / scale / hole.height
  return {
    width: size.width * scale
    , height: size.height * scale
    , turns: times
    , hole: {
      x: hole.x / size.width, y: hole.y / size.height
      , width: hole.width / size.width, height: hole.height / size.height
    }
    , screen: {x: (1 - width) / 2, y: (1 - height) / 2, width, height}
  }
}

export interface ButtonArea {
  kind: ButtonKind

  /** The edge that it is on now */
  side: ButtonSide

  /** In parts of 1 of the body */
  box: Rect
}

const turnedSides: Record<ButtonSide, ButtonSide> = {
  right: 'top', top: 'left', left: 'bottom', bottom: 'right', front: 'front'
}

/** Where the buttons of a body are, for the way that it is turned. */
export function buttonAreas(body: LibraryBody, {turns: times}: BodyLayout): ButtonArea[] {
  return (body.buttons ?? []).map(({kind, side, ...rect}: BodyButton) => {
    let size: Size = {width: body.width, height: body.height}
    let box: Rect = rect
    let edge = side
    for (let turn = 0; turn < times; ++turn) {
      box = turnRect(box, size)
      size = turned(size)
      edge = turnedSides[edge]
    }
    return {
      kind
      , side: edge
      , box: {
        x: box.x / size.width, y: box.y / size.height
        , width: box.width / size.width, height: box.height / size.height
      }
    }
  })
}
