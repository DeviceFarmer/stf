import {useState, type KeyboardEvent, type ReactNode} from 'react'
import {NumberInput as MantineNumberInput} from '@mantine/core'
import './tokens.css'
import classes from './number-input.module.css'

export interface NumberInputProps {
  'aria-label': string
  value: number

  /** Called on Enter, on leaving the field and for every step, but not for every key. */
  onValueChange: (value: number) => void

  /** A letter or an icon before the number. */
  prefix?: ReactNode

  /** A unit after the number, such as %. */
  suffix?: string
  min?: number
  max?: number
  step?: number
  disabled?: boolean
}

const bigStep = 10

/** A field for a whole number. The up and down arrows change it, with Shift by ten times as much. */
export function NumberInput({value, onValueChange, prefix, suffix, min = -Infinity, max = Infinity, step = 1,
  ...props}: NumberInputProps) {
  // What is being typed, until it is committed
  const [draft, setDraft] = useState<string | number | null>(null)
  const shown = draft ?? Math.round(value)

  function commit(next: string | number | null) {
    setDraft(null)
    const number = next === '' || next === null ? NaN : Number(next)
    const clamped = Math.min(max, Math.max(min, Math.round(number)))
    if (Number.isFinite(clamped) && clamped !== Math.round(value)) {
      onValueChange(clamped)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const direction = {ArrowUp: 1, ArrowDown: -1}[event.key]
    if (direction) {
      event.preventDefault()
      commit((Number(shown) || 0) + direction * step * (event.shiftKey ? bigStep : 1))
    }
    else if (event.key === 'Enter') {
      commit(draft)
    }
    else if (event.key === 'Escape' && draft !== null) {
      event.stopPropagation()
      setDraft(null)
    }
  }

  return (
    <MantineNumberInput
      {...props}
      value={shown}
      onChange={setDraft}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => commit(draft)}
      onKeyDown={onKeyDown}
      withKeyboardEvents={false}
      allowDecimal={false}
      allowNegative={min < 0}
      clampBehavior='none'
      hideControls
      leftSection={prefix}
      {...(suffix ? {suffix} : {})}
      classNames={{root: classes.root!, input: classes.input!, section: classes.section!}}
    />
  )
}
