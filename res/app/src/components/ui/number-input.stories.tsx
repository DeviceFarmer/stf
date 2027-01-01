import {useState} from 'react'
import preview from '../../../.storybook/preview'
import {Figui3, References, type Scheme} from '../../../.storybook/references'
import {NumberInput, type NumberInputProps} from './number-input'

function Example({value: start = 320, ...props}: Partial<NumberInputProps>) {
  const [value, setValue] = useState(start)
  return <NumberInput aria-label='Value' {...props} value={value} onValueChange={setValue} />
}

function States() {
  return (
    <div style={{display: 'grid', gap: 8, width: 120, padding: 12, background: 'var(--figma-color-bg)'}}>
      <Example aria-label='X' prefix='X' />
      <Example aria-label='Scale' suffix='%' value={100} />
      <Example aria-label='Disabled' prefix='W' disabled />
    </div>
  )
}

const meta = preview.meta({
  title: 'Primitives/NumberInput'
  , component: Example
  , args: {value: 320, prefix: 'X', suffix: '', min: -1000, max: 1000, step: 1, disabled: false}
  , argTypes: {prefix: {control: 'text'}}
  , decorators: [(Story) => <div style={{width: 120, padding: 12}}><Story /></div>]
})

export const Playground = meta.story()

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , decorators: [(Story) => <div style={{width: '90vw'}}><Story /></div>]
  , render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'Mantine, with figui3\'s look', content: <States />}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 scheme={globals.scheme as Scheme} height={130} html={'<div style="display:grid;gap:8px;width:120px">' +
          '<fig-input-number full value="320"><span slot="prepend">X</span></fig-input-number>' +
          '<fig-input-number full value="100" units="%"></fig-input-number>' +
          '<fig-input-number full value="320" disabled><span slot="prepend">W</span></fig-input-number></div>'} />
      }
    ]} />
  )
})
