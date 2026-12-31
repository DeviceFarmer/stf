import type {ReactNode} from 'react'
import {Button} from '@/components/ui/button'
import {NumberInput} from '@/components/ui/number-input'
import {widthBox, type FrameBox} from './frame-box'
import classes from './box-fields.module.css'

/** A button that sets the size. */
export interface SizePreset {
  label: string
  icon?: ReactNode

  /** Without it, the button is disabled. */
  width: number | undefined
}

export interface BoxFieldsProps {
  box: FrameBox
  onBoxChange: (box: FrameBox) => void

  /** The width at 100%. Without it, each side has a size of its own. */
  originalWidth?: number
  minWidth: number
  maxWidth: number

  /** Sizes to go back to. */
  presets?: SizePreset[]
  labels: {x: string, y: string, width: string, height: string, scale?: string}
}

/** The place and the size of a frame, which keeps its proportions, or of a section, which doesn't. */
export function BoxFields({box, onBoxChange, originalWidth, minWidth, maxWidth, presets = [], labels}: BoxFieldsProps) {
  const free = originalWidth === undefined
  const ratio = free ? 1 : box.height / box.width
  const percent = 100 / (originalWidth ?? box.width)
  const setWidth = (width: number) => onBoxChange(free ? {...box, width} : widthBox(box, width))
  const setHeight = (height: number) => (free ? onBoxChange({...box, height}) : setWidth(height / ratio))
  return (
    <div className={classes.root}>
      <NumberInput aria-label={labels.x} prefix='X' value={box.x} onValueChange={(x) => onBoxChange({...box, x})} />
      <NumberInput aria-label={labels.y} prefix='Y' value={box.y} onValueChange={(y) => onBoxChange({...box, y})} />
      <NumberInput aria-label={labels.width} prefix='W' value={box.width} min={minWidth} max={maxWidth}
        onValueChange={setWidth} />
      <NumberInput aria-label={labels.height} prefix='H' value={box.height} min={Math.ceil(minWidth * ratio)}
        max={Math.floor(maxWidth * ratio)} onValueChange={setHeight} />
      {!free && (
        <div className={classes.wide}>
          <NumberInput aria-label={labels.scale ?? ''} suffix='%' value={box.width * percent}
            min={Math.ceil(minWidth * percent)} max={Math.floor(maxWidth * percent)}
            onValueChange={(scale) => setWidth(scale / percent)} />
        </div>
      )}
      {presets.map(({label, icon, width}) => (
        <Button key={label} variant='secondary' disabled={!width || Math.abs(box.width - width) < 0.5}
          onClick={() => width && setWidth(width)}>
          {icon}{label}
        </Button>
      ))}
    </div>
  )
}
