import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {BoxFields} from './box-fields'

const labels = {x: 'X', y: 'Y', width: 'Width', height: 'Height', scale: 'Scale', reset: 'Reset size'}
const box = {x: 10, y: 20, width: 200, height: 400}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderFields(width = box.width) {
  const onBoxChange = vi.fn()
  render(
    <MantineProvider>
      <BoxFields box={{...box, width, height: width * 2}} onBoxChange={onBoxChange} originalWidth={100}
        minWidth={50} maxWidth={400} labels={labels} />
    </MantineProvider>
  )
  return onBoxChange
}

it.each([['Width', '300'], ['Height', '600'], ['Scale', '300']])('keeps the proportions when %s changes', (name, value) => {
  const onBoxChange = renderFields()
  const field = screen.getByRole('textbox', {name})
  fireEvent.change(field, {target: {value}})
  fireEvent.keyDown(field, {key: 'Enter'})
  expect(onBoxChange).toHaveBeenLastCalledWith({x: 10, y: 20, width: 300, height: 600})
})

it('resets the size, and not the place', () => {
  const onBoxChange = renderFields()
  fireEvent.click(screen.getByRole('button', {name: 'Reset size'}))
  expect(onBoxChange).toHaveBeenLastCalledWith({x: 10, y: 20, width: 100, height: 200})
})

it('has nothing to reset at the original size', () => {
  renderFields(100)
  expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Reset size'}).disabled).toBe(true)
})
