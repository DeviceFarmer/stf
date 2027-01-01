import {
  useLayoutEffect
  , useRef
  , useState
  , type ComponentProps
  , type CSSProperties
  , type KeyboardEvent
  , type MouseEvent
  , type PointerEvent
  , type ReactNode
  , type RefObject
  , type SyntheticEvent
} from 'react'
import {useHotkeys, useReducedMotion, type HotkeyItem} from '@mantine/hooks'
import {
  Background
  , BackgroundVariant
  , getViewportForBounds
  , ReactFlow
  , ReactFlowProvider
  , SelectionMode
  , useReactFlow
  , useReactFlowStoreApi
  , useViewport
  , ViewportPortal
  , type Node
  , type NodeProps
  , type OnNodesChange
} from '@xyflow/react'
import sortBy from 'lodash/sortBy'
import xor from 'lodash/xor'
import '@xyflow/react/dist/base.css'
import '@/components/ui/tokens.css'
import {Frame} from './frame'
import {boundsOf, moveBox, type FrameBox, type FrameBoxes} from './frame-box'
import {SizeBadge} from './resize-handles'
import {Section, type SectionProps} from './section'
import {boxBetween, centerOf, contentsOf, holds, sectionAt, type Point} from './section-box'
import {snapBox, type Guide} from './snap'
import type {SpacingGuide} from './spacing'
import {useEdgeScroll} from './use-edge-scroll'
import classes from './canvas.module.css'

export interface CanvasFrame {
  id: string
  label: string
  box: FrameBox
  minWidth?: number
  maxWidth?: number
  content: ReactNode

  /** Whether the content can be touched right away, and not only after the frame is entered. */
  usable?: boolean

  /** Not shown, but it still moves with the section that it is in. */
  hidden?: boolean
}

/** Holds the frames and the smaller sections whose middle is in it. */
export interface CanvasSection {
  id: string
  label: string
  box: FrameBox
}

export interface WorkspaceCanvasProps extends Omit<ComponentProps<'div'>, 'children'> {

  /** The first one is in front. */
  frames: CanvasFrame[]
  sections?: CanvasSection[]
  onSectionRename?: (id: string, label: string) => void

  /** Called with everything that moved, so also with the contents of a moved section. */
  onBoxesChange: (boxes: FrameBoxes) => void
  selected: string[]
  onSelectedChange: (ids: string[]) => void

  /** What to highlight, such as the frame of a row under the pointer. */
  highlighted?: string | null

  /** Called with the frame or section that the pointer comes over, and with null once it leaves. */
  onHover?: (id: string | null) => void

  /** The frame whose content can be used. */
  entered?: string | null
  onEnteredChange?: (id: string | null) => void

  /** Whether the pointer uses what is in any frame, without selecting or entering it first. */
  touching?: boolean

  /** Called with what is selected when Delete or Backspace is pressed. */
  onDelete?: (ids: string[]) => void

  /** Whether the next drag draws a box. A click counts as a box without a size. */
  drawing?: boolean
  onDraw?: (box: FrameBox) => void
  dotGrid?: boolean

  /** How much of each side is behind a panel, as CSS lengths. */
  insets?: {left: string, right: string}
}

type FrameNode = Node<Omit<ComponentProps<typeof Frame>, 'children'> & {content: ReactNode}, 'frame'>
type SectionNode = Node<Pick<SectionProps, keyof SectionProps>, 'section'>
type CanvasNode = FrameNode | SectionNode

/** Something that a moved section takes with it, and where it is from the corner of that section. */
interface Carried {
  id: string
  by: string
  dx: number
  dy: number
}

export const minZoom = 0.1
export const maxZoom = 4

const flightTime = 400

// Around what the view goes to. The toolbars of a frame fit in it.
const viewPadding = 64
const snapDistance = 5
const step = 1
const bigStep = 10
const textFields = 'input:not([type="radio"], [type="checkbox"]), textarea, select'
const noInsets = {left: '0px', right: '0px'}
const noSections: CanvasSection[] = []
const middleButton = 1

const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]
}

/** Lets what is next to the canvas, such as a panel, move its view. See useCanvasView. */
export const CanvasProvider = ReactFlowProvider

/** Moves the view of the canvas. */
export function useCanvasView() {
  const flow = useReactFlow()
  const {optionsStore} = useReactFlowStoreApi()
  const reducedMotion = useReducedMotion()
  const duration = reducedMotion ? 0 : flightTime
  // React Flow learns of a new size only after a panel has opened
  const sizeOf = () => optionsStore.getState().domNode!.getBoundingClientRect()

  const some = (ids: string[] | undefined) => (ids ? {nodes: ids.map((id) => ({id}))} : {})
  return {
    zoomIn: () => flow.zoomIn({duration: duration / 2})
    , zoomOut: () => flow.zoomOut({duration: duration / 2})
    , zoomTo: (zoom: number) => flow.zoomTo(zoom, {duration: duration / 2})

    /** Shows all frames, or some of them, as large as possible. */
    , fit: (ids?: string[]) => flow.fitView({...some(ids), padding: `${viewPadding}px`, maxZoom: ids ? maxZoom : 1, duration})

    /** Goes to some frames. It only zooms out, if they are larger than the view. */
    , show: (ids: string[]) => {
      const {width, height} = sizeOf()
      const bounds = flow.getNodesBounds(ids)
      const next = getViewportForBounds(bounds, width, height, minZoom, flow.getZoom(), `${viewPadding}px`)
      return flow.setViewport(next, {duration})
    }

    /** Moves frames in from under the right and the bottom edge, no further than it has to. */
    , uncover: (ids: string[]) => {
      const {x, y, zoom} = flow.getViewport()
      const bounds = flow.getNodesBounds(ids)
      const {width, height} = sizeOf()
      const shift = (start: number, length: number, room: number) => (
        Math.max(0, Math.min(start - viewPadding, start + length + viewPadding - room)))
      const right = shift(bounds.x * zoom + x, bounds.width * zoom, width)
      const down = shift(bounds.y * zoom + y, bounds.height * zoom, height)
      return right || down ? flow.setViewport({x: x - right, y: y - down, zoom}, {duration}) : undefined
    }
  }
}

function FrameNodeView({data: {content, ...frame}}: NodeProps<FrameNode>) {
  return <Frame {...frame}>{content}</Frame>
}

function SectionNodeView({data}: NodeProps<SectionNode>) {
  return <Section {...data} />
}

const nodeTypes = {frame: FrameNodeView, section: SectionNodeView}

/** Keys that work anywhere on the page, but not while one types or uses a frame. */
export function useCanvasHotkeys(keys: Record<string, () => void>) {
  useHotkeys(Object.entries(keys).map(([key, run]): HotkeyItem => {
    function handle(event: globalThis.KeyboardEvent) {
      const target = event.target as Element
      const typing = !event.metaKey && !event.ctrlKey && target.matches(textFields)
      if (!typing && !target.closest('[data-entered]')) {
        event.preventDefault()
        run()
      }
    }
    return [key, handle, {usePhysicalKeys: true, preventDefault: false}]
  }), [])
}

/** Tells the styles how far the canvas is zoomed. */
function ZoomVariable({root}: {root: RefObject<HTMLDivElement | null>}) {
  const {zoom} = useViewport()
  useLayoutEffect(() => {
    root.current?.style.setProperty('--zoom', String(zoom))
  }, [root, zoom])
  return null
}

/** The outline of several selected frames, or of a box that is being drawn. */
function Bounds({box}: {box: FrameBox}) {
  return (
    <div className={classes.bounds} style={{left: box.x, top: box.y, width: box.width, height: box.height}} data-bounds>
      <SizeBadge box={box} />
    </div>
  )
}

function isAdditive({shiftKey, metaKey, ctrlKey}: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>): boolean {
  return shiftKey || metaKey || ctrlKey
}

/** React also reports what happens in a menu that something on the canvas has opened. */
function isInside({currentTarget, target}: SyntheticEvent): boolean {
  return currentTarget.contains(target as globalThis.Node)
}

/** The width of a space, between two ends that stay the same size at any zoom. */
function Spacing({axis, start, end, at}: SpacingGuide) {
  const place = (along: number): CSSProperties => ({
    transform: `translate(${axis === 'x' ? `${along}px, ${at}px` : `${at}px, ${along}px`}) scale(calc(1 / var(--zoom, 1)))`
  })
  const across = axis === 'x' ? {y1: -4, y2: 4} : {x1: -4, x2: 4}
  const line = axis === 'x' ? {x1: start, y1: at, x2: end, y2: at} : {x1: at, y1: start, x2: at, y2: end}
  const label = String(Math.round(end - start))
  const width = label.length * 7 + 8
  return (
    <g data-spacing={label}>
      <line {...line} />
      <line {...across} style={place(start)} />
      <line {...across} style={place(end)} />
      <g style={place((start + end) / 2)}>
        <g transform={axis === 'x' ? `translate(${-width / 2} 8)` : 'translate(8 -8)'}>
          <rect width={width} height={16} rx={2} />
          <text x={width / 2} y={12}>{label}</text>
        </g>
      </g>
    </g>
  )
}

/**
 * An endless surface with frames on it, on React Flow. The wheel scrolls it and zooms with Ctrl or Cmd, and so does
 * a pinch; the middle button or Space drags it. It needs a CanvasProvider around it.
 */
export function WorkspaceCanvas({frames, sections = noSections, onSectionRename, onBoxesChange, selected,
  onSelectedChange, highlighted = null, onHover, entered = null, onEnteredChange, touching = false, onDelete,
  drawing = false, onDraw, dotGrid = true, insets = noInsets, style, onPointerDownCapture, onKeyDown,
  ...props}: WorkspaceCanvasProps) {
  const flow = useReactFlow()
  const view = useCanvasView()
  const root = useRef<HTMLDivElement>(null)
  const [guides, setGuides] = useState<Guide[]>([])
  const [spacing, setSpacing] = useState<SpacingGuide[]>([])
  const shown = frames.filter(({hidden}) => !hidden)
  const boxesOf = (items: (CanvasFrame | CanvasSection)[]): FrameBoxes => (
    Object.fromEntries(items.map(({id, box}) => [id, box])))
  const sectionBoxes = boxesOf(sections)
  const frameBoxes = boxesOf(frames)
  const boxOf = (id: string) => [...shown, ...sections].find((item) => item.id === id)?.box
  const visible = selected.filter(boxOf)
  const inside = (id: string) => contentsOf(id, sectionBoxes, frameBoxes)

  // The section that works like a canvas of its own, until something outside of it is selected
  const [opened, setOpened] = useState<string | null>(null)
  const open = opened !== null && sectionBoxes[opened] && selected.every((id) => inside(opened).includes(id)) ?
    opened : null

  // React Flow reports several changes before the next render
  const latest = useRef(selected)
  useLayoutEffect(() => {
    latest.current = selected
  })

  // Whether the pointer went down next to the frames. Only then React Flow selects; frames are ours.
  const onPane = useRef(false)

  // Where that was. A drag that starts in a section selects what is in it, not the section.
  const paneStart = useRef<Point>({x: 0, y: 0})

  // What the selection box covers, for as long as there is one. Not all of it gets selected.
  const [covered, setCovered] = useState<string[] | null>(null)
  const latestCovered = useRef<string[] | null>(null)

  function cover(ids: string[] | null) {
    latestCovered.current = ids
    setCovered(ids)
  }

  const carried = useRef<Carried[]>([])

  // The section in which a moved frame would be dropped
  const [target, setTarget] = useState<string | undefined>()

  // Whether the frame under the pointer was selected before it went down
  const wasSelected = useRef(false)

  function select(ids: string[]) {
    latest.current = ids
    onSelectedChange(ids)
  }

  function press(id: string, event: PointerEvent) {
    if (event.button === middleButton) {
      return
    }
    wasSelected.current = selected.includes(id)
    if (!wasSelected.current) {
      select(isAdditive(event) ? [...selected, id] : [id])
    }
  }

  function click(id: string, event: MouseEvent) {
    if (touching && (event.target as Element).closest('.nodrag')) {
      return
    }

    // The keyboard clicks without a press
    if (event.detail === 0) {
      select([id])
    }
    else if (wasSelected.current && isAdditive(event)) {
      select(selected.filter((other) => other !== id))
    }
    else if (wasSelected.current && selected.length > 1) {
      select([id])
    }
  }

  function clickPane(event: MouseEvent) {
    // React Flow deselects everything after this
    onPane.current = false
    cover(null)
    const section = sectionAt(flow.screenToFlowPosition({x: event.clientX, y: event.clientY}), sectionBoxes)
    const pressed = section && section !== open ? [section] : []
    select(isAdditive(event) ? [...new Set([...selected, ...pressed])] : pressed)
  }

  function openSection(id: string) {
    setOpened(id)
    select([])
  }

  function onDoubleClick(event: MouseEvent) {
    if (!isInside(event)) {
      return
    }
    const element = event.target as Element
    const section = sectionAt(flow.screenToFlowPosition({x: event.clientX, y: event.clientY}), sectionBoxes)
    if (section && (element.matches('[data-section-area]') || !element.closest('[data-frame], [data-section]'))) {
      openSection(section)
    }
  }

  /** What to select of the things that the selection box covers. */
  function selectable(ids: string[]): string[] {
    const found = ids.filter((id) => (
      (!open || inside(open).includes(id)) && !(sectionBoxes[id] && holds(sectionBoxes[id], paneStart.current))))

    // A section stands for what is in it
    const held = found.filter((id) => sectionBoxes[id]).flatMap(inside)
    return found.filter((id) => !held.includes(id))
  }

  function startMove(ids: string[]) {
    carried.current = ids.filter((id) => sectionBoxes[id]).flatMap((by) => (
      inside(by).filter((id) => !ids.includes(id)).map((id): Carried => {
        const box = (sectionBoxes[id] ?? frameBoxes[id])!
        return {id, by, dx: box.x - sectionBoxes[by]!.x, dy: box.y - sectionBoxes[by]!.y}
      })))
  }

  function endMove() {
    carried.current = []
    setGuides([])
    setSpacing([])
    setTarget(undefined)
  }

  function moveItems(moves: {id: string, position: Point}[]) {
    const moved = moves.flatMap(({id, position}) => {
      const box = boxOf(id)
      return box ? [{id, box: {...box, x: Math.round(position.x), y: Math.round(position.y)}}] : []
    })
    if (!moved.length) {
      return
    }
    const ids = [...moved, ...carried.current].map(({id}) => id)
    const others = [...shown, ...sections].filter(({id}) => !ids.includes(id)).map(({box}) => box)
    const bounds = boundsOf(moved.map(({box}) => box))
    const snapped = snapBox(bounds, others, snapDistance / flow.getZoom())
    const changed: FrameBoxes = Object.fromEntries(moved.map(({id, box}) => (
      [id, {...box, x: box.x + snapped.dx, y: box.y + snapped.dy}])))
    for (const {id, by, dx, dy} of carried.current) {
      const box = sectionBoxes[id] ?? frameBoxes[id]
      if (box && changed[by]) {
        changed[id] = {...box, x: changed[by].x + dx, y: changed[by].y + dy}
      }
    }
    setGuides(snapped.guides)
    setSpacing(snapped.spacing)
    setTarget(sectionAt(centerOf(bounds), boxesOf(sections.filter(({id}) => !ids.includes(id)))))
    onBoxesChange(changed)
  }

  const onNodesChange: OnNodesChange<CanvasNode> = (changes) => {
    moveItems(changes.getByType('position').flatMap(({id, dragging, position}) => (
      dragging && position ? [{id, position}] : [])))
    const changed = changes.getByType('select')
    if (onPane.current && changed.length) {
      const ids = new Set(latestCovered.current ?? latest.current)
      for (const change of changed) {
        ids[change.selected ? 'add' : 'delete'](change.id)
      }
      cover([...ids])
      const next = selectable([...ids])
      if (xor(next, latest.current).length) {
        select(next)
      }
    }
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    onKeyDown?.(event)
    const element = event.target as Element
    if (!isInside(event) || element.closest('[data-entered]') || element.matches(textFields)) {
      return
    }
    if (!visible.length) {
      if (event.key === 'Escape' && open) {
        setOpened(null)
        select([open])
      }
      return
    }
    const arrow = arrows[event.key]
    if (arrow) {
      event.preventDefault()
      const by = event.shiftKey ? bigStep : step
      const contents = visible.filter((id) => sectionBoxes[id]).flatMap(inside)
      onBoxesChange(Object.fromEntries([...visible, ...contents].map((id) => (
        [id, moveBox((sectionBoxes[id] ?? frameBoxes[id])!, arrow[0] * by, arrow[1] * by)]))))
    }
    else if (event.key === 'Enter' && visible.length === 1) {
      event.preventDefault()
      if (sectionBoxes[visible[0]!]) {
        openSection(visible[0]!)
      }
      else {
        onEnteredChange?.(visible[0]!)
      }
    }
    else if (event.key === 'Escape') {
      select([])
    }
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      onDelete?.(visible)
    }
  }

  // A panel that opens on the left moves the edge of the canvas, and what is on it stays under the pointer.
  const left = useRef<number | null>(null)
  useLayoutEffect(() => {
    const now = root.current!.offsetLeft
    const change = now - (left.current ?? now)
    left.current = now
    if (change) {
      const viewport = flow.getViewport()
      flow.setViewport({...viewport, x: viewport.x - change})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insets.left])

  useCanvasHotkeys({
    'mod+Equal': view.zoomIn
    , 'mod+Minus': view.zoomOut
    , 'mod+Digit0': () => view.zoomTo(1)
    , 'shift+Digit1': () => view.fit()
    , 'shift+Digit2': () => visible.length && view.fit(visible)
  })

  const [draft, setDraft] = useState<FrameBox | null>(null)
  const drawStart = useRef<Point>({x: 0, y: 0})
  const drawPointer = useRef<Point>({x: 0, y: 0})
  const draw = () => setDraft(boxBetween(drawStart.current, flow.screenToFlowPosition(drawPointer.current)))
  useEdgeScroll(draft !== null, drawPointer, draw)

  function onDrawDown(event: PointerEvent<HTMLDivElement>) {
    // What is on the canvas doesn't get the press
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    drawPointer.current = {x: event.clientX, y: event.clientY}
    drawStart.current = flow.screenToFlowPosition(drawPointer.current)
    draw()
  }

  function onDrawMove(event: PointerEvent<HTMLDivElement>) {
    if (draft) {
      drawPointer.current = {x: event.clientX, y: event.clientY}
      draw()
    }
  }

  function onDrawUp() {
    if (draft) {
      setDraft(null)
      onDraw?.(draft)
    }
  }

  const frameNodes = shown.map(({id, label, box, content, hidden: _hidden, ...limits}, index): FrameNode => ({
    id
    , type: 'frame'
    , position: {x: box.x, y: box.y}
    , width: box.width
    , height: box.height
    , selected: (covered ?? selected).includes(id)

    // Placed without a transform and a level of its own, so that titles and handles can be over all frames
    , style: {transform: 'none', left: box.x, top: box.y, zIndex: 'auto'}
    , data: {
      ...limits
      , label
      , box
      , content
      , selected: selected.includes(id)
      , resizable: selected.length === 1 && selected[0] === id
      , highlighted: id === highlighted
      , entered: id === entered
      , touching
      , zIndex: sections.length + shown.length - index
      , onPress: (event) => press(id, event)
      , onResize: (next) => onBoxesChange({[id]: next})
      , onEnteredChange: (enters) => onEnteredChange?.(enters ? id : null)
    }
  }))

  // A smaller section is in front of the larger one that it may be in
  const largestFirst = sortBy(sections, ({box}) => -box.width * box.height).map(({id}) => id)
  const sectionNodes = sections.map(({id, label, box}): SectionNode => ({
    id
    , type: 'section'
    , position: {x: box.x, y: box.y}
    , width: box.width
    , height: box.height
    , selected: (covered ?? selected).includes(id)
    , style: {transform: 'none', left: box.x, top: box.y, zIndex: 'auto', pointerEvents: 'none'}
    , data: {
      label
      , box
      , selected: selected.includes(id)
      , resizable: selected.length === 1 && selected[0] === id
      , highlighted: id === highlighted
      , open: id === open
      , target: id === target
      , zIndex: largestFirst.indexOf(id)
      , onPress: (event) => press(id, event)
      , onResize: (next) => onBoxesChange({[id]: next})
      , ...(onSectionRename ? {onLabelChange: (next: string) => onSectionRename(id, next)} : {})
    }
  }))

  return (
    <div
      tabIndex={-1}
      data-canvas
      {...props}
      ref={root}
      className={classes.canvas}
      style={{...style, ...insets} as CSSProperties}
      data-dot-grid={dotGrid || undefined}
      data-drawing={drawing || undefined}
      onPointerDownCapture={(event) => {
        if (!isInside(event)) {
          return
        }
        if (drawing && event.button === 0) {
          onDrawDown(event)
          return
        }
        onPane.current = !(event.target as Element).closest('[data-frame], [data-section]')
        if (onPane.current) {
          paneStart.current = flow.screenToFlowPosition({x: event.clientX, y: event.clientY})
          if (event.button === 0) {
            cover(null)
            if (open && !holds(sectionBoxes[open]!, paneStart.current)) {
              setOpened(null)
            }
          }
          event.currentTarget.focus({preventScroll: true})
        }
        onPointerDownCapture?.(event)
      }}
      onMouseDownCapture={(event) => drawing && event.button === 0 && event.stopPropagation()}
      onPointerMove={onDrawMove}
      onPointerUp={onDrawUp}
      onPointerCancel={() => setDraft(null)}
      onKeyDown={onKey}
      onDoubleClick={onDoubleClick}
    >
      <ReactFlow
        nodes={[...sectionNodes, ...frameNodes]}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeMouseEnter={(_event, {id}) => onHover?.(id)}
        onNodeMouseLeave={() => onHover?.(null)}
        onNodeClick={(event, {id}) => click(id, event)}
        onNodeDragStart={(_event, _node, dragged) => startMove(dragged.map(({id}) => id))}
        onNodeDragStop={endMove}
        onPaneClick={clickPane}
        onSelectionEnd={() => cover(null)}
        nodeDragThreshold={3}
        nodesFocusable={false}
        nodesConnectable={false}
        disableKeyboardA11y
        deleteKeyCode={null}
        selectionKeyCode={null}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        panOnDrag={[middleButton]}
        panOnScroll
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        minZoom={minZoom}
        maxZoom={maxZoom}
      >
        <ZoomVariable root={root} />
        {dotGrid && (
          <Background variant={BackgroundVariant.Dots} gap={22} size={2} color='light-dark(#bdbdbd, #484848)' />
        )}
        <ViewportPortal>
          {visible.length > 1 && <Bounds box={boundsOf(visible.map((id) => boxOf(id)!))} />}
          {draft && <Bounds box={draft} />}
          {guides.length + spacing.length > 0 && (
            <svg className={classes.guides} aria-hidden='true' data-guides>
              {guides.map(({x1, y1, x2, y2}) => (
                <line key={`${x1},${y1},${x2},${y2}`} x1={x1} y1={y1} x2={x2} y2={y2} />
              ))}
              {spacing.map((guide) => <Spacing key={`${guide.axis}${guide.start}`} {...guide} />)}
            </svg>
          )}
        </ViewportPortal>
      </ReactFlow>
    </div>
  )
}
