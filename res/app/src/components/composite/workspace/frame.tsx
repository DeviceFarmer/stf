import {
  useEffect
  , useEffectEvent
  , useRef
  , type CSSProperties
  , type KeyboardEvent
  , type PointerEvent
  , type ReactNode
} from 'react'
import {useDrag} from '@mantine/hooks'
import {useReactFlow} from '@xyflow/react'
import '@/components/ui/tokens.css'
import {resizeBox, type FrameBox, type FrameEdge} from './frame-box'
import classes from './frame.module.css'

export type {FrameBox} from './frame-box'

export interface FrameProps {

  /** The title above the frame. It is also what the keyboard focuses. */
  label: string
  box: FrameBox

  /** Called while the frame is resized. It always keeps its proportions. */
  onResize: (box: FrameBox) => void
  selected?: boolean

  /** Whether the handles and the size show, which they do for a frame that is selected alone. */
  resizable?: boolean
  onPress?: (event: PointerEvent) => void

  /** Whether the pointer and the keyboard reach the content. Otherwise a drag moves the frame. */
  entered?: boolean

  /** A double click asks to enter the frame, Escape to leave it. */
  onEnteredChange?: (entered: boolean) => void
  minWidth?: number
  maxWidth?: number

  /** Orders the contents of frames. The titles and the selection are above all of them. */
  zIndex?: number
  children?: ReactNode
}

const threshold = 3

// How close to the edge of the canvas a drag scrolls it, and how fast at most, in pixels
const edgeSize = 40
const edgeSpeed = 15

const edges: FrameEdge[] = [
  {x: 0, y: -1}, {x: 1, y: 0}, {x: 0, y: 1}, {x: -1, y: 0}
  , {x: -1, y: -1}, {x: 1, y: -1}, {x: 1, y: 1}, {x: -1, y: 1}
]

/** How far to scroll for a pointer near the start or the end, as React Flow does while it moves a frame. */
function edgeScroll(at: number, start: number, end: number): number {
  const before = Math.min(edgeSize, Math.max(0, start + edgeSize - at))
  const after = Math.min(edgeSize, Math.max(0, at - end + edgeSize))
  return (before - after) / edgeSize * edgeSpeed
}

function Handle({edge, box, onResize, minWidth, maxWidth}: {
  edge: FrameEdge
  box: FrameBox
  onResize: (box: FrameBox) => void
  minWidth: number
  maxWidth: number
}) {
  const flow = useReactFlow()
  const start = useRef({box, x: 0, y: 0})
  const pointer = useRef({x: 0, y: 0, fromCenter: false})

  function resize() {
    const {x, y, fromCenter} = pointer.current
    const at = flow.screenToFlowPosition({x, y})
    onResize(resizeBox(start.current.box, edge, at.x - start.current.x, at.y - start.current.y
      , {minWidth, maxWidth, fromCenter}))
  }

  const {ref, active} = useDrag<HTMLDivElement>(({first, initial, xy, event}) => {
    if (first) {
      start.current = {box, ...flow.screenToFlowPosition({x: initial[0], y: initial[1]})}
    }
    pointer.current = {x: xy[0], y: xy[1], fromCenter: event.altKey}
    resize()
  }, {threshold})

  const scroll = useEffectEvent((canvas: DOMRect) => {
    const x = edgeScroll(pointer.current.x, canvas.left, canvas.right)
    const y = edgeScroll(pointer.current.y, canvas.top, canvas.bottom)
    if (x || y) {
      const viewport = flow.getViewport()
      flow.setViewport({...viewport, x: viewport.x + x, y: viewport.y + y})
      resize()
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

  return (
    <div ref={ref} className={`${classes.handle} nodrag nopan`} data-x={edge.x} data-y={edge.y} data-frame-handle />
  )
}

/** A titled piece of the canvas that is selected, moved and resized the way Figma does it. See WorkspaceCanvas. */
export function Frame({label, box, onResize, selected = false, resizable = selected, onPress, entered = false,
  onEnteredChange, minWidth = 80, maxWidth = 4000, zIndex = 0, children}: FrameProps) {
  function onKeyDownCapture(event: KeyboardEvent<HTMLElement>) {
    if (entered && event.key === 'Escape') {
      event.stopPropagation()
      event.currentTarget.focus({preventScroll: true})
      onEnteredChange?.(false)
    }
  }

  return (
    <div
      role='group'
      aria-label={label}
      tabIndex={-1}
      className={classes.root}
      style={{'--frame-z': zIndex} as CSSProperties}
      data-frame
      data-selected={selected || undefined}
      data-entered={entered || undefined}
      onPointerDown={onPress}
      onKeyDownCapture={onKeyDownCapture}
    >
      <button type='button' className={classes.label} aria-pressed={selected}>{label}</button>
      <div className={entered ? `${classes.content} nodrag nopan nowheel` : classes.content} inert={!entered}>
        {children}
      </div>
      {!entered && (
        <div className={classes.cover} data-frame-cover onDoubleClick={() => onEnteredChange?.(true)} />
      )}
      {resizable && (
        <>
          {edges.map((edge) => (
            <Handle key={`${edge.x},${edge.y}`} edge={edge} box={box} onResize={onResize}
              minWidth={minWidth} maxWidth={maxWidth} />
          ))}
          <SizeBadge box={box} />
        </>
      )}
    </div>
  )
}

export function SizeBadge({box}: {box: FrameBox}) {
  return <span className={classes.size}>{`${Math.round(box.width)} × ${Math.round(box.height)}`}</span>
}
