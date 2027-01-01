import type {ReactNode, SyntheticEvent} from 'react'
import groupBy from 'lodash/groupBy'
import {Select as MantineSelect, Tooltip} from '@mantine/core'
import {IconArrowBackUp, IconCheck, IconChevronDown} from '@tabler/icons-react'
import './tokens.css'
import classes from './select.module.css'

export interface SelectOption {
  value: string
  label: string
  icon?: ReactNode

  /** Options of the same group are listed together, below its name. */
  group?: string
}

export interface SelectProps {

  /** Shown above the field. */
  label: string
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  disabled?: boolean

  /** Adds a small button that shows on hover and focus, such as one that goes back to the default. */
  onReset?: (() => void) | undefined
  resetLabel?: string

  /** For long lists: typing in the field narrows the list down. */
  searchable?: boolean

  /** What the list says when the search finds nothing. */
  emptyLabel?: string
}

/** The options as Mantine takes them, with the ones without a group first. */
function toData(options: SelectOption[]) {
  const items = (list: SelectOption[]) => list.map(({value, label}) => ({value, label}))
  const {'': single = [], ...groups} = groupBy(options, ({group = ''}) => group)
  return [...items(single), ...Object.entries(groups).map(([group, list]) => ({group, items: items(list)}))]
}

/** A field that opens a list to choose one from. */
export function Select({label, value, onValueChange, options, disabled = false, onReset, resetLabel = 'Reset',
  searchable = false, emptyLabel}: SelectProps) {
  // What is typed replaces the name of the current option
  const selectText = (event: SyntheticEvent<HTMLInputElement>) => {
    if (searchable) {
      event.currentTarget.select()
    }
  }
  const iconOf = (id: string) => options.find((option) => option.value === id)?.icon
  return (
    <MantineSelect
      label={label}
      value={value}
      onChange={(next) => next !== null && onValueChange(next)}
      data={toData(options)}
      searchable={searchable}
      onFocus={selectText}
      onClick={selectText}
      maxDropdownHeight={searchable ? 320 : 220}
      nothingFoundMessage={emptyLabel}
      allowDeselect={false}
      disabled={disabled}
      leftSection={iconOf(value)}
      rightSection={
        <>
          {onReset && !disabled && (
            <Tooltip label={resetLabel}>
              <button type='button' className={classes.reset} aria-label={resetLabel} onClick={onReset}>
                <IconArrowBackUp />
              </button>
            </Tooltip>
          )}
          <IconChevronDown />
        </>
      }
      renderOption={({option, checked}) => (
        <>
          <span className={classes.check}>{checked && <IconCheck />}</span>
          {iconOf(option.value)}
          {option.label}
        </>
      )}
      comboboxProps={{offset: 4, transitionProps: {duration: 0}}}
      classNames={{
        root: classes.root!
        , label: classes.label!
        , input: classes.input!
        , section: classes.section!
        , dropdown: classes.content!
        , options: classes.options!
        , option: classes.item!
        , group: classes.group!
        , groupLabel: classes.groupLabel!
        , empty: classes.empty!
      }}
    />
  )
}
