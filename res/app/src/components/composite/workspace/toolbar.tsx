import type {ComponentProps} from 'react'
import {Toolbar as MantineToolbar} from '@mantine/core'
import {Button, type ButtonProps} from '@/components/ui/button'
import '@/components/ui/tokens.css'
import classes from './toolbar.module.css'

export interface ToolbarProps extends Omit<ComponentProps<'div'>, 'color'> {

  /** The corners are for what stays reachable while the panel on that side is closed. */
  position?: 'bottom' | 'top-left' | 'top-right' | 'static'
  orientation?: 'horizontal' | 'vertical'
}

export function Toolbar({position = 'bottom', className, children, ...props}: ToolbarProps) {
  return (
    <MantineToolbar {...props} withBorder={false} mod={{position}}
      className={className ? `${classes.toolbar} ${className}` : classes.toolbar!}>
      {children}
    </MantineToolbar>
  )
}

export const ToolbarSeparator = MantineToolbar.Divider

/** A tool. Mantine moves between the marked elements with the arrow keys, and Tab stops at one of them. */
export function ToolbarButton(props: ButtonProps) {
  return <Button variant='ghost' size='icon-lg' {...props} data-toolbar-toggle />
}
