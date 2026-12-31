import {
  SidePanel
  , SidePanelContent
  , SidePanelHeader
  , SidePanelTrigger
  , useSidePanel
} from '@/components/composite/workspace/side-panel'
import {Toolbar} from '@/components/composite/workspace/toolbar'
import {Workspace, WorkspaceCanvas} from '@/components/composite/workspace/workspace'
import {useTranslation} from '@/core/i18n'

/** One side of the canvas: its panel, or a toolbar in the corner while that is closed. */
function CanvasSide({side, label}: {side: 'left' | 'right', label: string}) {
  const {t} = useTranslation()
  const {open, width, onWidthChange, toggled, toggle} = useSidePanel()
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
      <SidePanelHeader>{trigger}</SidePanelHeader>
      <SidePanelContent />
    </SidePanel>
  )
}

export default function CanvasPage() {
  const {t} = useTranslation()
  return (
    <Workspace>
      <WorkspaceCanvas />
      <CanvasSide side='left' label={t('Left panel')} />
      <CanvasSide side='right' label={t('Details')} />
      <Toolbar aria-label={t('Tools')} />
    </Workspace>
  )
}
