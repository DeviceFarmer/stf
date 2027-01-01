import {useState} from 'react'
import preview from '../../../../.storybook/preview'
import {colorLabel, libraryBodies, libraryBody, type ButtonKind} from '@/core/device-bodies/bodies'
import {bodyLayout} from '@/core/device-bodies/layout'
import {DeviceBody} from './device-body'
import {DeviceButtons, type DeviceButtonAction} from './device-buttons'

const withButtons = libraryBodies.filter(({buttons}) => buttons)

function Example({id, rotation, height = 560}: {id: string, rotation: number, height?: number}) {
  const [held, setHeld] = useState<string | null>(null)
  const body = libraryBody(id)!
  const ratio = height / Math.max(body.screen.width, body.screen.height)
  const layout = bodyLayout(body, {width: body.screen.width * ratio, height: body.screen.height * ratio}, rotation)
  const actions = Object.fromEntries((body.buttons ?? []).map(({kind}): [ButtonKind, DeviceButtonAction] => {
    const label = colorLabel(kind)
    return [kind, {label, onDown: () => setHeld(label), onUp: () => setHeld(null)}]
  }))
  return (
    <div style={{position: 'relative', width: layout.width, height: layout.height}}>
      <DeviceBody body={body} layout={layout}>
        <div style={{
          display: 'grid', placeItems: 'center', height: '100%', color: '#fff'
          , background: 'linear-gradient(135deg, #0d99ff, #9747ff)'
        }}>
          {held}
        </div>
      </DeviceBody>
      <DeviceButtons body={body} layout={layout} actions={actions} />
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/DeviceButtons'
  , component: Example
  , args: {id: 'galaxyS5', rotation: 0}
  , argTypes: {
    id: {control: 'select', options: withButtons.map(({id}) => id)}
    , rotation: {control: 'inline-radio', options: [0, 90, 180, 270]}
    , height: {table: {disable: true}}
  }
})

/** The screen shows the button that is held down. */
export const Playground = meta.story()

/** Every body with buttons, to look over after an update. The areas are shown without a pointer on them. */
export const Library = meta.story({
  parameters: {controls: {include: ['rotation']}}
  , render: ({rotation}) => (
    <div style={{display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 32}}>
      <style>{'[data-device-buttons] button::after { opacity: 0.6 }'}</style>
      {withButtons.map(({id, label}) => (
        <figure key={id} style={{margin: 0}}>
          <Example id={id} rotation={rotation} height={320} />
          <figcaption>{label}</figcaption>
        </figure>
      ))}
    </div>
  )
})
