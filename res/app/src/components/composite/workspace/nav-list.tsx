import {cloneElement, type ReactElement, type ReactNode} from 'react'
import '@/components/ui/tokens.css'
import classes from './nav-list.module.css'

/** The pages a side panel leads to. */
export function NavList({children, 'aria-label': label}: {children: ReactNode, 'aria-label': string}) {
  return <nav aria-label={label}><ul className={classes.root}>{children}</ul></nav>
}

export interface NavListItemProps {
  icon?: ReactNode
  active?: boolean

  /** A link. Its content becomes the label. */
  children: ReactElement<{className?: string, children?: ReactNode, 'aria-current'?: 'page'}>
}

export function NavListItem({icon, active = false, children}: NavListItemProps) {
  return (
    <li>
      {cloneElement(
        children
        , {className: classes.item!, ...(active ? {'aria-current': 'page' as const} : {})}
        , icon
        , <span className={classes.label}>{children.props.children}</span>
      )}
    </li>
  )
}
