import {MantineProvider} from '@mantine/core'
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {Select} from './select'

const onValueChange = vi.fn()
const onReset = vi.fn()

beforeEach(() => {
  // jsdom has none, and Mantine scrolls to the chosen option
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  onValueChange.mockReset()
  onReset.mockReset()
  render(
    <MantineProvider env='test'>
      <Select label='Body' value='a' onValueChange={onValueChange} onReset={onReset} resetLabel='Reset'
        options={[{value: 'a', label: 'First'}, {value: 'b', label: 'Second'}]} />
    </MantineProvider>
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('opens a list to choose from', async() => {
  fireEvent.click(screen.getByLabelText<HTMLInputElement>('Body', {selector: 'input'}))
  fireEvent.click(await screen.findByRole('option', {name: 'Second'}))
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith('b')
})

it('resets without opening the list', () => {
  fireEvent.click(screen.getByRole('button', {name: 'Reset'}))
  expect(onReset).toHaveBeenCalledOnce()
  expect(screen.queryByRole('option')).toBeNull()
})

it('finds an option by a part of its name', async() => {
  cleanup()
  render(
    <MantineProvider env='test'>
      <Select label='City' value='oslo' onValueChange={onValueChange} searchable emptyLabel='Nothing found'
        options={[{value: 'oslo', label: 'Oslo', group: 'Europe'}, {value: 'seoul', label: 'Seoul', group: 'Asia'}]} />
    </MantineProvider>
  )
  const field = screen.getByLabelText<HTMLInputElement>('City', {selector: 'input'})
  act(() => field.focus())
  fireEvent.click(field)
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 'Oslo'.length])
  fireEvent.change(field, {target: {value: 'seo'}})
  expect(await screen.findByRole('option', {name: 'Seoul'})).toBeTruthy()
  expect(screen.queryByRole('option', {name: 'Oslo'})).toBeNull()
  fireEvent.change(field, {target: {value: 'x'}})
  expect(screen.getByText('Nothing found')).toBeTruthy()
})
