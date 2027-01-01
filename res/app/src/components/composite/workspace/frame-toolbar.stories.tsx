import {IconCamera, IconCircle, IconPower, IconRotate, IconSquare, IconTriangle, IconVolume, IconX} from '@tabler/icons-react'
import {CanvasProvider, ExampleCanvas, ExampleContent} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {FrameToolbar} from './frame-toolbar'
import {ToolbarButton, ToolbarSeparator} from './toolbar'
import {Workspace} from './workspace'

function Example({side}: {side: 'both' | 'bottom' | 'right'}) {
  return (
    <div style={{height: 640}}>
      <CanvasProvider>
        <Workspace>
          <ExampleCanvas initialSelected={['phone']} frames={[{
            id: 'phone'
            , label: 'Double click to use, Escape to leave'
            , box: {x: 280, y: 60, width: 230, height: 480}
            , content: (
              <>
                <ExampleContent />
                {side !== 'right' && (
                  <FrameToolbar side='bottom' aria-label='Navigation'>
                    <ToolbarButton aria-label='Back'><IconTriangle /></ToolbarButton>
                    <ToolbarButton aria-label='Home'><IconCircle /></ToolbarButton>
                    <ToolbarButton aria-label='Recents'><IconSquare /></ToolbarButton>
                  </FrameToolbar>
                )}
                {side !== 'bottom' && (
                  <FrameToolbar side='right' aria-label='Controls'>
                    <ToolbarButton aria-label='Power'><IconPower /></ToolbarButton>
                    <ToolbarButton aria-label='Volume'><IconVolume /></ToolbarButton>
                    <ToolbarSeparator />
                    <ToolbarButton aria-label='Rotate'><IconRotate /></ToolbarButton>
                    <ToolbarButton aria-label='Screenshot'><IconCamera /></ToolbarButton>
                    <ToolbarSeparator />
                    <ToolbarButton aria-label='Stop'><IconX /></ToolbarButton>
                  </FrameToolbar>
                )}
              </>
            )
          }]} />
        </Workspace>
      </CanvasProvider>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/FrameToolbar'
  , component: Example
  , parameters: {layout: 'fullscreen'}
  , args: {side: 'both'}
  , argTypes: {side: {control: 'inline-radio', options: ['both', 'bottom', 'right']}}
})

export const Playground = meta.story()
