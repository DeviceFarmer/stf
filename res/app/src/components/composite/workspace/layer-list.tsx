import {useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode} from 'react'
import {flushSync} from 'react-dom'
import {Tooltip} from '@mantine/core'
import {Button, type ButtonProps} from '@/components/ui/button'
import '@/components/ui/tokens.css'
import classes from './layer-list.module.css'

export interface LayerItem {
  id: string
  label: string
  description?: string | undefined
  icon?: ReactNode

  /** How many rows it is in. */
  depth?: number

  /** Shown faded, such as one that is hidden on the canvas. */
  muted?: boolean

  /** Shown much more faded than a muted one, such as a device that is gone. */
  inactive?: boolean

  /** A small icon on the corner of the other one. It never fades. */
  badge?: ReactNode

  /** Shown with a wave through it, while it is getting ready. */
  pending?: boolean
}

export interface LayerListProps<Item extends LayerItem> {
  'aria-label': string
  items: Item[]
  selected?: string[]

  /** `additive` is a click with Shift, Ctrl or Cmd, which adds a row to the others or takes it away. */
  onSelect?: (id: string, additive: boolean) => void

  /** A row to show as if the pointer is over it, such as the one of a frame under the pointer. */
  highlighted?: string | null

  /** Called with the row that the pointer comes over, and with null once it leaves. */
  onHover?: (id: string | null) => void

  /** Called with every id in its new order. */
  onReorder: (ids: string[]) => void

  /** Buttons at the end of a row, which show on hover and focus. See LayerTool. */
  tools?: (item: Item) => ReactNode
}

interface Drag {
  from: number
  to: number
  offset: number
  span: number
}

interface Press {
  index: number
  startY: number
  middles: number[]
  span: number
}

// How far the pointer moves before a click becomes a drag
const threshold = 4

function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/** The position whose neighbours the middle of the dragged row has passed. */
function targetOf({index, middles}: Press, offset: number): number {
  const middle = middles[index]! + offset
  return middles.filter((other, position) => position !== index && other < middle).length
}

function shiftOf(position: number, {from, to, offset, span}: Drag): number {
  if (position === from) {
    return offset
  }
  if (position > from && position <= to) {
    return -span
  }
  return position < from && position >= to ? span : 0
}

/** Rows that can be dragged into another order, or moved with Alt and the arrow keys. */
export function LayerList<Item extends LayerItem>({
  'aria-label': label, items, selected = [], highlighted = null, onSelect, onHover, onReorder, tools}: LayerListProps<Item>) {
  const list = useRef<HTMLUListElement>(null)
  const press = useRef<Press | null>(null)
  const dragged = useRef(false)
  const [drag, setDrag] = useState<Drag | null>(null)

  function rows(): HTMLElement[] {
    return Array.from(list.current!.children) as HTMLElement[]
  }

  function reorder(from: number, to: number) {
    onReorder(moved(items.map(({id}) => id), from, to))
  }

  function onPointerDown(event: PointerEvent<HTMLElement>, index: number) {
    dragged.current = false
    if (event.button === 0 && !(event.target as Element).closest('[data-layer-tools]')) {
      const boxes = rows().map((row) => row.getBoundingClientRect())
      press.current = {
        index
        , startY: event.clientY
        , middles: boxes.map(({top, height}) => top + height / 2)
        , span: boxes[index]!.height
      }
    }
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    if (!press.current) {
      return
    }
    const offset = event.clientY - press.current.startY
    if (!dragged.current && Math.abs(offset) < threshold) {
      return
    }
    if (!dragged.current) {
      dragged.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    setDrag({from: press.current.index, to: targetOf(press.current, offset), offset, span: press.current.span})
  }

  function onPointerUp(event: PointerEvent<HTMLElement>) {
    press.current = null
    if (!drag) {
      return
    }
    const row = event.currentTarget
    const before = row.getBoundingClientRect().top
    flushSync(() => {
      setDrag(null)
      if (drag.to !== drag.from) {
        reorder(drag.from, drag.to)
      }
    })

    // The row glides from under the pointer to its place
    const rest = before - row.getBoundingClientRect().top
    if (rest && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      row.animate([{transform: `translateY(${rest}px)`}, {transform: 'none'}], {duration: 150, easing: 'ease-out'})
    }
  }

  function onPointerCancel() {
    press.current = null
    setDrag(null)
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const step = {ArrowUp: -1, ArrowDown: 1}[event.key]
    const target = index + (step ?? 0)
    if (!step || target < 0 || target >= items.length) {
      return
    }
    event.preventDefault()
    if (event.altKey) {
      flushSync(() => reorder(index, target))
    }
    rows()[target]!.querySelector('button')!.focus()
  }

  return (
    <ul ref={list} aria-label={label} className={classes.root} data-dragging={drag ? true : undefined}>
      {items.map((item, index) => (
        <li
          key={item.id}
          className={classes.row}
          data-selected={selected.includes(item.id) || undefined}
          data-highlighted={highlighted === item.id || undefined}
          data-muted={item.muted || undefined}
          data-inactive={item.inactive || undefined}
          data-pending={item.pending || undefined}
          aria-busy={item.pending || undefined}
          data-dragged={drag?.from === index || undefined}
          style={drag ? {transform: `translateY(${shiftOf(index, drag)}px)`} : undefined}
          onPointerDown={(event) => onPointerDown(event, index)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onPointerEnter={() => onHover?.(item.id)}
          onPointerLeave={() => onHover?.(null)}
        >
          <button
            type='button'
            className={classes.main}
            style={item.depth ? {paddingInlineStart: 8 + item.depth * 16} : undefined}
            aria-pressed={selected.includes(item.id)}
            aria-keyshortcuts='Alt+ArrowUp Alt+ArrowDown'
            onClick={({shiftKey, ctrlKey, metaKey}) => (
              !dragged.current && onSelect?.(item.id, shiftKey || ctrlKey || metaKey))}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {item.icon && (
              <span className={classes.icon}>
                <span className={classes.picture}>{item.icon}</span>
                {item.badge && <span className={classes.badge}>{item.badge}</span>}
              </span>
            )}
            <span className={classes.text}>
              <span className={classes.label}>{item.label}</span>
              {item.description && <span className={classes.description}>{item.description}</span>}
            </span>
          </button>
          {tools && <span className={classes.tools} data-layer-tools>{tools(item)}</span>}
        </li>
      ))}
    </ul>
  )
}

export interface LayerToolProps extends Omit<ButtonProps, 'variant' | 'size' | 'asChild' | 'aria-label'> {
  label: string

  /** Keeps the tool in view, such as the eye of a hidden row. */
  pinned?: boolean
}

export function LayerTool({label, pinned = false, ...props}: LayerToolProps) {
  return (
    <Tooltip label={label}>
      <Button {...props} variant='ghost' size='icon' aria-label={label} data-pinned={pinned || undefined} />
    </Tooltip>
  )
}
