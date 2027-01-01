import {
  useEffect
  , useRef
  , useState
  , type ComponentProps
  , type CSSProperties
  , type KeyboardEvent
  , type PointerEvent
} from 'react'
import {Tooltip} from '@mantine/core'
import {
  IconLayoutSidebarLeftCollapse
  , IconLayoutSidebarLeftExpand
  , IconLayoutSidebarRightCollapse
  , IconLayoutSidebarRightExpand
} from '@tabler/icons-react'
import {Button, type ButtonProps} from '@/components/ui/button'
import '@/components/ui/tokens.css'
import classes from './side-panel.module.css'

export const panelMinWidth = 240
export const panelMaxWidth = 560

const defaultWidth = 320
const wideEnough = 768
const keyboardStep = 16

const icons = {
  left: {open: IconLayoutSidebarLeftExpand, close: IconLayoutSidebarLeftCollapse}
  , right: {open: IconLayoutSidebarRightExpand, close: IconLayoutSidebarRightCollapse}
}

function join(own: string | undefined, className: string | undefined): string {
  return className ? `${own} ${className}` : own!
}

function clampWidth(width: number): number {
  return Math.round(Math.min(panelMaxWidth, Math.max(panelMinWidth, width)))
}

export interface SidePanelState {
  open: boolean
  width: number
  onWidthChange: (width: number) => void

  /** Whether the user has just opened or closed it, so its trigger can keep the keyboard focus. */
  toggled: boolean
  toggle: () => void
}

/** The state of one panel. It starts closed on a window that two panels would cover. */
export function useSidePanel(initialWidth = defaultWidth): SidePanelState {
  const [open, setOpen] = useState(() => window.innerWidth >= wideEnough)
  const [width, onWidthChange] = useState(initialWidth)
  const [toggled, setToggled] = useState(false)

  // Only the trigger that comes up right after it takes the focus
  useEffect(() => {
    setToggled(false)
  }, [open])

  function toggle() {
    setOpen(!open)
    setToggled(true)
  }
  return {open, width, onWidthChange, toggled, toggle}
}

/** How much of the area an open panel takes, as a CSS length. It matches the width in the styles. */
export function sidePanelInset({open, width}: Pick<SidePanelState, 'open' | 'width'>): string {
  return open ? `min(${width}px, max(${panelMinWidth}px, 34%))` : '0px'
}

export interface SidePanelProps extends ComponentProps<'aside'> {
  side: 'left' | 'right'
  width: number
  onWidthChange: (width: number) => void

  /** Names the edge that resizes the panel, for screen readers. */
  resizeLabel?: string
}

export function SidePanel({side, width, onWidthChange, resizeLabel = 'Resize panel',
  className, style, children, ...props}: SidePanelProps) {
  const panel = useRef<HTMLElement>(null)

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button === 0) {
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      const {left, right} = panel.current!.getBoundingClientRect()
      onWidthChange(clampWidth(side === 'left' ? event.clientX - left : right - event.clientX))
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const wider = side === 'left' ? 'ArrowRight' : 'ArrowLeft'
    const narrower = side === 'left' ? 'ArrowLeft' : 'ArrowRight'
    if (event.key === wider || event.key === narrower) {
      event.preventDefault()
      onWidthChange(clampWidth(width + (event.key === wider ? keyboardStep : -keyboardStep)))
    }
  }

  return (
    <aside
      {...props}
      ref={panel}
      data-side={side}
      className={join(classes.panel, className)}
      style={{...style, '--panel-width': `${width}px`, '--panel-min-width': `${panelMinWidth}px`} as CSSProperties}
    >
      {children}
      <div
        role='separator'
        aria-orientation='vertical'
        aria-label={resizeLabel}
        aria-valuemin={panelMinWidth}
        aria-valuemax={panelMaxWidth}
        aria-valuenow={width}
        tabIndex={0}
        className={classes.handle}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
      />
    </aside>
  )
}

export function SidePanelHeader({className, ...props}: ComponentProps<'div'>) {
  return <div {...props} className={join(classes.panelHeader, className)} />
}

export function SidePanelContent({className, ...props}: ComponentProps<'div'>) {
  return <div {...props} className={join(classes.panelContent, className)} />
}

export function SidePanelFooter({className, ...props}: ComponentProps<'div'>) {
  return <div {...props} className={join(classes.panelFooter, className)} />
}

export interface SidePanelTriggerProps extends Omit<ButtonProps, 'children' | 'asChild'> {
  side: 'left' | 'right'
  open: boolean
  label: string
}

/** Opens or closes a panel, from the panel's header or from a toolbar while it is closed. */
export function SidePanelTrigger({side, open, label, className, ...props}: SidePanelTriggerProps) {
  const Icon = icons[side][open ? 'close' : 'open']
  return (
    <Tooltip label={label}>
      <Button variant='ghost' size='icon' aria-label={label} {...props} className={join(classes.trigger, className)}>
        <Icon />
      </Button>
    </Tooltip>
  )
}
