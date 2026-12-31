/*
 * After snap.ts of gpucanvas (github.com/berkantay/gpucanvas).
 *
 * MIT License, Copyright (c) 2026 Berkant Ay
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation
 * the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
 * to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of
 * the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
 * THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
 * CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
 * IN THE SOFTWARE.
 */
import type {FrameBox} from './frame-box'
import {spacingGuides, spacingShifts, type SpacingGuide} from './spacing'

/** A line that shows what a moved box lines up with. */
export interface Guide {
  x1: number
  y1: number
  x2: number
  y2: number
}

// The start, the middle and the end of a side line up
const anchors = [0, 0.5, 1]

const columnsOf = (box: FrameBox) => anchors.map((part) => box.x + box.width * part)
const rowsOf = (box: FrameBox) => anchors.map((part) => box.y + box.height * part)
const close = (a: number, b: number) => Math.abs(a - b) < 0.01

/** The shifts that put one of `moving` on one of `lines`. */
function shiftsOnto(moving: number[], lines: number[]): number[] {
  return moving.flatMap((from) => lines.map((to) => to - from))
}

/** The smallest shift within the threshold. */
function nearest(all: number[], threshold: number): number {
  const shifts = all.filter((shift) => Math.abs(shift) <= threshold)
  return shifts.reduce((best, shift) => (Math.abs(shift) < Math.abs(best) ? shift : best), shifts[0] ?? 0)
}

function guidesOf(box: FrameBox, others: FrameBox[]): Guide[] {
  const guides: Guide[] = []
  for (const x of columnsOf(box)) {
    const hits = others.filter((other) => columnsOf(other).some((column) => close(column, x)))
    if (hits.length) {
      const all = [box, ...hits]
      guides.push({
        x1: x
        , y1: Math.min(...all.map(({y}) => y))
        , x2: x
        , y2: Math.max(...all.map(({y, height}) => y + height))
      })
    }
  }
  for (const y of rowsOf(box)) {
    const hits = others.filter((other) => rowsOf(other).some((row) => close(row, y)))
    if (hits.length) {
      const all = [box, ...hits]
      guides.push({
        x1: Math.min(...all.map(({x}) => x))
        , y1: y
        , x2: Math.max(...all.map(({x, width}) => x + width))
        , y2: y
      })
    }
  }
  return guides
}

/**
 * How far to shift a moved box so that it lines up with one of the others, or is as far from them as they are from
 * each other, and what shows it.
 */
export function snapBox(box: FrameBox, others: FrameBox[], threshold: number): {
  dx: number
  dy: number
  guides: Guide[]
  spacing: SpacingGuide[]
} {
  const dx = nearest([
    ...shiftsOnto(columnsOf(box), others.flatMap(columnsOf)), ...spacingShifts(box, others, 'x', threshold)
  ], threshold)
  const dy = nearest([
    ...shiftsOnto(rowsOf(box), others.flatMap(rowsOf)), ...spacingShifts(box, others, 'y', threshold)
  ], threshold)
  const snapped = {...box, x: box.x + dx, y: box.y + dy}
  return {
    dx, dy
    , guides: guidesOf(snapped, others)
    , spacing: [...spacingGuides(snapped, others, 'x'), ...spacingGuides(snapped, others, 'y')]
  }
}
