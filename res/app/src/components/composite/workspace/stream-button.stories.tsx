import {useState} from 'react'
import {CanvasProvider, ExampleCanvas} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {StreamButton} from './stream-button'
import {Toolbar} from './toolbar'
import {Workspace} from './workspace'
import {ZoomMenu} from './zoom-menu'

const labels = {streaming: 'Streaming', paused: 'Paused', pause: 'Pause all screens', play: 'Play all screens'}
const zoomLabels = {
  zoom: 'Zoom', zoomIn: 'Zoom in', zoomOut: 'Zoom out', fit: 'Zoom to fit', fitSelection: 'Zoom to selection'
}

function Example({streaming: initial, disabled = false}: {streaming: boolean, disabled?: boolean}) {
  const [streaming, setStreaming] = useState(initial)
  return <StreamButton streaming={streaming} onStreamingChange={setStreaming} disabled={disabled} labels={labels} />
}

const meta = preview.meta({
  title: 'Composites/StreamButton'
  , component: Example
  , args: {streaming: true, disabled: false}
})

export const Playground = meta.story()

export const States = meta.story({
  parameters: {controls: {disable: true}}
  , render: () => (
    <div style={{display: 'flex', gap: 16}}>
      <Example streaming />
      <Example streaming={false} />
      <Example streaming disabled />
    </div>
  )
})

export const InThePill = meta.story({
  parameters: {layout: 'fullscreen'}
  , render: (args) => (
    <div style={{height: 400}}>
      <CanvasProvider>
        <Workspace>
          <ExampleCanvas />
          <Toolbar position='top-right' aria-label='View'>
            <ZoomMenu labels={zoomLabels} />
            <Example {...args} />
          </Toolbar>
        </Workspace>
      </CanvasProvider>
    </div>
  )
})
