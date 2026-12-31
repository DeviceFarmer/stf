import {useState} from 'react'
import {IconDeviceMobile, IconHandStop, IconPointer} from '@tabler/icons-react'
import preview from '../../../../.storybook/preview'
import {References, Shot} from '../../../../.storybook/references'
import {Menu, MenuContent, MenuContextTrigger, MenuItem} from '@/components/ui/menu'
import {SidePanel, SidePanelContent, SidePanelHeader, SidePanelTrigger, useSidePanel} from './side-panel'
import {Toolbar, ToolbarButton} from './toolbar'
import {Workspace, WorkspaceCanvas} from './workspace'

const origin = {x: 0, y: 0}

/** Hold the middle button to pan, or click the right one for the menu. */
function PannableCanvas() {
  const [pan, setPan] = useState(origin)
  const [dotGrid, setDotGrid] = useState(true)
  return (
    <Menu>
      <MenuContextTrigger>
        <WorkspaceCanvas pan={pan} onPanChange={setPan} dotGrid={dotGrid}>
          <div style={{position: 'absolute', top: 160, left: 400, width: 'max-content'}}>Something on the canvas</div>
        </WorkspaceCanvas>
      </MenuContextTrigger>
      <MenuContent>
        <MenuItem onSelect={() => setPan(origin)}>Reset view</MenuItem>
        <MenuItem onSelect={() => setDotGrid(!dotGrid)}>{dotGrid ? 'Hide dot grid' : 'Show dot grid'}</MenuItem>
      </MenuContent>
    </Menu>
  )
}

function Side({side}: {side: 'left' | 'right'}) {
  const {open, width, onWidthChange, toggled, toggle} = useSidePanel()
  const trigger = (
    <SidePanelTrigger side={side} open={open} label={open ? 'Close panel' : 'Open panel'}
      autoFocus={toggled} onClick={toggle} />
  )
  return open ? (
    <SidePanel side={side} aria-label={side} width={width} onWidthChange={onWidthChange}>
      <SidePanelHeader>{trigger}</SidePanelHeader>
      <SidePanelContent />
    </SidePanel>
  ) : <Toolbar position={`top-${side}`} aria-label={side}>{trigger}</Toolbar>
}

function Layout({height = '100vh'}: {height?: number | string}) {
  return (
    <div style={{height}}>
      <Workspace>
        <PannableCanvas />
        <Side side='left' />
        <Side side='right' />
        <Toolbar aria-label='Tools'>
          <ToolbarButton aria-label='Select' aria-pressed><IconPointer /></ToolbarButton>
          <ToolbarButton aria-label='Pan'><IconHandStop /></ToolbarButton>
          <ToolbarButton aria-label='Device'><IconDeviceMobile /></ToolbarButton>
        </Toolbar>
      </Workspace>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/Workspace'
  , component: Workspace
  , parameters: {layout: 'fullscreen', controls: {disable: true}}
})

export const Canvas = meta.story({
  render: () => <div style={{height: '100vh'}}><Workspace><PannableCanvas /></Workspace></div>
})

export const WithPanelsAndToolbar = meta.story({render: () => <Layout />})

export const Compare = meta.story({
  render: () => (
    <References sources={[
      {title: 'Ours', from: 'Mantine, with figui3\'s tokens', content: <Layout height={480} />}
      , {
        title: 'Figma UI3'
        , from: 'Screenshot of the design file'
        , content: <Shot src='workspace/figma.jpg' alt='Figma' />
      }
      , {
        title: 'Shadcn Designer'
        , from: 'Screenshots of its editor example'
        , content: ['light', 'dark'].map((mode) => (
          <Shot key={mode} src={`workspace/designer-${mode}.jpg`} alt={`Shadcn Designer, ${mode}`} />
        ))
      }
    ]} />
  )
})
