import {useState} from 'react'
import {CanvasProvider, ExampleCanvas} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../../.storybook/references'
import {SidePanel, SidePanelContent, SidePanelFooter, SidePanelHeader, SidePanelTrigger} from './side-panel'
import {Workspace} from './workspace'

interface PanelProps {
  side?: 'left' | 'right'
  height?: number | string
}

function Panel({side = 'left', height = '100vh'}: PanelProps) {
  const [width, setWidth] = useState(320)
  return (
    <div style={{height}}>
      <Workspace>
        <CanvasProvider><ExampleCanvas /></CanvasProvider>
        <SidePanel side={side} aria-label='Panel' width={width} onWidthChange={setWidth}>
          <SidePanelHeader>Header<SidePanelTrigger side={side} open label='Close panel' /></SidePanelHeader>
          <SidePanelContent />
          <SidePanelFooter>Footer</SidePanelFooter>
        </SidePanel>
      </Workspace>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/SidePanel'
  , component: Panel
  , parameters: {layout: 'fullscreen'}
  , args: {side: 'left'}
  , argTypes: {side: {control: 'inline-radio', options: ['left', 'right']}, height: {table: {disable: true}}}
})

export const Playground = meta.story()

export const Trigger = meta.story({
  parameters: {controls: {disable: true}}
  , render: () => (
    <div style={{display: 'flex', gap: 16, padding: 16}}>
      {(['left', 'right'] as const).flatMap((side) => [true, false].map((open) => (
        <SidePanelTrigger key={`${side}-${open}`} side={side} open={open}
          label={`${open ? 'Close' : 'Open'} the ${side} panel`} />
      )))}
    </div>
  )
})

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours, left', from: 'Mantine, with figui3\'s tokens', content: <Panel height={400} />}
      , {title: 'Ours, right', from: 'Mantine, with figui3\'s tokens', content: <Panel side='right' height={400} />}
      , {
        title: 'Figma UI3'
        , from: 'Screenshots of the design file'
        , content: ['left', 'right'].map((side) => (
          <Shot key={side} src={`side-panel/figma-${side}.png`} alt={`Figma, ${side}`} />
        ))
      }
      , {
        title: 'Shadcn Designer'
        , from: 'Screenshots of its editor example'
        , content: ['light', 'dark'].map((mode) => (
          <Shot key={mode} src={`side-panel/designer-${mode}.png`} alt={`Shadcn Designer, ${mode}`} />
        ))
      }
      , {
        title: 'figui3, header'
        , from: '@rogieking/figui3, live. It has no side panel'
        , content: <Figui3 html='<fig-header><h3>Header</h3></fig-header>' scheme={globals.scheme as Scheme} height={80} />
      }
    ]} />
  )
})
