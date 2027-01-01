import {useState} from 'react'
import {IconPointer, IconSection} from '@tabler/icons-react'
import {CanvasProvider, ExampleCanvas, exampleFrames} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {References, Shot} from '../../../../.storybook/references'
import {moveBox} from './frame-box'
import {Toolbar, ToolbarButton} from './toolbar'
import {Workspace} from './workspace'

const sections = [{id: 'android', label: 'Android', box: {x: 30, y: 60, width: 730, height: 500}}]

const frames = exampleFrames.map((frame) => ({...frame, box: moveBox(frame.box, 0, 60)}))

function Example({label = 'Android', selected = true, height = '100vh'}: {
  label?: string
  selected?: boolean
  height?: number | string
}) {
  const [drawing, setDrawing] = useState(false)
  return (
    <div style={{height}}>
      <Workspace>
        <CanvasProvider>
          <ExampleCanvas key={`${label}${selected}`} frames={frames} sections={[{...sections[0]!, label}]}
            initialSelected={selected ? ['android'] : []} drawing={drawing} onDraw={() => setDrawing(false)} />
        </CanvasProvider>
        <Toolbar aria-label='Tools'>
          <ToolbarButton aria-label='Select' aria-pressed={!drawing} onClick={() => setDrawing(false)}>
            <IconPointer />
          </ToolbarButton>
          <ToolbarButton aria-label='Section' aria-pressed={drawing} onClick={() => setDrawing(true)}>
            <IconSection />
          </ToolbarButton>
        </Toolbar>
      </Workspace>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/Section'
  , component: Example
  , parameters: {layout: 'fullscreen'}
  , args: {label: 'Android', selected: true}
  , argTypes: {height: {control: false}}
})

/**
 * Move it by its title, drop a frame in it, double click the title to rename it, or draw another one.
 * A double click in it opens it, so that a drag selects what is in it. Escape goes back.
 */
export const Playground = meta.story()

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: () => (
    <References sources={[
      {title: 'Ours', from: 'On React Flow, with figui3\'s tokens', content: <Example height={560} />}
      , {title: 'Figma UI3', from: 'Screenshot of its canvas', content: <Shot src='workspace/figma.jpg' alt='Figma' />}
    ]} />
  )
})
