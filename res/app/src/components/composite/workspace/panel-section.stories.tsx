import {IconPlus} from '@tabler/icons-react'
import {Button} from '@/components/ui/button'
import preview from '../../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../../.storybook/references'
import {PanelSection, type PanelSectionProps} from './panel-section'

function Example(props: Partial<PanelSectionProps>) {
  const add = <Button variant='ghost' size='icon' aria-label='Add'><IconPlus /></Button>
  return (
    <div style={{width: 240, background: 'var(--figma-color-bg)', color: 'var(--figma-color-text)', fontSize: 11}}>
      <PanelSection title='First section' {...props}><div style={{paddingInline: 16}}>Content</div></PanelSection>
      <PanelSection title='With an action' actions={add}><div style={{paddingInline: 16}}>Content</div></PanelSection>
      <PanelSection title='Closed' defaultOpen={false}>Content</PanelSection>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/PanelSection'
  , component: Example
  , args: {title: 'First section'}
  , argTypes: {title: {control: 'text'}}
})

export const Playground = meta.story()

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'With figui3\'s tokens', content: <Example />}
      , {title: 'Figma UI3', from: 'Screenshot of the design file', content: <Shot src='panel-section/figma.png' alt='Figma' />}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 scheme={globals.scheme as Scheme} height={140} html={'<div style="width:240px">' +
          '<fig-group name="First section" collapsible open><p>Content</p></fig-group>' +
          '<fig-group name="Closed" collapsible><p>Content</p></fig-group></div>'} />
      }
    ]} />
  )
})
