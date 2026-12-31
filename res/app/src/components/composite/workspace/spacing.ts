import type {FrameBox} from './frame-box'

export type Axis = 'x' | 'y'

/** A space between two boxes that is as wide as another one. */
export interface SpacingGuide {
  axis: Axis
  start: number
  end: number

  /** Where it lies on the other axis. */
  at: number
}

/** A box along one axis, and how far it reaches on the other. */
interface Span {
  start: number
  end: number
  from: number
  to: number
}

// Frames have whole pixels, but not at every scale
const tolerance = 0.6

// Spaces that were meant to be the same can still differ by this much
const sameShift = 2

function spanOf({x, y, width, height}: FrameBox, axis: Axis): Span {
  return axis === 'x' ?
    {start: x, end: x + width, from: y, to: y + height} :
    {start: y, end: y + height, from: x, to: x + width}
}

const lengthOf = ({start, end}: {start: number, end: number}) => end - start
const equal = (a: number, b: number) => Math.abs(a - b) <= tolerance

/** The boxes before and after the moved one, in the same row or column. One that it is on or in doesn't count. */
function neighborsOf(moved: Span, others: Span[], overlap: number): {before: Span[], after: Span[]} {
  const row = others.filter(({from, to}) => from < moved.to && to > moved.from)
  return {
    before: row.filter(({end}) => end <= moved.start + overlap)
    , after: row.filter(({start}) => start >= moved.end - overlap)
  }
}

function gapsOf(spans: Span[], axis: Axis): SpacingGuide[] {
  const gaps: SpacingGuide[] = []
  let last: Span | undefined
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (last && span.start - last.end > tolerance) {
      const at = (Math.max(last.from, span.from) + Math.min(last.to, span.to)) / 2
      gaps.push({axis, start: last.end, end: span.start, at})
    }

    // A section reaches further than what is in it
    last = last && last.end > span.end ? last : span
  }
  return gaps
}

/** How far to shift a moved box so that the space next to it is as wide as another one in its row or column. */
export function spacingShifts(box: FrameBox, others: FrameBox[], axis: Axis, threshold: number): number[] {
  const moved = spanOf(box, axis)
  const {before, after} = neighborsOf(moved, others.map((other) => spanOf(other, axis)), threshold)
  const previous = before.length ? Math.max(...before.map(({end}) => end)) : null
  const next = after.length ? Math.min(...after.map(({start}) => start)) : null
  const middle = previous !== null && next !== null ? (previous + next - lengthOf(moved)) / 2 - moved.start : null
  const shifts: number[] = []
  for (const gap of [...gapsOf(before, axis), ...gapsOf(after, axis)].map(lengthOf)) {
    if (previous !== null) {
      shifts.push(previous + gap - moved.start)
    }
    if (next !== null) {
      shifts.push(next - gap - moved.end)
    }
  }
  // The middle is better than another space that is nearly there
  return middle === null ? shifts : [middle, ...shifts.filter((shift) => Math.abs(shift - middle) > sameShift)]
}

/** The spaces in the row or column of a box that are as wide as one next to it. */
export function spacingGuides(box: FrameBox, others: FrameBox[], axis: Axis): SpacingGuide[] {
  const moved = spanOf(box, axis)
  const {before, after} = neighborsOf(moved, others.map((other) => spanOf(other, axis)), tolerance)
  const gaps = gapsOf([...before, moved, ...after], axis)
  const own = gaps.filter(({start, end}) => start === moved.end || end === moved.start)
  return gaps.filter((gap) => {
    const same = gaps.filter((other) => equal(lengthOf(other), lengthOf(gap)))
    return same.length > 1 && own.some((other) => equal(lengthOf(other), lengthOf(gap)))
  })
}
