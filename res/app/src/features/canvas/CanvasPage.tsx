import {useState, type ReactNode} from 'react'
import {Outlet} from 'react-router'
import {
  SidePanel
  , SidePanelContent
  , SidePanelHeader
  , SidePanelTrigger
  , useSidePanel
} from '@/components/composite/workspace/side-panel'
import {Toolbar} from '@/components/composite/workspace/toolbar'
import {Workspace, WorkspaceCanvas} from '@/components/composite/workspace/workspace'
import {Menu, MenuContent, MenuContextTrigger, MenuItem} from '@/components/ui/menu'
import {useTranslation} from '@/core/i18n'
import {CanvasMenu, CanvasSidebar} from './CanvasSidebar'
import {useCanvasDevices} from './use-canvas-devices'

const leftPanelWidth = 240
const origin = {x: 0, y: 0}

/** One side of the canvas: its panel, or a toolbar in the corner while that is closed. */
function CanvasSide({side, label, initialWidth, header, children}: {
  side: 'left' | 'right'
  label: string
  initialWidth?: number
  header?: ReactNode
  children: ReactNode
}) {
  const {t} = useTranslation()
  const {open, width, onWidthChange, toggled, toggle} = useSidePanel(initialWidth)
  const trigger = (
    <SidePanelTrigger side={side} open={open} label={open ? t('Close panel') : t('Open panel')}
      autoFocus={toggled} onClick={toggle} />
  )

  if (!open) {
    return <Toolbar position={`top-${side}`} aria-label={label}>{trigger}</Toolbar>
  }
  return (
    <SidePanel side={side} aria-label={label} resizeLabel={t('Resize panel')}
      width={width} onWidthChange={onWidthChange}>
      <SidePanelHeader>{header}{trigger}</SidePanelHeader>
      {children}
    </SidePanel>
  )
}

export default function CanvasPage() {
  const {t} = useTranslation()
  const {onShowAll, ...devices} = useCanvasDevices()
  const [pan, setPan] = useState(origin)
  const [dotGrid, setDotGrid] = useState(true)
  return (
    <Workspace>
      <Menu>
        <MenuContextTrigger>
          <WorkspaceCanvas pan={pan} onPanChange={setPan} dotGrid={dotGrid} />
        </MenuContextTrigger>
        <MenuContent>
          <MenuItem onSelect={() => setPan(origin)}>{t('Reset view')}</MenuItem>
          <MenuItem onSelect={() => setDotGrid(!dotGrid)}>
            {dotGrid ? t('Hide dot grid') : t('Show dot grid')}
          </MenuItem>
          <MenuItem disabled={!devices.hidden.length} onSelect={onShowAll}>{t('Show all devices')}</MenuItem>
        </MenuContent>
      </Menu>
      <CanvasSide side='left' label={t('Left panel')} initialWidth={leftPanelWidth} header={<CanvasMenu />}>
        <CanvasSidebar {...devices} />
      </CanvasSide>
      <CanvasSide side='right' label={t('Details')}><SidePanelContent /></CanvasSide>
      <Toolbar aria-label={t('Tools')} />
      <Outlet />
    </Workspace>
  )
}
