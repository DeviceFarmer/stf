import {useState, type ReactNode} from 'react'
import {Tooltip} from '@mantine/core'
import {
  IconArrowsHorizontal
  , IconArrowsMove
  , IconArrowsVertical
  , IconLayoutAlignBottom
  , IconLayoutAlignCenter
  , IconLayoutAlignLeft
  , IconLayoutAlignMiddle
  , IconLayoutAlignRight
  , IconLayoutAlignTop
  , IconLayoutColumns
  , IconLayoutDistributeHorizontal
  , IconLayoutDistributeVertical
  , IconLayoutGrid
  , IconLayoutRows
} from '@tabler/icons-react'
import {Button} from '@/components/ui/button'
import {NumberInput} from '@/components/ui/number-input'
import {SegmentedControl} from '@/components/ui/segmented-control'
import {
  alignBoxes
  , distributeBoxes
  , layOutBoxes
  , packedLength
  , type Axis
  , type Edge
  , type LayoutMode
  , type LayoutOptions
} from './arrange'
import {boundsOf, type FrameBoxes} from './frame-box'
import classes from './arrange-fields.module.css'

export interface ArrangeLabels {
  left: string
  center: string
  right: string
  top: string
  middle: string
  bottom: string
  distributeAcross: string
  distributeDown: string
  layout: string
  free: string
  row: string
  column: string
  grid: string
  align: string
  justify: string
  start: string
  end: string
  between: string
  gap: string
  columns: string
  width: string
  height: string
}

export interface ArrangeFieldsProps {

  /** Two frames or more, by their ids. */
  boxes: FrameBoxes
  onBoxesChange: (boxes: FrameBoxes) => void
  labels: ArrangeLabels
}

interface Layout extends Omit<LayoutOptions, 'mode'> {
  mode: LayoutMode | 'free'

  /** What the layout has made of the frames, to notice when they were moved since. */
  result: FrameBoxes
}

const defaultGap = 40
const farthest = 10000

function alongOf(mode: Layout['mode']): Axis {
  return mode === 'column' ? 'y' : 'x'
}

/** Where the layout starts now: it follows the frames when they were moved together. */
function originOf(boxes: FrameBoxes, {origin, result}: Layout): {x: number, y: number} {
  const [first] = Object.keys(result)
  const before = first ? result[first] : undefined
  const now = first ? boxes[first] : undefined
  if (!before || !now) {
    const {x, y} = boundsOf(Object.values(boxes))
    return {x, y}
  }
  return {x: origin.x + now.x - before.x, y: origin.y + now.y - before.y}
}

function Tool({label, onClick, disabled = false, children}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <Tooltip label={label}>
      <Button variant='ghost' size='icon' aria-label={label} disabled={disabled} onClick={onClick}>{children}</Button>
    </Tooltip>
  )
}

/** Lines up several frames, or lays them out in a row, a column or a grid. */
export function ArrangeFields({boxes, onBoxesChange, labels}: ArrangeFieldsProps) {
  const count = Object.keys(boxes).length
  const [layout, setLayout] = useState<Layout>(() => ({
    mode: 'free'
    , gap: defaultGap
    , align: 'start'
    , justify: 'start'
    , columns: Math.ceil(Math.sqrt(count))
    , origin: {x: 0, y: 0}
    , length: 0
    , result: {}
  }))
  const {mode, gap, align, justify, columns, length} = layout
  const along = alongOf(mode)
  const alignLabels: Record<Edge, string> = {start: labels.start, center: labels.center, end: labels.end}
  const crossIcons = along === 'x' ?
    {start: <IconLayoutAlignTop />, center: <IconLayoutAlignMiddle />, end: <IconLayoutAlignBottom />} :
    {start: <IconLayoutAlignLeft />, center: <IconLayoutAlignCenter />, end: <IconLayoutAlignRight />}
  const mainIcons = mode === 'column' ?
    {start: <IconLayoutAlignTop />, center: <IconLayoutAlignMiddle />, end: <IconLayoutAlignBottom />} :
    {start: <IconLayoutAlignLeft />, center: <IconLayoutAlignCenter />, end: <IconLayoutAlignRight />}
  const edges: Edge[] = ['start', 'center', 'end']

  function change(changes: Partial<Layout>) {
    const next = {...layout, ...changes}
    if (next.mode === 'free') {
      setLayout({...next, result: {}})
      return
    }
    if (changes.mode) {
      // The new direction starts with the room that the frames take now
      const bounds = boundsOf(Object.values(boxes))
      next.origin = {x: bounds.x, y: bounds.y}
      next.length = Math.round(alongOf(next.mode) === 'x' ? bounds.width : bounds.height)
    }
    else {
      next.origin = originOf(boxes, layout)
    }
    next.result = layOutBoxes(boxes, {...next, mode: next.mode})
    setLayout(next)
    onBoxesChange(next.result)
  }

  function arrange(arranged: FrameBoxes) {
    setLayout({...layout, mode: 'free', result: {}})
    onBoxesChange(arranged)
  }

  return (
    <div className={classes.root}>
      <div className={classes.tools}>
        <Tool label={labels.left} onClick={() => arrange(alignBoxes(boxes, 'x', 'start'))}><IconLayoutAlignLeft /></Tool>
        <Tool label={labels.center} onClick={() => arrange(alignBoxes(boxes, 'x', 'center'))}>
          <IconLayoutAlignCenter />
        </Tool>
        <Tool label={labels.right} onClick={() => arrange(alignBoxes(boxes, 'x', 'end'))}><IconLayoutAlignRight /></Tool>
        <Tool label={labels.top} onClick={() => arrange(alignBoxes(boxes, 'y', 'start'))}><IconLayoutAlignTop /></Tool>
        <Tool label={labels.middle} onClick={() => arrange(alignBoxes(boxes, 'y', 'center'))}>
          <IconLayoutAlignMiddle />
        </Tool>
        <Tool label={labels.bottom} onClick={() => arrange(alignBoxes(boxes, 'y', 'end'))}><IconLayoutAlignBottom /></Tool>
        <Tool label={labels.distributeAcross} disabled={count < 3} onClick={() => arrange(distributeBoxes(boxes, 'x'))}>
          <IconLayoutDistributeVertical />
        </Tool>
        <Tool label={labels.distributeDown} disabled={count < 3} onClick={() => arrange(distributeBoxes(boxes, 'y'))}>
          <IconLayoutDistributeHorizontal />
        </Tool>
      </div>
      <SegmentedControl
        aria-label={labels.layout}
        value={mode}
        onValueChange={(next) => change({mode: next})}
        segments={[
          {value: 'free', label: labels.free, icon: <IconArrowsMove />}
          , {value: 'row', label: labels.row, icon: <IconLayoutColumns />}
          , {value: 'column', label: labels.column, icon: <IconLayoutRows />}
          , {value: 'grid', label: labels.grid, icon: <IconLayoutGrid />}
        ]}
      />
      {mode !== 'free' && (
        <>
          <div className={classes.field}>
            <span>{labels.align}</span>
            <SegmentedControl aria-label={labels.align} value={align} onValueChange={(next) => change({align: next})}
              segments={edges.map((edge) => ({value: edge, label: alignLabels[edge], icon: crossIcons[edge]}))} />
          </div>
          <div className={classes.field}>
            <span>{labels.justify}</span>
            <SegmentedControl<Edge | 'between'>
              aria-label={labels.justify}
              value={mode === 'grid' && justify === 'between' ? 'start' : justify}
              onValueChange={(next) => change({justify: next})}
              segments={[
                ...edges.map((edge) => ({value: edge, label: alignLabels[edge], icon: mainIcons[edge]}))
                , ...mode === 'grid' ? [] : [{
                  value: 'between' as const
                  , label: labels.between
                  , icon: mode === 'row' ? <IconArrowsHorizontal /> : <IconArrowsVertical />
                }]
              ]}
            />
          </div>
          <div className={classes.field}>
            <span>{labels.gap}</span>
            <NumberInput aria-label={labels.gap} value={gap} min={0} max={farthest}
              onValueChange={(next) => change({gap: next})} />
          </div>
          {mode === 'grid' ? (
            <div className={classes.field}>
              <span>{labels.columns}</span>
              <NumberInput aria-label={labels.columns} value={columns} min={1} max={count}
                onValueChange={(next) => change({columns: next})} />
            </div>
          ) : (
            <div className={classes.field}>
              <span>{mode === 'row' ? labels.width : labels.height}</span>
              <NumberInput aria-label={mode === 'row' ? labels.width : labels.height}
                value={Math.max(length, packedLength(boxes, along, gap))}
                min={Math.ceil(packedLength(boxes, along, gap))} max={farthest}
                onValueChange={(next) => change({length: next})} />
            </div>
          )}
        </>
      )}
    </div>
  )
}
