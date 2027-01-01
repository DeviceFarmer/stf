import {useState} from 'react'
import {IconHelpCircle, IconMail, IconMoon} from '@tabler/icons-react'
import preview from '../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../.storybook/references'
import {Button} from './button'
import {
  Menu
  , MenuContent
  , MenuItem
  , MenuLabel
  , MenuRadioGroup
  , MenuRadioItem
  , MenuSeparator
  , MenuSub
  , MenuSubContent
  , MenuSubTrigger
  , MenuTrigger
  , type MenuProps
} from './menu'

function Example({icons = false, ...props}: Omit<MenuProps, 'children'> & {icons?: boolean}) {
  const [theme, setTheme] = useState('light')
  return (
    <Menu {...props}>
      <MenuTrigger><Button variant='outline'>Open the menu</Button></MenuTrigger>
      <MenuContent>
        <MenuLabel>Label</MenuLabel>
        <MenuSub>
          <MenuSubTrigger icon={icons && <IconMoon />}>Submenu</MenuSubTrigger>
          <MenuSubContent>
            <MenuRadioGroup value={theme} onValueChange={setTheme}>
              <MenuRadioItem value='light'>Light</MenuRadioItem>
              <MenuRadioItem value='dark'>Dark</MenuRadioItem>
            </MenuRadioGroup>
          </MenuSubContent>
        </MenuSub>
        <MenuSeparator />
        <MenuItem icon={icons && <IconHelpCircle />}>First item</MenuItem>
        <MenuItem icon={icons && <IconMail />} shortcut='Shift+2'>Second item</MenuItem>
        <MenuSeparator />
        <MenuItem disabled>Disabled item</MenuItem>
      </MenuContent>
    </Menu>
  )
}

const meta = preview.meta({
  title: 'Primitives/Menu'
  , component: Example
  , args: {side: 'bottom', align: 'start', icons: false}
  , argTypes: {
    side: {control: 'inline-radio', options: ['top', 'bottom']}
    , align: {control: 'inline-radio', options: ['start', 'end']}
    , icons: {control: 'boolean'}
  }
})

export const Playground = meta.story()

const figui3Html = '<fig-menu open><fig-button slot="trigger" variant="secondary">Open the menu</fig-button>' +
  '<fig-menu-item>First item</fig-menu-item><fig-menu-item>Second item</fig-menu-item><fig-separator></fig-separator>' +
  '<fig-menu-item disabled>Disabled item</fig-menu-item></fig-menu>'

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'Mantine, with figui3\'s tokens', content: <div style={{height: 260, padding: 12}}><Example open /></div>}
      , {title: 'Figma UI3', from: 'Screenshot of its main menu', content: <Shot src='menu/figma.png' alt='Figma' />}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live. Click to open'
        , content: <Figui3 html={figui3Html} scheme={globals.scheme as Scheme} height={200} />
      }
    ]} />
  )
})
