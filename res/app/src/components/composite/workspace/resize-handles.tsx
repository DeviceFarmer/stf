import {useRef} from 'react'
import {useDrag} from '@mantine/hooks'
import {useReactFlow} from '@xyflow/react'
import '@/components/ui/tokens.css'
import type {FrameBox, FrameEdge} from './frame-box'
import {useEdgeScroll} from './use-edge-scroll'
import classes from './resize-handles.module.css'

/** Gives the new box from the one at the start of the drag, and how far the pointer went. */
export type Resize = (start: FrameBox, edge: FrameEdge, dx: number, dy: number,
  keys: {altKey: boolean, shiftKey: boolean}) => FrameBox

const threshold = 3

const edges: FrameEdge[] = [
  {x: 0, y: -1}, {x: 1, y: 0}, {x: 0, y: 1}, {x: -1, y: 0}
  , {x: -1, y: -1}, {x: 1, y: -1}, {x: 1, y: 1}, {x: -1, y: 1}
]

export interface ResizeHandlesProps {
  box: FrameBox
  resize: Resize
  onResize: (box: FrameBox) => void

  /** Whether the size shows below. */
  badge?: boolean
}

function Handle({edge, box, resize, onResize}: ResizeHandlesProps & {edge: FrameEdge}) {
  const flow = useReactFlow()
  const start = useRef({box, x: 0, y: 0})
  const pointer = useRef({x: 0, y: 0, altKey: false, shiftKey: false})

  function update() {
    const at = flow.screenToFlowPosition(pointer.current)
    onResize(resize(start.current.box, edge, at.x - start.current.x, at.y - start.current.y, pointer.current))
  }

  const {ref, active} = useDrag<HTMLDivElement>(({first, initial, xy, event}) => {
    if (first) {
      start.current = {box, ...flow.screenToFlowPosition({x: initial[0], y: initial[1]})}
    }
    pointer.current = {x: xy[0], y: xy[1], altKey: event.altKey, shiftKey: event.shiftKey}
    update()
  }, {threshold})
  useEdgeScroll(active, pointer, update)

  return (
    <div ref={ref} className={`${classes.handle} nodrag nopan`} data-x={edge.x} data-y={edge.y} data-frame-handle />
  )
}

/** Handles on every side and corner, and the size below. */
export function ResizeHandles({badge = true, ...props}: ResizeHandlesProps) {
  return (
    <>
      {edges.map((edge) => <Handle key={`${edge.x},${edge.y}`} {...props} edge={edge} />)}
      {badge && <SizeBadge box={props.box} />}
    </>
  )
}

export function SizeBadge({box}: {box: FrameBox}) {
  return <span className={classes.size}>{`${Math.round(box.width)} × ${Math.round(box.height)}`}</span>
}
