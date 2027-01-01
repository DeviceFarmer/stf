import {useViewport} from '@xyflow/react'
import {IconChevronDown} from '@tabler/icons-react'
import {Button} from '@/components/ui/button'
import {Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger} from '@/components/ui/menu'
import {useCanvasView} from './canvas'

const levels = [0.5, 1, 2]

export interface ZoomMenuProps {

  /** The frames to which "zoom to selection" goes. */
  selected?: string[]
  labels: {zoom: string, zoomIn: string, zoomOut: string, fit: string, fitSelection: string}
}

/** Shows how far the canvas is zoomed, and changes it. */
export function ZoomMenu({selected = [], labels}: ZoomMenuProps) {
  const {zoom} = useViewport()
  const view = useCanvasView()
  return (
    <Menu align='end'>
      <MenuTrigger>
        <Button variant='ghost' aria-label={labels.zoom}>{Math.round(zoom * 100)}%<IconChevronDown /></Button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={view.zoomIn}>{labels.zoomIn}</MenuItem>
        <MenuItem onSelect={view.zoomOut}>{labels.zoomOut}</MenuItem>
        <MenuItem onSelect={() => view.fit()}>{labels.fit}</MenuItem>
        <MenuItem disabled={!selected.length} onSelect={() => view.fit(selected)}>{labels.fitSelection}</MenuItem>
        <MenuSeparator />
        {levels.map((level) => (
          <MenuItem key={level} onSelect={() => view.zoomTo(level)}>{`${level * 100}%`}</MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}
