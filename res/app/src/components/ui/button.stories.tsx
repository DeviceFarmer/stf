import {IconChevronDown, IconPlus, IconStar} from '@tabler/icons-react'
import preview from '../../../.storybook/preview'
import {Figui3, References, Shot, type Scheme} from '../../../.storybook/references'
import {Avatar} from './avatar'
import {Button, type ButtonVariant} from './button'

const variants: ButtonVariant[] = [
  'default', 'secondary', 'outline', 'ghost', 'link', 'inverse', 'destructive', 'destructive-outline'
]

const meta = preview.meta({
  title: 'Primitives/Button'
  , component: Button
  , args: {children: 'Button'}
  , argTypes: {
    variant: {control: 'select', options: variants}
    , size: {control: 'select', options: ['default', 'lg', 'icon', 'icon-lg']}
    , disabled: {control: 'boolean'}
    , loading: {control: 'boolean'}
  }
})

export const Playground = meta.story()

const row = {display: 'flex', alignItems: 'center', gap: 16, padding: '6px 12px'} as const
const name = {width: 130, fontSize: 11, opacity: 0.7} as const

function Ours() {
  return (
    <div style={{padding: '6px 0', background: 'var(--figma-color-bg)'}}>
      {variants.map((variant) => (
        <div key={variant} style={row}>
          <span style={name}>{variant}</span>
          <Button variant={variant}>Button</Button>
          <Button variant={variant}><IconStar />Button</Button>
          <Button variant={variant} size='icon' aria-label='Add'><IconPlus /></Button>
          <Button variant={variant} disabled>Button</Button>
          <Button variant={variant} loading>Button</Button>
        </div>
      ))}
      <div style={row}>
        <span style={name}>lg</span>
        <Button size='lg'>Button</Button>
        <Button size='lg' variant='outline'><IconStar />Button</Button>
        <Button size='icon-lg' variant='ghost' aria-label='Add'><IconPlus /></Button>
      </div>
      <div style={row}>
        <span style={name}>with a picture</span>
        <Button size='lg' variant='ghost'><Avatar name='Ada Lovelace' />Ada Lovelace<IconChevronDown /></Button>
        <Button size='lg' variant='outline'><Avatar name='Ada Lovelace' />Ada Lovelace<IconChevronDown /></Button>
      </div>
      <div style={row}>
        <span style={name}>pressed toggle</span>
        <Button variant='ghost' size='icon' aria-pressed aria-label='Star'><IconStar /></Button>
        <Button variant='ghost' aria-pressed><IconStar />Button</Button>
        <Button variant='ghost' aria-pressed disabled><IconStar />Button</Button>
      </div>
      <div style={row}>
        <span style={name}>asChild (a link)</span>
        <Button asChild variant='outline'><a href='#button'>Button</a></Button>
      </div>
    </div>
  )
}

// figui3 has no inverse button.
const figui3Variants: Array<[string, string]> = [
  ['default', 'primary'], ['secondary', 'input'], ['outline', 'secondary'], ['ghost', 'ghost'], ['link', 'link']
  , ['destructive', 'destructive'], ['destructive-outline', 'destructiveSecondary']
]
const figui3Html = figui3Variants.map(([ours, theirs]) => '<div style="display:flex;align-items:center;gap:16px;' +
  `padding:6px 0"><span style="width:130px">${ours}</span><fig-button variant="${theirs}">Button</fig-button>` +
  `<fig-button variant="${theirs}" disabled>Button</fig-button></div>`).join('')

const figma = ['primary', 'secondary', 'ghost', 'link', 'inverse', 'destructive', 'destructive-secondary']

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (_args, {globals}) => {
    const scheme = globals.scheme as Scheme
    return (
      <References sources={[
        {title: 'Ours', from: 'Mantine, with figui3\'s tokens and rules', content: <Ours />}
        , {
          title: 'figui3'
          , from: '@rogieking/figui3, live'
          , content: <Figui3 html={figui3Html} scheme={scheme} height={300} />
        }
        , {
          title: 'Figma UI3'
          , from: 'Screenshots of the Buttons page, light and dark, at 100%'
          , content: figma.map((shot) => <Shot key={shot} src={`button/figma-${shot}.png`} alt={`Figma, ${shot}`} />)
        }
        , {
          title: 'Shadcn Designer'
          , from: 'Screenshots of its header example, at 100%'
          , content: ['light', 'dark'].map((mode) => (
            <Shot key={mode} src={`button/designer-${mode}.png`} alt={`Shadcn Designer, ${mode}`} />
          ))
        }
      ]} />
    )
  }
})
