import {useState} from 'react'
import {IconLayoutAlignCenter, IconLayoutAlignLeft, IconLayoutAlignRight} from '@tabler/icons-react'
import preview from '../../../.storybook/preview'
import {Figui3, References, type Scheme} from '../../../.storybook/references'
import {SegmentedControl} from './segmented-control'

type Edge = 'start' | 'center' | 'end'

function Example({icons = true, disabled = false}: {icons?: boolean, disabled?: boolean}) {
  const [value, setValue] = useState<Edge>('start')
  return (
    <div style={{width: 160}}>
      <SegmentedControl<Edge> aria-label='Align' value={value} onValueChange={setValue} disabled={disabled} segments={[
        {value: 'start', label: 'Start', icon: icons && <IconLayoutAlignLeft />}
        , {value: 'center', label: 'Center', icon: icons && <IconLayoutAlignCenter />}
        , {value: 'end', label: 'End', icon: icons && <IconLayoutAlignRight />}
      ]} />
    </div>
  )
}

const meta = preview.meta({title: 'Primitives/SegmentedControl', component: Example, args: {icons: true, disabled: false}})

export const Playground = meta.story()

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'Mantine, with figui3\'s tokens', content: <><Example /><br /><Example icons={false} /></>}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 scheme={globals.scheme as Scheme} height={40} html={'<fig-segmented-control style="width:160px">' +
          '<fig-segment selected="true">Start</fig-segment><fig-segment>Center</fig-segment>' +
          '<fig-segment>End</fig-segment></fig-segmented-control>'} />
      }
    ]} />
  )
})
