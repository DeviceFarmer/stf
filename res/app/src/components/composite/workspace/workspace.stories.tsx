import {useState} from 'react'
import {IconDeviceMobile, IconHandFinger, IconHandStop, IconPointer} from '@tabler/icons-react'
import {CanvasProvider, ExampleCanvas, exampleFrames} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {References, Shot} from '../../../../.storybook/references'
import {Menu, MenuContent, MenuContextTrigger, MenuItem} from '@/components/ui/menu'
import {useCanvasView} from './canvas'
import {
  SidePanel
  , SidePanelContent
  , SidePanelHeader
  , sidePanelInset
  , SidePanelTrigger
  , useSidePanel
  , type SidePanelState
} from './side-panel'
import {Toolbar, ToolbarButton} from './toolbar'
import {useAltSwitch} from './use-alt-switch'
import {Workspace} from './workspace'

/** Scroll, zoom with Ctrl or Cmd, hold the middle button or Space to drag, or click the right one for the menu. */
function CanvasWithMenu({insets}: {insets?: {left: string, right: string}}) {
  const [dotGrid, setDotGrid] = useState(true)
  const view = useCanvasView()
  return (
    <Menu>
      <MenuContextTrigger>
        <ExampleCanvas frames={exampleFrames} dotGrid={dotGrid} {...(insets ? {insets} : {})} />
      </MenuContextTrigger>
      <MenuContent>
        <MenuItem onSelect={() => view.fit()}>Zoom to fit</MenuItem>
        <MenuItem onSelect={() => setDotGrid(!dotGrid)}>{dotGrid ? 'Hide dot grid' : 'Show dot grid'}</MenuItem>
      </MenuContent>
    </Menu>
  )
}

function Side({side, panel}: {side: 'left' | 'right', panel: SidePanelState}) {
  const {open, width, onWidthChange, toggled, toggle} = panel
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
  const left = useSidePanel()
  const right = useSidePanel()
  return (
    <div style={{height}}>
      <Workspace>
        <CanvasProvider>
          <CanvasWithMenu insets={{left: sidePanelInset(left), right: sidePanelInset(right)}} />
        </CanvasProvider>
        <Side side='left' panel={left} />
        <Side side='right' panel={right} />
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
  render: () => <div style={{height: '100vh'}}><Workspace><CanvasProvider><CanvasWithMenu /></CanvasProvider></Workspace></div>
})

function TouchExample() {
  const [touch, setTouch] = useState(true)
  const [held, setHeld] = useState(false)
  const [taken, setTaken] = useState(['pixel', 'tab'])
  const touching = touch !== held
  useAltSwitch({exclusive: touch, onChange: setHeld})
  return (
    <div style={{height: '100vh'}}>
      <Workspace>
        <CanvasProvider>
          <ExampleCanvas frames={exampleFrames.map((frame) => ({...frame, usable: taken.includes(frame.id)}))}
            touching={touching} onEnteredChange={(id) => (id ? setTaken([...taken, id]) : setTouch(false))} />
        </CanvasProvider>
        <Toolbar aria-label='Tools'>
          <ToolbarButton aria-label='Select' aria-pressed={!touching} onClick={() => setTouch(false)}>
            <IconPointer />
          </ToolbarButton>
          <ToolbarButton aria-label='Touch' aria-pressed={touching} onClick={() => setTouch(true)}>
            <IconHandFinger />
          </ToolbarButton>
        </Toolbar>
      </Workspace>
    </div>
  )
}

/**
 * The buttons in the frames work right away. The iPhone has to be taken first, by a press or by staying on it. Hold
 * Alt for the other tool.
 */
export const TouchTool = meta.story({render: () => <TouchExample />})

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
