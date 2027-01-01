import {useState, type CSSProperties, type KeyboardEvent, type PointerEvent} from 'react'
import '@/components/ui/tokens.css'
import {resizeBox, stretchBox, type FrameBox, type FrameEdge} from './frame-box'
import {ResizeHandles} from './resize-handles'
import {minSectionSize} from './section-box'
import classes from './section.module.css'

export interface SectionProps {

  /** The title above the section. A double click on it renames the section. */
  label: string
  onLabelChange?: (label: string) => void
  box: FrameBox

  /** Called while the section is resized. Its contents stay where they are. */
  onResize: (box: FrameBox) => void
  selected?: boolean

  /** Whether the handles and the size show, which they do for a section that is selected alone. */
  resizable?: boolean
  onPress?: (event: PointerEvent) => void

  /** Highlights it in gray, while the pointer is on something else that stands for it. */
  highlighted?: boolean

  /** Whether the pointer works on what is in the section, after a double click on it. */
  open?: boolean

  /** Whether something is about to be dropped in the section. */
  target?: boolean

  /** Orders the backgrounds of sections. They have to be below the contents of all frames. */
  zIndex?: number
}

function resize(start: FrameBox, edge: FrameEdge, dx: number, dy: number,
  {altKey, shiftKey}: {altKey: boolean, shiftKey: boolean}): FrameBox {
  if (shiftKey) {
    const minWidth = minSectionSize * Math.max(1, start.width / start.height)
    return resizeBox(start, edge, dx, dy, {minWidth, maxWidth: Infinity, fromCenter: altKey})
  }
  return stretchBox(start, edge, dx, dy, {minSize: minSectionSize, fromCenter: altKey})
}

function TitleInput({label, onDone}: {label: string, onDone: (label: string) => void}) {
  const [value, setValue] = useState(label)
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    event.stopPropagation()
    if (event.key === 'Enter') {
      onDone(value.trim() || label)
    }
    else if (event.key === 'Escape') {
      onDone(label)
    }
  }
  return (
    <input
      autoFocus
      aria-label={label}
      className={`${classes.label} ${classes.input} nodrag nopan`}
      value={value}
      size={Math.max(4, value.length)}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.currentTarget.value)}
      onBlur={() => onDone(value.trim() || label)}
      onKeyDown={onKeyDown}
    />
  )
}

/**
 * A titled area of the canvas that holds frames and other sections, the way Figma does it. Only its title is in the
 * way of the pointer until it is selected, so that a drag inside can select frames. A selected section is dragged
 * itself, until a double click opens it. See WorkspaceCanvas.
 */
export function Section({label, onLabelChange, box, onResize, selected = false, resizable = selected, onPress,
  highlighted = false, open = false, target = false, zIndex = 0}: SectionProps) {
  const [renaming, setRenaming] = useState(false)
  return (
    <div
      role='group'
      aria-label={label}
      className={classes.root}
      style={{'--section-z': zIndex} as CSSProperties}
      data-section
      data-selected={selected || undefined}
      data-highlighted={highlighted || undefined}
      data-open={open || undefined}
      data-target={target || undefined}
      onPointerDown={onPress}
    >
      <div className={classes.area} data-section-area />
      {renaming ? (
        <TitleInput label={label} onDone={(next) => {
          setRenaming(false)
          if (next !== label) {
            onLabelChange?.(next)
          }
        }} />
      ) : (
        <button type='button' className={classes.label} aria-pressed={selected}
          onDoubleClick={() => onLabelChange && setRenaming(true)}>
          {label}
        </button>
      )}
      {resizable && <ResizeHandles box={box} onResize={onResize} resize={resize} />}
    </div>
  )
}
