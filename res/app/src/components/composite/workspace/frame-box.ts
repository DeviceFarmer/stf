/** Where a frame lies on the canvas, and how large it is, in pixels. */
export interface FrameBox {
  x: number
  y: number
  width: number
  height: number
}

/** The side or corner that is dragged: -1 is left or top, 1 is right or bottom. */
export interface FrameEdge {
  x: -1 | 0 | 1
  y: -1 | 0 | 1
}

export interface ResizeOptions {
  minWidth: number
  maxWidth: number

  /** Both sides move, as with Alt held in Figma. */
  fromCenter?: boolean
}

function originOf(start: number, change: number, edge: number, fromCenter: boolean): number {
  if (fromCenter || edge === 0) {
    return start - change / 2
  }
  return edge < 0 ? start - change : start
}

export function moveBox(box: FrameBox, dx: number, dy: number): FrameBox {
  return {...box, x: Math.round(box.x + dx), y: Math.round(box.y + dy)}
}

/** The box with another width, and the height that keeps its proportions. */
export function widthBox(box: FrameBox, width: number): FrameBox {
  return {...box, width, height: box.height * width / box.width}
}

/** Resizes like Figma's scale tool: the proportions stay, and so does the side opposite to the dragged one. */
export function resizeBox(box: FrameBox, edge: FrameEdge, dx: number, dy: number,
  {minWidth, maxWidth, fromCenter = false}: ResizeOptions): FrameBox {
  const reach = fromCenter ? 2 : 1

  // How far the pointer went along the line from the fixed side to the dragged one
  const sideX = edge.x * box.width
  const sideY = edge.y * box.height
  const grown = reach * (dx * sideX + dy * sideY) / (sideX ** 2 + sideY ** 2)
  const width = Math.min(maxWidth, Math.max(minWidth, Math.round(box.width * (1 + grown))))
  const next = widthBox(box, width)
  return {
    ...next
    , x: originOf(box.x, next.width - box.width, edge.x, fromCenter)
    , y: originOf(box.y, next.height - box.height, edge.y, fromCenter)
  }
}

/** Resizes each side on its own. The one opposite to the dragged side stays. */
export function stretchBox(box: FrameBox, edge: FrameEdge, dx: number, dy: number,
  {minSize, fromCenter = false}: {minSize: number, fromCenter?: boolean}): FrameBox {
  const reach = fromCenter ? 2 : 1
  const width = edge.x ? Math.max(minSize, Math.round(box.width + reach * dx * edge.x)) : box.width
  const height = edge.y ? Math.max(minSize, Math.round(box.height + reach * dy * edge.y)) : box.height
  return {
    x: originOf(box.x, width - box.width, edge.x, fromCenter)
    , y: originOf(box.y, height - box.height, edge.y, fromCenter)
    , width
    , height
  }
}

/** The boxes of several frames, by their ids. */
export type FrameBoxes = Record<string, FrameBox>

/** The smallest box around all of them. */
export function boundsOf(boxes: FrameBox[]): FrameBox {
  const x = Math.min(...boxes.map((box) => box.x))
  const y = Math.min(...boxes.map((box) => box.y))
  return {
    x
    , y
    , width: Math.max(...boxes.map((box) => box.x + box.width)) - x
    , height: Math.max(...boxes.map((box) => box.y + box.height)) - y
  }
}
