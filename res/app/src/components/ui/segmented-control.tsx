import type {ReactNode} from 'react'
import {SegmentedControl as MantineSegmentedControl, Tooltip, VisuallyHidden} from '@mantine/core'
import './tokens.css'
import classes from './segmented-control.module.css'

export interface Segment<Value extends string> {
  value: Value
  label: string

  /** Shown in place of the label, which then is a tooltip. */
  icon?: ReactNode
  disabled?: boolean
}

export interface SegmentedControlProps<Value extends string> {
  'aria-label': string
  value: Value
  onValueChange: (value: Value) => void
  segments: Segment<Value>[]
  disabled?: boolean
}

/** A choice of one among a few, all of them in view. */
export function SegmentedControl<Value extends string>({value, onValueChange, segments, disabled = false,
  'aria-label': label}: SegmentedControlProps<Value>) {
  return (
    <MantineSegmentedControl
      aria-label={label}
      fullWidth
      withItemsBorders={false}
      transitionDuration={0}
      value={value}
      onChange={(next) => onValueChange(next as Value)}
      disabled={disabled}
      data={segments.map((segment) => ({
        value: segment.value
        , disabled: segment.disabled ?? false
        , label: segment.icon ? (
          <Tooltip label={segment.label}>
            <span className={classes.icon}>{segment.icon}<VisuallyHidden>{segment.label}</VisuallyHidden></span>
          </Tooltip>
        ) : segment.label
      }))}
      classNames={{
        root: classes.root!, indicator: classes.indicator!, label: classes.label!, control: classes.control!
      }}
    />
  )
}
