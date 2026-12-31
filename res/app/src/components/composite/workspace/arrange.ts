import sortBy from 'lodash/sortBy'
import {boundsOf, type FrameBox, type FrameBoxes} from './frame-box'

export type Edge = 'start' | 'center' | 'end'
export type Axis = 'x' | 'y'
export type LayoutMode = 'row' | 'column' | 'grid'

export interface LayoutOptions {
  mode: LayoutMode
  gap: number

  /** Across the direction of the layout, or down in a cell of the grid. */
  align: Edge

  /** Along the direction of the layout, or across in a cell of the grid. */
  justify: Edge | 'between'

  /** How many columns a grid has. */
  columns: number

  /** Where the layout starts, and how long a row or a column is at least. */
  origin: {x: number, y: number}
  length: number
}

const sides = {x: 'width', y: 'height'} as const
const parts: Record<Edge, number> = {start: 0, center: 0.5, end: 1}

/** Lines up one edge, or the middle, of every box with the box around all of them. */
export function alignBoxes(boxes: FrameBoxes, axis: Axis, edge: Edge): FrameBoxes {
  const bounds = boundsOf(Object.values(boxes))
  const side = sides[axis]
  return Object.fromEntries(Object.entries(boxes).map(([id, box]) => (
    [id, {...box, [axis]: bounds[axis] + (bounds[side] - box[side]) * parts[edge]}])))
}

/** Makes the space between the boxes even. The outer ones stay where they are. */
export function distributeBoxes(boxes: FrameBoxes, axis: Axis): FrameBoxes {
  const side = sides[axis]
  const sorted = sortBy(Object.entries(boxes), ([, box]) => box[axis] + box[side] / 2)
  const bounds = boundsOf(Object.values(boxes))
  const space = (bounds[side] - sorted.reduce((sum, [, box]) => sum + box[side], 0)) / (sorted.length - 1)
  let at = bounds[axis]
  return Object.fromEntries(sorted.map(([id, box]) => {
    const placed = {...box, [axis]: at}
    at += box[side] + space
    return [id, placed]
  }))
}

/** The ids in the order in which one reads them: row by row, and each row from the left. */
export function readingOrder(boxes: FrameBoxes): string[] {
  const rows: {bottom: number, ids: string[]}[] = []
  for (const [id, box] of sortBy(Object.entries(boxes), ([, {y}]) => y)) {
    const row = rows.at(-1)
    if (row && box.y + box.height / 2 < row.bottom) {
      row.ids.push(id)
    }
    else {
      rows.push({bottom: box.y + box.height, ids: [id]})
    }
  }
  return rows.flatMap(({ids}) => sortBy(ids, (id) => boxes[id]!.x))
}

/** How long a row or a column is when nothing is left over. */
export function packedLength(boxes: FrameBoxes, axis: Axis, gap: number): number {
  const all = Object.values(boxes)
  return all.reduce((sum, box) => sum + box[sides[axis]], 0) + gap * (all.length - 1)
}

function layOutLine(entries: [string, FrameBox][], along: Axis, options: LayoutOptions): FrameBoxes {
  const {gap, align, justify, origin, length} = options
  const across = along === 'x' ? 'y' : 'x'
  const thickness = Math.max(...entries.map(([, box]) => box[sides[across]]))
  const free = Math.max(0, length - packedLength(Object.fromEntries(entries), along, gap))
  const extra = justify === 'between' && entries.length > 1 ? free / (entries.length - 1) : 0
  let at = origin[along] + (justify === 'between' ? 0 : free * parts[justify])
  return Object.fromEntries(entries.map(([id, box]) => {
    const placed = {
      ...box
      , [along]: at
      , [across]: origin[across] + (thickness - box[sides[across]]) * parts[align]
    }
    at += box[sides[along]] + gap + extra
    return [id, placed]
  }))
}

function layOutGrid(entries: [string, FrameBox][], {gap, align, justify, origin, columns}: LayoutOptions): FrameBoxes {
  const widths: number[] = []
  const heights: number[] = []
  entries.forEach(([, box], index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    widths[column] = Math.max(widths[column] ?? 0, box.width)
    heights[row] = Math.max(heights[row] ?? 0, box.height)
  })
  const before = (sizes: number[], count: number) => sizes.slice(0, count).reduce((sum, size) => sum + size + gap, 0)
  const across = justify === 'between' ? 0 : parts[justify]
  return Object.fromEntries(entries.map(([id, box], index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    return [id, {
      ...box
      , x: origin.x + before(widths, column) + (widths[column]! - box.width) * across
      , y: origin.y + before(heights, row) + (heights[row]! - box.height) * parts[align]
    }]
  }))
}

/** Places the boxes as CSS would in a flex or grid container, in the order in which one reads them now. */
export function layOutBoxes(boxes: FrameBoxes, options: LayoutOptions): FrameBoxes {
  const entries = readingOrder(boxes).map((id): [string, FrameBox] => [id, boxes[id]!])
  if (options.mode === 'grid') {
    return layOutGrid(entries, options)
  }
  return layOutLine(entries, options.mode === 'row' ? 'x' : 'y', options)
}
