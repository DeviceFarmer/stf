import preview from '../../../../.storybook/preview'
import {colorLabel, libraryBodies, libraryBody} from '@/core/device-bodies/bodies'
import {bodyLayout} from '@/core/device-bodies/layout'
import {DeviceBody} from './device-body'

const screenHeight = 480

function Example({id, color, rotation, height = screenHeight}: {
  id: string
  color?: string
  rotation: number
  height?: number
}) {
  const body = libraryBody(id)!
  const ratio = height / Math.max(body.screen.width, body.screen.height)
  const layout = bodyLayout(body, {width: body.screen.width * ratio, height: body.screen.height * ratio}, rotation)
  return (
    <div style={{width: layout.width, height: layout.height}}>
      <DeviceBody body={body} layout={layout} color={color ?? null}>
        <div style={{height: '100%', background: 'linear-gradient(135deg, #0d99ff, #9747ff)'}} />
      </DeviceBody>
    </div>
  )
}

const meta = preview.meta({
  title: 'Composites/DeviceBody'
  , component: Example
  , args: {id: 'iPhone11', color: 'black', rotation: 0}
  , argTypes: {
    id: {control: 'select', options: libraryBodies.map(({id}) => id)}
    , color: {control: 'text'}
    , rotation: {control: 'inline-radio', options: [0, 90, 180, 270]}
    , height: {table: {disable: true}}
  }
})

export const Playground = meta.story()

const row = {display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 24} as const

export const Colors = meta.story({
  render: ({id}) => (
    <div style={row}>
      {libraryBody(id)!.colors.map(({name}) => (
        <figure key={name} style={{margin: 0}}>
          <Example id={id} color={name} rotation={0} height={240} />
          <figcaption>{colorLabel(name)}</figcaption>
        </figure>
      ))}
    </div>
  )
})

/** Every body of the library, to look over after an update. */
export const Library = meta.story({
  parameters: {controls: {include: ['rotation']}}
  , render: ({rotation}) => (
    <div style={row}>
      {libraryBodies.map(({id, label}) => (
        <figure key={id} style={{margin: 0}}>
          <Example id={id} rotation={rotation} height={200} />
          <figcaption>{label}</figcaption>
        </figure>
      ))}
    </div>
  )
})
