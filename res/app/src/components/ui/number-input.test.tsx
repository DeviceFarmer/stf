import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {NumberInput, type NumberInputProps} from './number-input'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderInput(props: Partial<NumberInputProps> = {}) {
  const onValueChange = vi.fn()
  render(<MantineProvider><NumberInput aria-label='X' value={50} onValueChange={onValueChange} {...props} /></MantineProvider>)
  return {input: screen.getByRole<HTMLInputElement>('textbox', {name: 'X'}), onValueChange}
}

it('reports what was typed only on Enter or on leaving the field', () => {
  const {input, onValueChange} = renderInput()
  fireEvent.change(input, {target: {value: '120'}})
  expect(onValueChange).not.toHaveBeenCalled()
  fireEvent.keyDown(input, {key: 'Enter'})
  expect(onValueChange).toHaveBeenLastCalledWith(120)
  fireEvent.change(input, {target: {value: '70'}})
  fireEvent.blur(input)
  expect(onValueChange).toHaveBeenLastCalledWith(70)
})

it('steps with the arrows, by ten with Shift, within its limits', () => {
  const {input, onValueChange} = renderInput({max: 55})
  fireEvent.keyDown(input, {key: 'ArrowDown'})
  expect(onValueChange).toHaveBeenLastCalledWith(49)
  fireEvent.keyDown(input, {key: 'ArrowDown', shiftKey: true})
  expect(onValueChange).toHaveBeenLastCalledWith(40)
  fireEvent.keyDown(input, {key: 'ArrowUp', shiftKey: true})
  expect(onValueChange).toHaveBeenLastCalledWith(55)
})

it('goes back to the value on Escape or when it is left empty', () => {
  const {input, onValueChange} = renderInput()
  fireEvent.change(input, {target: {value: '120'}})
  fireEvent.keyDown(input, {key: 'Escape'})
  expect(input.value).toBe('50')
  fireEvent.change(input, {target: {value: ''}})
  fireEvent.blur(input)
  expect(input.value).toBe('50')
  expect(onValueChange).not.toHaveBeenCalled()
})
