import {useRef, useState, type ComponentProps, type CSSProperties, type PointerEvent} from 'react'
import '@/components/ui/tokens.css'
import classes from './workspace.module.css'

function join(own: string | undefined, className: string | undefined): string {
  return className ? `${own} ${className}` : own!
}

/** The whole area. Its canvas fills it, and the panels and toolbars lie on top. */
export function Workspace({className, ...props}: ComponentProps<'div'>) {
  return <div {...props} className={join(classes.root, className)} />
}

/** How far the content of the canvas has moved, in pixels. */
export interface CanvasPan {
  x: number
  y: number
}

export interface WorkspaceCanvasProps extends ComponentProps<'div'> {
  pan?: CanvasPan

  /** Without it, the canvas stays where it is. */
  onPanChange?: (pan: CanvasPan) => void
  dotGrid?: boolean
}

const middleButton = 1
const origin = {x: 0, y: 0}

/**
 * A surface, dotted by default, that moves with its content while the middle button is held. It stays the same
 * size when a panel opens, so what is on it doesn't move.
 */
export function WorkspaceCanvas({pan = origin, onPanChange, dotGrid = true, className, style, children,
  onPointerDown, onPointerMove, onMouseDown, onLostPointerCapture, ...props}: WorkspaceCanvasProps) {
  // What to add to the pointer's position to get the pan. Mantine's use-drag knows the left button only.
  const grab = useRef<CanvasPan | null>(null)
  const [panning, setPanning] = useState(false)

  function press(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.focus({preventScroll: true})
    if (onPanChange && event.button === middleButton) {
      event.currentTarget.setPointerCapture(event.pointerId)
      grab.current = {x: pan.x - event.clientX, y: pan.y - event.clientY}
      setPanning(true)
    }
    onPointerDown?.(event)
  }

  return (
    <div
      tabIndex={-1}
      data-canvas
      {...props}
      className={join(classes.canvas, className)}
      style={{...style, '--pan-x': `${pan.x}px`, '--pan-y': `${pan.y}px`} as CSSProperties}
      data-dot-grid={dotGrid || undefined}
      data-panning={panning || undefined}
      onPointerDown={press}
      onPointerMove={(event) => {
        if (grab.current) {
          onPanChange?.({x: grab.current.x + event.clientX, y: grab.current.y + event.clientY})
        }
        onPointerMove?.(event)
      }}
      onLostPointerCapture={(event) => {
        grab.current = null
        setPanning(false)
        onLostPointerCapture?.(event)
      }}
      onMouseDown={(event) => {
        // The browser would start to scroll by itself on Windows
        if (event.button === middleButton) {
          event.preventDefault()
        }
        onMouseDown?.(event)
      }}
    >
      <div className={classes.content}>{children}</div>
    </div>
  )
}
