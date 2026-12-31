import {useState} from 'react'
import preview from '../../../.storybook/preview'
import {Figui3, References, type Scheme} from '../../../.storybook/references'
import {Button} from './button'
import {Dialog, type DialogProps} from './dialog'

function Example({title, size, children}: Omit<DialogProps, 'open' | 'onOpenChange'>) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant='outline' onClick={() => setOpen(true)}>Open the dialog</Button>
      <Dialog open={open} onOpenChange={setOpen} title={title} {...(size ? {size} : {})}>{children}</Dialog>
    </>
  )
}

const meta = preview.meta({
  title: 'Primitives/Dialog'
  , component: Example
  , args: {title: 'Title', size: 'default', children: 'Content'}
  , argTypes: {size: {control: 'inline-radio', options: ['default', 'page']}, children: {control: 'text'}}
})

export const Playground = meta.story()

export const Page = meta.story({args: {size: 'page', children: 'A whole page of STF goes here'}})

const figui3Html = '<dialog is="fig-dialog" title="Title" open style="position:static">' +
  '<fig-content>Content</fig-content></dialog>'

export const Compare = meta.story({
  parameters: {controls: {disable: true}}
  , render: (args, {globals}) => (
    <References sources={[
      {title: 'Ours', from: 'Mantine, with figui3\'s tokens. Click to open', content: <div style={{padding: 12}}><Example {...args} /></div>}
      , {
        title: 'figui3'
        , from: '@rogieking/figui3, live'
        , content: <Figui3 html={figui3Html} scheme={globals.scheme as Scheme} height={180} />
      }
    ]} />
  )
})
