import {CanvasProvider, ExampleCanvas, exampleFrames} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {References, Shot} from '../../../../.storybook/references'
import {Workspace} from './workspace'

interface CanvasProps {
  label?: string
  selected?: boolean
  minWidth?: number
  maxWidth?: number
}

function OneFrame({label = 'Pixel 9', selected = true, ...limits}: CanvasProps) {
  return (
    <div style={{height: '100vh'}}>
      <Workspace>
        <CanvasProvider>
          <ExampleCanvas key={String(selected)} frames={[{...exampleFrames[0]!, ...limits, label}]}
            initialSelected={selected ? ['pixel'] : []} />
        </CanvasProvider>
      </Workspace>
    </div>
  )
}

function Several({height = '100vh', selected}: {height?: number | string, selected: string[]}) {
  return (
    <div style={{height}}>
      <Workspace>
        <CanvasProvider><ExampleCanvas frames={exampleFrames} initialSelected={selected} /></CanvasProvider>
      </Workspace>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/Frame'
  , component: OneFrame
  , parameters: {layout: 'fullscreen'}
  , args: {label: 'Pixel 9', selected: true, minWidth: 80, maxWidth: 1000}
})

export const Playground = meta.story()

/**
 * Click, drag, resize from any side, hold Alt, use the arrow keys, double click and Escape. A moved frame lines up
 * with the others, and the canvas scrolls when it comes near an edge.
 */
export const OnCanvas = meta.story({
  parameters: {controls: {disable: true}}
  , render: () => <Several selected={['pixel']} />
})

/** Shift adds a frame to the selection, and so does a drag that starts next to the frames. */
export const Multiselect = meta.story({
  parameters: {controls: {disable: true}}
  , render: () => <Several selected={['pixel', 'tab']} />
})

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: () => (
    <References sources={[
      {title: 'Ours', from: 'On React Flow, with figui3\'s tokens', content: <Several height={520} selected={['pixel']} />}
      , {title: 'Figma UI3', from: 'Screenshot of a selected frame', content: <Shot src='workspace/figma.jpg' alt='Figma' />}
    ]} />
  )
})
