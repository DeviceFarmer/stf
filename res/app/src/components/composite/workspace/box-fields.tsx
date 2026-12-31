import {IconRestore} from '@tabler/icons-react'
import {Button} from '@/components/ui/button'
import {NumberInput} from '@/components/ui/number-input'
import {widthBox, type FrameBox} from './frame-box'
import classes from './box-fields.module.css'

export interface BoxFieldsProps {
  box: FrameBox
  onBoxChange: (box: FrameBox) => void

  /** The width at 100%, which is also what a reset goes back to. */
  originalWidth: number
  minWidth: number
  maxWidth: number
  labels: {x: string, y: string, width: string, height: string, scale: string, reset: string}
}

/** The place and the size of a frame. The size keeps its proportions. */
export function BoxFields({box, onBoxChange, originalWidth, minWidth, maxWidth, labels}: BoxFieldsProps) {
  const ratio = box.height / box.width
  const percent = 100 / originalWidth
  const setWidth = (width: number) => onBoxChange(widthBox(box, width))
  return (
    <div className={classes.root}>
      <NumberInput aria-label={labels.x} prefix='X' value={box.x} onValueChange={(x) => onBoxChange({...box, x})} />
      <NumberInput aria-label={labels.y} prefix='Y' value={box.y} onValueChange={(y) => onBoxChange({...box, y})} />
      <NumberInput aria-label={labels.width} prefix='W' value={box.width} min={minWidth} max={maxWidth}
        onValueChange={setWidth} />
      <NumberInput aria-label={labels.height} prefix='H' value={box.height} min={Math.ceil(minWidth * ratio)}
        max={Math.floor(maxWidth * ratio)} onValueChange={(height) => setWidth(height / ratio)} />
      <NumberInput aria-label={labels.scale} suffix='%' value={box.width * percent} min={Math.ceil(minWidth * percent)}
        max={Math.floor(maxWidth * percent)} onValueChange={(scale) => setWidth(scale / percent)} />
      <Button variant='secondary' disabled={Math.abs(box.width - originalWidth) < 0.5}
        onClick={() => setWidth(originalWidth)}>
        <IconRestore />{labels.reset}
      </Button>
    </div>
  )
}
