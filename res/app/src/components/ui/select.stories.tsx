import {useState} from 'react'
import {IconDeviceMobile, IconDeviceTablet, IconSparkles} from '@tabler/icons-react'
import preview from '../../../.storybook/preview'
import {Figui3, References, type Scheme} from '../../../.storybook/references'
import {Select} from './select'

const options = [
  {value: 'auto', label: 'Auto', icon: <IconSparkles />}
  , {value: 'phone', label: 'Phone', icon: <IconDeviceMobile />}
  , {value: 'tablet', label: 'Tablet', icon: <IconDeviceTablet />}
]

function Example({label = 'Device body', value: start = 'phone', disabled = false}: {
  label?: string
  value?: string
  disabled?: boolean
}) {
  const [value, setValue] = useState(start)
  return (
    <Select label={label} value={value} onValueChange={setValue} options={options} disabled={disabled}
      onReset={value === 'auto' ? undefined : () => setValue('auto')} resetLabel='Reset to auto' />
  )
}

const meta = preview.meta({
  title: 'Primitives/Select'
  , component: Example
  , args: {label: 'Device body', value: 'phone', disabled: false}
  , decorators: [(Story) => <div style={{width: 200, padding: 12, background: 'var(--figma-color-bg)'}}><Story /></div>]
})

/** Hover the field for the button that resets it. */
export const Playground = meta.story()

const cities = Object.entries({Asia: ['Karachi', 'Kyoto', 'Seoul'], Europe: ['Lisbon', 'Oslo', 'Paris', 'Rome']})
  .flatMap(([group, names]) => names.map((name) => ({value: name, label: name, group})))

function LongList() {
  const [value, setValue] = useState('Oslo')
  return <Select label='City' value={value} onValueChange={setValue} options={cities} searchable emptyLabel='Nothing found' />
}

/** Type in the field to search. */
export const Searchable = meta.story({parameters: {controls: {disable: true}}, render: () => <LongList />})

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , decorators: [(Story) => <div style={{width: '90vw'}}><Story /></div>]
  , render: (_args, {globals}) => (
    <References sources={[
      {
        title: 'Ours'
        , from: 'Mantine, with figui3\'s look'
        , content: (
          <div style={{display: 'grid', gap: 8, width: 200, padding: 12, background: 'var(--figma-color-bg)'}}>
            <Example value='auto' /><Example /><Example disabled />
          </div>
        )
      }
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 scheme={globals.scheme as Scheme} height={150} html={'<div style="display:grid;gap:8px;width:200px">' +
          '<fig-dropdown full><option>Auto</option><option>Phone</option></fig-dropdown>' +
          '<fig-dropdown full disabled><option>Phone</option></fig-dropdown></div>'} />
      }
    ]} />
  )
})
