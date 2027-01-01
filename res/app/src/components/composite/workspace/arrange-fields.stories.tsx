import {useState} from 'react'
import preview from '../../../../.storybook/preview'
import {References, Shot} from '../../../../.storybook/references'
import {ArrangeFields} from './arrange-fields'
import type {FrameBoxes} from './frame-box'

const labels = {
  left: 'Align left', center: 'Align center', right: 'Align right'
  , top: 'Align top', middle: 'Align middle', bottom: 'Align bottom'
  , distributeAcross: 'Distribute horizontally', distributeDown: 'Distribute vertically'
  , layout: 'Auto layout', free: 'Free', row: 'Row', column: 'Column', grid: 'Grid'
  , align: 'Align', justify: 'Justify', start: 'Start', end: 'End', between: 'Space between'
  , gap: 'Gap', columns: 'Columns', width: 'Width', height: 'Height'
}

const start: FrameBoxes = {
  one: {x: 0, y: 30, width: 90, height: 180}
  , two: {x: 140, y: 0, width: 160, height: 100}
  , three: {x: 330, y: 60, width: 70, height: 140}
  , four: {x: 180, y: 230, width: 120, height: 80}
}

function Example() {
  const [boxes, setBoxes] = useState(start)
  return (
    <div style={{display: 'flex', gap: 32}}>
      <div style={{flexShrink: 0, width: 240, paddingTop: 8, background: 'var(--figma-color-bg)'}}>
        <ArrangeFields boxes={boxes} onBoxesChange={setBoxes} labels={labels} />
      </div>
      <div style={{position: 'relative', width: 560, height: 420}}>
        {Object.entries(boxes).map(([id, {x, y, width, height}]) => (
          <div key={id} style={{position: 'absolute', left: x, top: y, width, height, background: '#0d99ff'}} />
        ))}
      </div>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/ArrangeFields'
  , component: Example
  , parameters: {controls: {disable: true}}
})

export const Playground = meta.story()

export const Compare = meta.story({
  render: () => (
    <References sources={[
      {title: 'Ours', from: 'With figui3\'s tokens', content: <Example />}
      , {title: 'Figma UI3', from: 'Screenshot of its right panel', content: <Shot src='side-panel/figma-right.png' alt='Figma' />}
    ]} />
  )
})
