import type {ComponentProps} from 'react'
import '@/components/ui/tokens.css'
import classes from './workspace.module.css'

function join(own: string | undefined, className: string | undefined): string {
  return className ? `${own} ${className}` : own!
}

/** The whole area. Its canvas fills it, and the panels and toolbars lie on top. */
export function Workspace({className, ...props}: ComponentProps<'div'>) {
  return <div {...props} className={join(classes.root, className)} />
}

/** Stays the same size when a panel opens, so what is on it doesn't move. */
export function WorkspaceCanvas({className, onPointerDown, ...props}: ComponentProps<'div'>) {
  return (
    <div
      tabIndex={-1}
      {...props}
      className={join(classes.canvas, className)}
      onPointerDown={(event) => {
        event.currentTarget.focus({preventScroll: true})
        onPointerDown?.(event)
      }}
    />
  )
}
