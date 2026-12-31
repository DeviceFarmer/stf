import type {ComponentProps} from 'react'
import '@/components/ui/tokens.css'
import classes from './workspace.module.css'

/** The whole area. Its canvas fills what the panels leave, and the toolbars lie on top. */
export function Workspace({className, ...props}: ComponentProps<'div'>) {
  return <div {...props} className={className ? `${classes.root} ${className}` : classes.root} />
}
