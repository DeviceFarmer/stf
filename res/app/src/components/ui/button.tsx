import {cloneElement, type ComponentProps, type ReactElement, type ReactNode} from 'react'
import {Button as MantineButton} from '@mantine/core'
import './tokens.css'
import classes from './button.module.css'

export type ButtonVariant = 'default' | 'secondary' | 'outline' | 'ghost' | 'link' | 'inverse' |
  'destructive' | 'destructive-outline'
export type ButtonSize = 'default' | 'lg' | 'icon' | 'icon-lg'

export interface ButtonProps extends Omit<ComponentProps<'button'>, 'color'> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean

  /** Renders the only child, such as a link, with the look of a button. */
  asChild?: boolean
}

// Mantine gives its root the type of a button, which means something else on a link.
const noType: object = {type: undefined}

export function Button({variant = 'default', size = 'default', disabled = false,
  loading = false, asChild = false, type = 'button', className, children, ...props}: ButtonProps) {
  const child = asChild ? children as ReactElement<{children?: ReactNode}> : null
  return (
    <MantineButton
      {...props}
      {...(child ? {renderRoot: (root: object) => cloneElement(child, {...root, ...noType})} : {type})}
      variant={`ui-${variant}`}
      mod={{size}}
      disabled={disabled}
      loading={loading}
      loaderProps={{size: 12, color: 'var(--button-color)'}}
      className={className ? `${classes.root} ${className}` : classes.root!}
      classNames={{label: classes.label!}}
    >
      {child ? child.props.children : children}
    </MantineButton>
  )
}
