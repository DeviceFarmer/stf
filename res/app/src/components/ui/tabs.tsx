import type {ReactNode} from 'react'
import {Tabs as MantineTabs} from '@mantine/core'
import './tokens.css'
import classes from './tabs.module.css'

export interface TabsProps {
  value: string
  onValueChange: (value: string) => void
  children: ReactNode
}

export function Tabs({value, onValueChange, children}: TabsProps) {
  return (
    <MantineTabs value={value} onChange={(next) => next !== null && onValueChange(next)} variant='none'>
      {children}
    </MantineTabs>
  )
}

export function TabsList({children, 'aria-label': label}: {children: ReactNode, 'aria-label'?: string}) {
  return <MantineTabs.List className={classes.list!} {...(label ? {'aria-label': label} : {})}>{children}</MantineTabs.List>
}

export function TabsTrigger({value, disabled = false, children}: {
  value: string
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <MantineTabs.Tab value={value} disabled={disabled} className={classes.trigger!}
      classNames={{tabLabel: classes.triggerLabel!}}>
      {children}
    </MantineTabs.Tab>
  )
}

export function TabsContent({value, children}: {value: string, children: ReactNode}) {
  return <MantineTabs.Panel value={value}>{children}</MantineTabs.Panel>
}
