import {IconDeviceMobile, IconHandStop, IconPointer} from '@tabler/icons-react'
import {CanvasProvider, ExampleCanvas} from '../../../../.storybook/example-canvas'
import preview from '../../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../../.storybook/references'
import {Button} from '@/components/ui/button'
import {Toolbar, ToolbarButton, type ToolbarProps} from './toolbar'
import {Workspace} from './workspace'

const tools = (
  <>
    <ToolbarButton aria-label='Select' aria-pressed><IconPointer /></ToolbarButton>
    <ToolbarButton aria-label='Pan'><IconHandStop /></ToolbarButton>
    <ToolbarButton aria-label='Device'><IconDeviceMobile /></ToolbarButton>
  </>
)

function OnCanvas({height, ...props}: ToolbarProps & {height: number}) {
  return (
    <div style={{height}}>
      <Workspace><CanvasProvider><ExampleCanvas /></CanvasProvider><Toolbar aria-label='Tools' {...props} /></Workspace>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/Toolbar'
  , component: Toolbar
  , parameters: {layout: 'fullscreen'}
  , args: {position: 'bottom', children: tools}
  , argTypes: {
    position: {control: 'inline-radio', options: ['bottom', 'top-left', 'top-right']}
    , children: {table: {disable: true}}
  }
  , render: (args) => <OnCanvas {...args} height={400} />
})

export const Playground = meta.story()

export const Empty = meta.story({args: {children: null}})

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours, bottom', from: 'Mantine\'s Toolbar, with figui3\'s tokens', content: <OnCanvas height={120}>{tools}</OnCanvas>}
      , {
        title: 'Ours, corner pill'
        , from: 'The same component'
        , content: <OnCanvas height={120} position='top-right'><Button>Button</Button></OnCanvas>
      }
      , {title: 'Figma UI3', from: 'Screenshot of the design file', content: <Shot src='toolbar/figma.png' alt='Figma' />}
      , {
        title: 'Shadcn Designer'
        , from: 'Screenshots of its editor example'
        , content: ['light', 'dark'].map((mode) => (
          <Shot key={mode} src={`toolbar/designer-${mode}.png`} alt={`Shadcn Designer, ${mode}`} />
        ))
      }
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 scheme={globals.scheme as Scheme} height={90} html={'<fig-toolbelt style="width:auto">' +
          '<fig-button variant="ghost">One</fig-button><fig-button variant="ghost">Two</fig-button></fig-toolbelt>'} />
      }
    ]} />
  )
})
