import {useState} from 'react'
import {IconDimensions, IconRuler2} from '@tabler/icons-react'
import preview from '../../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../../.storybook/references'
import {BoxFields} from './box-fields'
import type {FrameBox} from './frame-box'
import {PanelSection} from './panel-section'

const labels = {x: 'X position', y: 'Y position', width: 'Width', height: 'Height', scale: 'Scale'}

function Example({originalWidth = 300, minWidth = 75, maxWidth = 1200}: {
  originalWidth?: number
  minWidth?: number
  maxWidth?: number
}) {
  const [box, setBox] = useState<FrameBox>({x: 320, y: 96, width: 360, height: 780})
  return (
    <div style={{width: 320, background: 'var(--figma-color-bg)', color: 'var(--figma-color-text)', fontSize: 11}}>
      <PanelSection title='Layout'>
        <BoxFields box={box} onBoxChange={setBox} originalWidth={originalWidth} minWidth={minWidth} maxWidth={maxWidth}
          presets={[
            {label: 'Real size', icon: <IconRuler2 />, width: originalWidth}
            , {label: 'Resolution', icon: <IconDimensions />, width: 3 * originalWidth}
          ]}
          labels={labels} />
      </PanelSection>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/BoxFields'
  , component: Example
  , args: {originalWidth: 300, minWidth: 75, maxWidth: 1200}
})

export const Playground = meta.story()

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'With figui3\'s tokens', content: <Example />}
      , {title: 'Figma UI3', from: 'Screenshot of the design file', content: <Shot src='side-panel/figma-right.png' alt='Figma' />}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 scheme={globals.scheme as Scheme} height={80} html={'<div style="width:200px">' +
          ['X 320', 'Y 96'].map((field) => field.split(' ')).map(([name, value]) => (
            `<fig-input-number value="${value}"><span slot="prepend">${name}</span></fig-input-number>`
          )).join(' ') + '</div>'} />
      }
    ]} />
  )
})
