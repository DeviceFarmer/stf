import {CanvasProvider, ExampleCanvas, exampleFrames} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {References, Shot} from '../../../../.storybook/references'
import {Toolbar} from './toolbar'
import {Workspace} from './workspace'
import {ZoomMenu} from './zoom-menu'

const labels = {
  zoom: 'Zoom', zoomIn: 'Zoom in', zoomOut: 'Zoom out', fit: 'Zoom to fit', fitSelection: 'Zoom to selection'
}

function Example({height = '100vh'}: {height?: number | string}) {
  return (
    <div style={{height}}>
      <CanvasProvider>
        <Workspace>
          <ExampleCanvas frames={exampleFrames} />
          <Toolbar position='top-right' aria-label='View'><ZoomMenu selected={['tab']} labels={labels} /></Toolbar>
        </Workspace>
      </CanvasProvider>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/ZoomMenu'
  , component: Example
  , parameters: {layout: 'fullscreen', controls: {disable: true}}
})

export const Playground = meta.story()

export const Compare = meta.story({
  render: () => (
    <References sources={[
      {title: 'Ours', from: 'On our menu', content: <Example height={480} />}
      , {title: 'Figma UI3', from: 'Screenshot of the design file', content: <Shot src='workspace/figma.jpg' alt='Figma' />}
    ]} />
  )
})
