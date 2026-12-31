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
} from 'react'
import {useHotkeys, useReducedMotion, type HotkeyItem} from '@mantine/hooks'
import {
  Background
  , BackgroundVariant
  , ReactFlow
  , ReactFlowProvider
  , SelectionMode
  , useReactFlow
  , useViewport
  , ViewportPortal
  , type Node
  , type NodeProps
  , type OnNodesChange
} from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import '@/components/ui/tokens.css'
import {Frame, SizeBadge} from './frame'
import {boundsOf, moveBox, type FrameBox, type FrameBoxes} from './frame-box'
import {snapBox, type Guide} from './snap'
import classes from './canvas.module.css'

export interface CanvasFrame {
  id: string
  label: string
  box: FrameBox
  minWidth?: number
  maxWidth?: number
  content: ReactNode
}

export interface WorkspaceCanvasProps extends Omit<ComponentProps<'div'>, 'children'> {

  /** The first one is in front. */
  frames: CanvasFrame[]
  onBoxesChange: (boxes: FrameBoxes) => void
  selected: string[]
  onSelectedChange: (ids: string[]) => void

  /** The frame whose content can be used. */
  entered?: string | null
  onEnteredChange?: (id: string | null) => void
  dotGrid?: boolean

  /** How much of each side is behind a panel, as CSS lengths. */
  insets?: {left: string, right: string}
}

type FrameNode = Node<Omit<ComponentProps<typeof Frame>, 'children'> & {content: ReactNode}, 'frame'>

export const minZoom = 0.1
export const maxZoom = 4

const flightTime = 400
const snapDistance = 5
const step = 1
const bigStep = 10
const textFields = 'input:not([type="radio"], [type="checkbox"]), textarea, select'
const noInsets = {left: '0px', right: '0px'}
const middleButton = 1

const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]
}

/** Lets what is next to the canvas, such as a panel, move its view. See useCanvasView. */
export const CanvasProvider = ReactFlowProvider

/** Moves the view of the canvas. */
export function useCanvasView() {
  const flow = useReactFlow()
  const reducedMotion = useReducedMotion()
  const duration = reducedMotion ? 0 : flightTime
  const some = (ids: string[] | undefined) => (ids ? {nodes: ids.map((id) => ({id}))} : {})
  return {
    zoomIn: () => flow.zoomIn({duration: duration / 2})
    , zoomOut: () => flow.zoomOut({duration: duration / 2})
    , zoomTo: (zoom: number) => flow.zoomTo(zoom, {duration: duration / 2})

    /** Shows all frames, or some of them, as large as possible. */
    , fit: (ids?: string[]) => flow.fitView({...some(ids), padding: '48px', maxZoom: ids ? maxZoom : 1, duration})

    /** Goes to some frames. It only zooms out, if they are larger than the view. */
    , show: (ids: string[]) => flow.fitView({...some(ids), padding: '48px', maxZoom: flow.getZoom(), duration})
  }
}

function FrameNodeView({data: {content, ...frame}}: NodeProps<FrameNode>) {
  return <Frame {...frame}>{content}</Frame>
}

const nodeTypes = {frame: FrameNodeView}

/** Tells the styles how far the canvas is zoomed. */
function ZoomVariable({root}: {root: RefObject<HTMLDivElement | null>}) {
  const {zoom} = useViewport()
  useLayoutEffect(() => {
    root.current?.style.setProperty('--zoom', String(zoom))
  }, [root, zoom])
  return null
}

function SelectionBounds({box}: {box: FrameBox}) {
  return (
    <div className={classes.bounds} style={{left: box.x, top: box.y, width: box.width, height: box.height}}>
      <SizeBadge box={box} />
    </div>
  )
}

function isAdditive({shiftKey, metaKey, ctrlKey}: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>): boolean {
  return shiftKey || metaKey || ctrlKey
}

/**
 * An endless surface with frames on it, on React Flow. The wheel scrolls it and zooms with Ctrl or Cmd, and so does
 * a pinch; the middle button or Space drags it. It needs a CanvasProvider around it.
 */
export function WorkspaceCanvas({frames, onBoxesChange, selected, onSelectedChange, entered = null, onEnteredChange,
  dotGrid = true, insets = noInsets, style, onPointerDownCapture, onKeyDown, ...props}: WorkspaceCanvasProps) {
  const flow = useReactFlow()
  const view = useCanvasView()
  const root = useRef<HTMLDivElement>(null)
  const [guides, setGuides] = useState<Guide[]>([])
  const boxOf = (id: string) => frames.find((frame) => frame.id === id)?.box
  const visible = selected.filter(boxOf)

  // React Flow reports several changes before the next render
  const latest = useRef(selected)
  useLayoutEffect(() => {
    latest.current = selected
  })

  // Whether the pointer went down next to the frames. Only then React Flow selects; frames are ours.
  const onPane = useRef(false)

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

  function moveFrames(moves: {id: string, position: {x: number, y: number}}[]) {
    const moved = moves.flatMap(({id, position}) => {
      const box = boxOf(id)
      return box ? [{id, box: {...box, x: Math.round(position.x), y: Math.round(position.y)}}] : []
    })
    if (!moved.length) {
      return
    }
    const others = frames.filter(({id}) => !moved.some((move) => move.id === id)).map(({box}) => box)
    const snapped = snapBox(boundsOf(moved.map(({box}) => box)), others, snapDistance / flow.getZoom())
    setGuides(snapped.guides)
    onBoxesChange(Object.fromEntries(moved.map(({id, box}) => (
      [id, {...box, x: box.x + snapped.dx, y: box.y + snapped.dy}]))))
  }

  const onNodesChange: OnNodesChange<FrameNode> = (changes) => {
    moveFrames(changes.getByType('position').flatMap(({id, dragging, position}) => (
      dragging && position ? [{id, position}] : [])))
    if (onPane.current) {
      const ids = new Set(latest.current)
      for (const change of changes.getByType('select')) {
        ids[change.selected ? 'add' : 'delete'](change.id)
      }
      if (ids.size !== latest.current.length || latest.current.some((id) => !ids.has(id))) {
        select([...ids])
      }
    }
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    onKeyDown?.(event)
    if (entered !== null && (event.target as Element).closest('[data-entered]') || !visible.length) {
      return
    }
    const arrow = arrows[event.key]
    if (arrow) {
      event.preventDefault()
      const by = event.shiftKey ? bigStep : step
      onBoxesChange(Object.fromEntries(visible.map((id) => [id, moveBox(boxOf(id)!, arrow[0] * by, arrow[1] * by)])))
    }
    else if (event.key === 'Enter' && visible.length === 1) {
      event.preventDefault()
      onEnteredChange?.(visible[0]!)
    }
    else if (event.key === 'Escape') {
      select([])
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

  function hotkey(keys: string, run: () => void): HotkeyItem {
    function handle(event: globalThis.KeyboardEvent) {
      const target = event.target as Element
      const typing = !event.metaKey && !event.ctrlKey && target.matches(textFields)
      if (!typing && !target.closest('[data-entered]')) {
        event.preventDefault()
        run()
      }
    }
    return [keys, handle, {usePhysicalKeys: true, preventDefault: false}]
  }
  useHotkeys([
    hotkey('mod+Equal', view.zoomIn)
    , hotkey('mod+Minus', view.zoomOut)
    , hotkey('mod+Digit0', () => view.zoomTo(1))
    , hotkey('shift+Digit1', () => view.fit())
    , hotkey('shift+Digit2', () => visible.length && view.fit(visible))
  ], [])

  const nodes = frames.map(({id, label, box, content, ...limits}, index): FrameNode => ({
    id
    , type: 'frame'
    , position: {x: box.x, y: box.y}
    , width: box.width
    , height: box.height
    , selected: selected.includes(id)

    // Placed without a transform and a level of its own, so that titles and handles can be over all frames
    , style: {transform: 'none', left: box.x, top: box.y, zIndex: 'auto'}
    , data: {
      ...limits
      , label
      , box
      , content
      , selected: selected.includes(id)
      , resizable: selected.length === 1 && selected[0] === id
      , entered: id === entered
      , zIndex: frames.length - index
      , onPress: (event) => press(id, event)
      , onResize: (next) => onBoxesChange({[id]: next})
      , onEnteredChange: (enters) => onEnteredChange?.(enters ? id : null)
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
      onPointerDownCapture={(event) => {
        onPane.current = !(event.target as Element).closest('[data-frame]')
        if (onPane.current) {
          event.currentTarget.focus({preventScroll: true})
        }
        onPointerDownCapture?.(event)
      }}
      onKeyDown={onKey}
    >
      <ReactFlow
        nodes={nodes}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(event, {id}) => click(id, event)}
        onNodeDragStop={() => setGuides([])}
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
          {visible.length > 1 && <SelectionBounds box={boundsOf(visible.map((id) => boxOf(id)!))} />}
          {guides.length > 0 && (
            <svg className={classes.guides} aria-hidden='true' data-guides>
              {guides.map(({x1, y1, x2, y2}) => (
                <line key={`${x1},${y1},${x2},${y2}`} x1={x1} y1={y1} x2={x2} y2={y2} />
              ))}
            </svg>
          )}
        </ViewportPortal>
      </ReactFlow>
    </div>
  )
}
