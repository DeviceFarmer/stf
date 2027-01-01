import {useState} from 'react'
import xor from 'lodash/xor'
import {IconDeviceMobile, IconEye, IconEyeOff, IconPlugX} from '@tabler/icons-react'
import preview from '../../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../../.storybook/references'
import {LayerList, LayerTool} from './layer-list'

const devices = [
  {id: 'one', label: 'Device 1', description: '192.0.2.1'}
  , {id: 'two', label: 'Device 2', description: '192.0.2.2'}
  , {id: 'three', label: 'Device 3 with a name too long for the panel', description: '192.0.2.3'}
  , {id: 'four', label: 'Device 4', description: undefined}
  , {id: 'five', label: 'Disconnected device', description: '192.0.2.5', inactive: true, badge: <IconPlugX />}
  , {id: 'six', label: 'Preparing device', description: '192.0.2.6', pending: true}
]

function Example() {
  const [order, setOrder] = useState(devices.map(({id}) => id))
  const [hidden, setHidden] = useState(['two'])
  const [selected, setSelected] = useState(['one'])
  const items = order.map((id) => {
    const device = devices.find((candidate) => candidate.id === id)!
    return {...device, icon: <IconDeviceMobile />, muted: hidden.includes(id)}
  })
  return (
    <div style={{width: 240, background: 'var(--figma-color-bg)'}}>
      <LayerList aria-label='Devices' items={items} selected={selected} onSelect={(id, additive) => setSelected(additive ? xor(selected, [id]) : [id])} onReorder={setOrder}
        tools={({id}) => (
          <LayerTool label={hidden.includes(id) ? 'Show' : 'Hide'} pinned={hidden.includes(id)}
            onClick={() => setHidden(xor(hidden, [id]))}>
            {hidden.includes(id) ? <IconEyeOff /> : <IconEye />}
          </LayerTool>
        )} />
    </div>
  )
}

const meta = preview.meta({title: 'Composites/LayerList', component: Example, parameters: {controls: {disable: true}}})

export const Playground = meta.story()

export const Compare = meta.story({
  render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'With figui3\'s tokens. Drag a row, or press Alt and an arrow key', content: <Example />}
      , {title: 'Figma, the design', from: 'Screenshot of the design file', content: <Shot src='layer-list/figma.png' alt='Figma' />}
      , {title: 'Figma UI3', from: 'Screenshot of its own Layers', content: <Shot src='layer-list/figma-layers.png' alt='Figma, Layers' />}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 scheme={globals.scheme as Scheme} height={110} html={'<div style="width:240px">' +
          '<fig-layer selected label="Device 1"></fig-layer><fig-layer label="Device 2"></fig-layer>' +
          '<fig-layer label="Device 3" visible="false"></fig-layer></div>'} />
      }
      , {
        title: 'Shadcn Designer'
        , from: 'Screenshots of its editor example'
        , content: ['light', 'dark'].map((mode) => (
          <Shot key={mode} src={`layer-list/designer-${mode}.png`} alt={`Shadcn Designer, ${mode}`} />
        ))
      }
    ]} />
  )
})
