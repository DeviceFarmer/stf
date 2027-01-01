import pick from 'lodash/pick'
import {boundsOf, type FrameBox, type FrameBoxes} from './frame-box'

export interface Point {
  x: number
  y: number
}

// Between a section and what it is made around. A title above a frame needs the extra room.
const padding = 40
const titleRoom = 24

export const minSectionSize = 40

export function centerOf({x, y, width, height}: FrameBox): Point {
  return {x: x + width / 2, y: y + height / 2}
}

export function holds(box: FrameBox, {x, y}: Point): boolean {
  return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height
}

const areaOf = ({width, height}: FrameBox) => width * height

/** The innermost section at a point. */
export function sectionAt(point: Point, sections: FrameBoxes): string | undefined {
  const held = Object.entries(sections).filter(([, box]) => holds(box, point))
  return held.reduce<[string, FrameBox] | undefined>((inner, entry) => (
    inner && areaOf(inner[1]) <= areaOf(entry[1]) ? inner : entry), undefined)?.[0]
}

/** The section that something is in: the innermost one with its middle, and larger than itself if it is a section. */
export function parentOf(id: string, sections: FrameBoxes, frames: FrameBoxes): string | undefined {
  const box = (sections[id] ?? frames[id])!
  const larger = Object.keys(sections).filter((other) => (
    other !== id && (!sections[id] || areaOf(sections[other]!) > areaOf(box))))
  return sectionAt(centerOf(box), pick(sections, larger))
}

/** What is right in a section, without the contents of the sections in it. */
export function childrenOf(id: string, sections: FrameBoxes, frames: FrameBoxes): string[] {
  return [...Object.keys(sections), ...Object.keys(frames)].filter((other) => parentOf(other, sections, frames) === id)
}

/** Everything in a section, at any depth. */
export function contentsOf(id: string, sections: FrameBoxes, frames: FrameBoxes): string[] {
  return childrenOf(id, sections, frames).flatMap((child) => (
    sections[child] ? [child, ...contentsOf(child, sections, frames)] : [child]))
}

/** Adds the contents of moved sections to a change, unless the change already has a place for them. */
export function withContents(changed: FrameBoxes, sections: FrameBoxes, frames: FrameBoxes): FrameBoxes {
  const carried: FrameBoxes = {}

  // An inner section comes first, so that its own move decides
  const moved = Object.keys(changed).filter((id) => sections[id])
    .sort((a, b) => areaOf(sections[a]!) - areaOf(sections[b]!))
  for (const id of moved) {
    const dx = changed[id]!.x - sections[id]!.x
    const dy = changed[id]!.y - sections[id]!.y
    for (const child of contentsOf(id, sections, frames)) {
      const box = (sections[child] ?? frames[child])!
      carried[child] ??= {...box, x: box.x + dx, y: box.y + dy}
    }
  }
  return {...carried, ...changed}
}

/** The box of a section around some frames. */
export function wrapBox(boxes: FrameBox[]): FrameBox {
  const {x, y, width, height} = boundsOf(boxes)
  return {
    x: Math.round(x - padding)
    , y: Math.round(y - padding - titleRoom)
    , width: Math.round(width + 2 * padding)
    , height: Math.round(height + 2 * padding + titleRoom)
  }
}

/** The box between two corners. */
export function boxBetween(from: Point, to: Point): FrameBox {
  return {
    x: Math.round(Math.min(from.x, to.x))
    , y: Math.round(Math.min(from.y, to.y))
    , width: Math.round(Math.abs(to.x - from.x))
    , height: Math.round(Math.abs(to.y - from.y))
  }
}
