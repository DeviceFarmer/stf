import {useEffect, useEffectEvent, type RefObject} from 'react'
import {useReactFlow} from '@xyflow/react'
import type {Point} from './section-box'

// How close to the edge of the canvas a drag scrolls it, and how fast at most, in pixels
const edgeSize = 40
const edgeSpeed = 15

/** How far to scroll for a pointer near the start or the end, as React Flow does while it moves a frame. */
function edgeScroll(at: number, start: number, end: number): number {
  const before = Math.min(edgeSize, Math.max(0, start + edgeSize - at))
  const after = Math.min(edgeSize, Math.max(0, at - end + edgeSize))
  return (before - after) / edgeSize * edgeSpeed
}

/** Scrolls the canvas while a drag of our own is near its edge. */
export function useEdgeScroll(active: boolean, pointer: RefObject<Point>, onScroll: () => void) {
  const flow = useReactFlow()
  const scroll = useEffectEvent((canvas: DOMRect) => {
    const x = edgeScroll(pointer.current.x, canvas.left, canvas.right)
    const y = edgeScroll(pointer.current.y, canvas.top, canvas.bottom)
    if (x || y) {
      const viewport = flow.getViewport()
      flow.setViewport({...viewport, x: viewport.x + x, y: viewport.y + y})
      onScroll()
    }
  })

  useEffect(() => {
    const canvas = document.querySelector('[data-canvas]')
    if (!active || !canvas) {
      return undefined
    }
    let frame = requestAnimationFrame(function next() {
      scroll(canvas.getBoundingClientRect())
      frame = requestAnimationFrame(next)
    })
    return () => cancelAnimationFrame(frame)
  }, [active])
}
