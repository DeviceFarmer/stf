import preview from '../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../.storybook/references'
import {Avatar} from './avatar'

const meta = preview.meta({
  title: 'Primitives/Avatar'
  , component: Avatar
  , args: {name: 'Ada Lovelace', size: 'default'}
  , argTypes: {size: {control: 'inline-radio', options: ['default', 'lg']}, src: {control: 'text'}}
})

export const Playground = meta.story()

const names = ['Administrator', 'Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Linus']

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => (
    <References sources={[
      {
        title: 'Ours'
        , from: 'Mantine\'s initials and colours'
        , content: (
          <div style={{display: 'flex', alignItems: 'center', gap: 8, padding: 12}}>
            {names.map((name) => <Avatar key={name} name={name} />)}
            {names.map((name) => <Avatar key={name} name={name} size='lg' />)}
          </div>
        )
      }
      , {title: 'Figma UI3', from: 'Screenshot of the design file', content: <Shot src='avatar/figma.png' alt='Figma' />}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 html='<fig-avatar name="Ada Lovelace"></fig-avatar>' scheme={globals.scheme as Scheme} height={50} />
      }
    ]} />
  )
})
