import {useState} from 'react'
import preview from '../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../.storybook/references'
import {Tabs, TabsContent, TabsList, TabsTrigger} from './tabs'

function Example() {
  const [value, setValue] = useState('one')
  return (
    <Tabs value={value} onValueChange={setValue}>
      <TabsList aria-label='Example'>
        <TabsTrigger value='one'>First tab</TabsTrigger>
        <TabsTrigger value='two'>Second tab</TabsTrigger>
        <TabsTrigger value='three' disabled>Disabled tab</TabsTrigger>
      </TabsList>
      {['one', 'two', 'three'].map((tab) => <TabsContent key={tab} value={tab}><p>Content {tab}</p></TabsContent>)}
    </Tabs>
  )
}

const meta = preview.meta({title: 'Primitives/Tabs', component: Example, parameters: {controls: {disable: true}}})

export const Playground = meta.story()

const figui3Html = '<fig-tabs value="one"><fig-tab value="one" selected>First tab</fig-tab>' +
  '<fig-tab value="two">Second tab</fig-tab><fig-tab value="three" disabled>Disabled tab</fig-tab></fig-tabs>'

export const Compare = meta.story({
  render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'Mantine, with figui3\'s tokens', content: <div style={{padding: 12}}><Example /></div>}
      , {title: 'Figma UI3', from: 'Screenshot of the design file', content: <Shot src='tabs/figma.png' alt='Figma' />}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 html={figui3Html} scheme={globals.scheme as Scheme} height={60} />
      }
      , {
        title: 'Shadcn Designer'
        , from: 'Screenshots of its editor example'
        , content: ['light', 'dark'].map((mode) => (
          <Shot key={mode} src={`tabs/designer-${mode}.png`} alt={`Shadcn Designer, ${mode}`} />
        ))
      }
    ]} />
  )
})
