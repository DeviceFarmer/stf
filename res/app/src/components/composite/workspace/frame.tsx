import {
  useEffect
  , useMemo
  , useRef
  , useState
  , type CSSProperties
  , type KeyboardEvent
  , type PointerEvent
  , type ReactNode
} from 'react'
import '@/components/ui/tokens.css'
import {resizeBox, type FrameBox} from './frame-box'
import {FrameContext} from './frame-context'
import {ResizeHandles} from './resize-handles'
import classes from './frame.module.css'

export type {FrameBox} from './frame-box'

// A pointer that only passes by doesn't ask to enter
const dwellTime = 500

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

  /**
   * The pointer uses the content of any frame, entered or not. A press asks to enter the frame, and so does resting on
   * one that isn't usable yet.
   */
  touching?: boolean

  /** Whether the content can be touched right away. */
  usable?: boolean
  minWidth?: number
  maxWidth?: number

  /** Orders the contents of frames. The titles and the selection are above all of them. */
  zIndex?: number
  children?: ReactNode
}

/**
 * Over what can't be touched yet. A frame that the pointer doesn't move on, or that it drags something over, is not
 * meant.
 */
function TouchCover({onEnter}: {onEnter: () => void}) {
  const [over, setOver] = useState(false)
  const enter = useRef(onEnter)
  useEffect(() => {
    enter.current = onEnter
  })
  useEffect(() => {
    if (!over) {
      return undefined
    }
    const timer = setTimeout(() => enter.current(), dwellTime)
    return () => clearTimeout(timer)
  }, [over])
  return (
    <div className={`${classes.cover} nodrag`} data-frame-cover
      onPointerMove={({buttons, pointerType}) => setOver(!buttons && pointerType !== 'touch')}
      onPointerDown={() => setOver(false)}
      onPointerLeave={() => setOver(false)} />
  )
}

/** A titled piece of the canvas that is selected, moved and resized the way Figma does it. See WorkspaceCanvas. */
export function Frame({label, box, onResize, selected = false, resizable = selected, onPress, highlighted = false,
  entered = false, onEnteredChange, touching = false, usable = true, minWidth = 80, maxWidth = 4000, zIndex = 0,
  children}: FrameProps) {
  const [overlay, setOverlay] = useState<HTMLElement | null>(null)
  const content = useRef<HTMLDivElement>(null)
  const open = entered || (touching && usable)
  const context = useMemo(() => ({entered, open, overlay}), [entered, open, overlay])

  // The wheel is for the content, but with Ctrl, as in a pinch, for the canvas
  useEffect(() => {
    const element = content.current!
    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey) {
        event.stopPropagation()
      }
    }
    if (open) {
      element.addEventListener('wheel', onWheel)
    }
    return () => element.removeEventListener('wheel', onWheel)
  }, [open])

  function onPointerDown(event: PointerEvent) {
    const target = event.target as Element
    if (!touching || !target.closest('[data-frame-content], [data-frame-cover], [data-frame-overlay]')) {
      onPress?.(event)
    }
    else if (event.button === 0 && content.current!.parentElement!.contains(target)) {
      // A drag that leaves the frame goes on in it
      if (open && content.current!.contains(target)) {
        target.setPointerCapture?.(event.pointerId)
      }
      onEnteredChange?.(true)
    }
  }

  function onKeyDownCapture(event: KeyboardEvent<HTMLElement>) {
    // A menu of the frame closes by itself
    if (open && event.currentTarget.contains(event.target as Node) && event.key === 'Escape') {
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
      data-entered={open || undefined}
      onPointerDown={onPointerDown}
      onKeyDownCapture={onKeyDownCapture}
    >
      <button type='button' className={classes.label} aria-pressed={selected}>{label}</button>
      <div ref={content} className={open ? `${classes.content} nodrag nopan` : classes.content} inert={!open} data-frame-content>
        <FrameContext value={context}>{children}</FrameContext>
      </div>
      {!open && (touching ? <TouchCover onEnter={() => onEnteredChange?.(true)} /> : (
        <div className={classes.cover} data-frame-cover onDoubleClick={() => onEnteredChange?.(true)} />
      ))}
      {resizable && (
        <ResizeHandles box={box} badge={!entered} onResize={onResize} resize={(start, edge, dx, dy, {altKey}) => (
          resizeBox(start, edge, dx, dy, {minWidth, maxWidth, fromCenter: altKey}))} />
      )}
      <div ref={setOverlay} className='nodrag nopan nowheel' data-frame-overlay />
    </div>
  )
}
