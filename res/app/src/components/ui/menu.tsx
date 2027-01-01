import type {ReactElement, ReactNode} from 'react'
import {Menu as MantineMenu, type MenuItemProps as MantineItemProps} from '@mantine/core'
import {IconCheck, IconChevronRight} from '@tabler/icons-react'
import './tokens.css'
import classes from './menu.module.css'

export interface MenuProps {
  children: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void

  /** Where the menu opens, seen from its trigger. */
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
}

export function Menu({children, open, onOpenChange, side = 'bottom', align = 'start'}: MenuProps) {
  return (
    <MantineMenu
      {...(open === undefined ? {} : {opened: open})}
      {...(onOpenChange ? {onChange: onOpenChange} : {})}
      position={`${side}-${align}`}
      offset={4}
      transitionProps={{duration: 0}}
      checkIcon={<IconCheck size={16} />}
      classNames={{
        dropdown: classes.content!
        , item: classes.item!
        , itemLabel: classes.itemLabel!
        , itemSection: classes.itemSection!
        , itemIndicator: classes.itemIndicator!
        , label: classes.label!
        , divider: classes.separator!
      }}
    >
      {children}
    </MantineMenu>
  )
}

/** Its only child opens the menu. */
export function MenuTrigger({children}: {children: ReactElement}) {
  return <MantineMenu.Target>{children}</MantineMenu.Target>
}

/** Its only child opens the menu at the pointer, with a right click or a long press. */
export function MenuContextTrigger({children}: {children: ReactElement}) {
  return <MantineMenu.ContextMenu>{children}</MantineMenu.ContextMenu>
}

export const MenuContent = MantineMenu.Dropdown
export const MenuLabel = MantineMenu.Label
export const MenuSeparator = MantineMenu.Divider

export interface MenuItemProps {
  children: ReactNode
  icon?: ReactNode

  /** The keys that do the same, as in `Shift+1`. The item only shows them. */
  shortcut?: string
  disabled?: boolean
  onSelect?: () => void
}

export function MenuItem({children, icon, shortcut, disabled = false, onSelect}: MenuItemProps) {
  return (
    <MantineMenu.Item leftSection={icon} disabled={disabled} {...(onSelect ? {onClick: onSelect} : {})}
      {...(shortcut ? {
        'aria-keyshortcuts': shortcut
        , rightSection: <span className={classes.shortcut} aria-hidden='true'>{shortcut}</span>
      } : {})}>
      {children}
    </MantineMenu.Item>
  )
}

/** A choice of one. The menu closes when it is made. */
export function MenuRadioGroup({value, onValueChange, children}: {
  value: string
  onValueChange: (value: string) => void
  children: ReactNode
}) {
  return <MantineMenu.RadioGroup value={value} onChange={onValueChange}>{children}</MantineMenu.RadioGroup>
}

export function MenuRadioItem({value, children}: {value: string, children: ReactNode}) {
  return <MantineMenu.RadioItem value={value} closeMenuOnClick>{children}</MantineMenu.RadioItem>
}

export function MenuSub({children}: {children: ReactNode}) {
  return <MantineMenu.Sub transitionProps={{duration: 0}}>{children}</MantineMenu.Sub>
}

export function MenuSubTrigger({children, icon}: {children: ReactNode, icon?: MantineItemProps['leftSection']}) {
  return (
    <MantineMenu.Sub.Target>
      <MantineMenu.Sub.Item leftSection={icon} rightSection={<IconChevronRight />}>
        {children}
      </MantineMenu.Sub.Item>
    </MantineMenu.Sub.Target>
  )
}

export const MenuSubContent = MantineMenu.Sub.Dropdown
