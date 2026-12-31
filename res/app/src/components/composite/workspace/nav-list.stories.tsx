import {IconLayoutBoard, IconLayoutGrid, IconSettings} from '@tabler/icons-react'
import preview from '../../../../.storybook/preview'
import {References, Shot} from '../../../../.storybook/references'
import {NavList, NavListItem} from './nav-list'

function Example() {
  return (
    <div style={{width: 240, background: 'var(--figma-color-bg)'}}>
      <NavList aria-label='Pages'>
        <NavListItem icon={<IconLayoutBoard />} active><a href='#one'>The active page</a></NavListItem>
        <NavListItem icon={<IconLayoutGrid />}><a href='#two'>Another page</a></NavListItem>
        <NavListItem icon={<IconSettings />}><a href='#three'>A page with a name too long for the panel</a></NavListItem>
      </NavList>
    </div>
  )
}

const meta = preview.meta({title: 'Composites/NavList', component: Example, parameters: {controls: {disable: true}}})

export const Playground = meta.story()

// figui3 has nothing like it.
export const Compare = meta.story({
  render: () => (
    <References sources={[
      {title: 'Ours', from: 'With figui3\'s tokens', content: <Example />}
      , {title: 'Figma, the design', from: 'Screenshot of the design file', content: <Shot src='nav-list/figma.png' alt='Figma' />}
      , {title: 'Figma UI3', from: 'Screenshot of its own Pages', content: <Shot src='nav-list/figma-pages.png' alt='Figma, Pages' />}
    ]} />
  )
})
