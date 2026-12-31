import {useMemo, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode} from 'react'
import '@/components/ui/tokens.css'
import {resizeBox, type FrameBox} from './frame-box'
import {FrameContext} from './frame-context'
import {ResizeHandles} from './resize-handles'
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

  /** Highlights it in gray, while the pointer is on something else that stands for it. */
  highlighted?: boolean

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

/** A titled piece of the canvas that is selected, moved and resized the way Figma does it. See WorkspaceCanvas. */
export function Frame({label, box, onResize, selected = false, resizable = selected, onPress, highlighted = false,
  entered = false, onEnteredChange, minWidth = 80, maxWidth = 4000, zIndex = 0, children}: FrameProps) {
  const [overlay, setOverlay] = useState<HTMLElement | null>(null)
  const context = useMemo(() => ({entered, overlay}), [entered, overlay])

  function onKeyDownCapture(event: KeyboardEvent<HTMLElement>) {
    // A menu of the frame closes by itself
    if (entered && event.currentTarget.contains(event.target as Node) && event.key === 'Escape') {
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
      data-highlighted={highlighted || undefined}
      data-entered={entered || undefined}
      onPointerDown={onPress}
      onKeyDownCapture={onKeyDownCapture}
    >
      <button type='button' className={classes.label} aria-pressed={selected}>{label}</button>
      <div className={entered ? `${classes.content} nodrag nopan nowheel` : classes.content} inert={!entered}>
        <FrameContext value={context}>{children}</FrameContext>
      </div>
      {!entered && (
        <div className={classes.cover} data-frame-cover onDoubleClick={() => onEnteredChange?.(true)} />
      )}
      {resizable && (
        <ResizeHandles box={box} badge={!entered} onResize={onResize} resize={(start, edge, dx, dy, {altKey}) => (
          resizeBox(start, edge, dx, dy, {minWidth, maxWidth, fromCenter: altKey}))} />
      )}
      <div ref={setOverlay} className='nodrag nopan nowheel' />
    </div>
  )
}
