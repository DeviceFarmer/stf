import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {Section} from './section'

const onLabelChange = vi.fn()

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  onLabelChange.mockReset()
  render(
    <MantineProvider>
      <Section label='Android' onLabelChange={onLabelChange} box={{x: 0, y: 0, width: 100, height: 100}}
        onResize={vi.fn()} />
    </MantineProvider>
  )
  fireEvent.doubleClick(screen.getByRole('button', {name: 'Android'}))
  fireEvent.change(screen.getByRole('textbox', {name: 'Android'}), {target: {value: ' Phones '}})
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('is renamed with a double click on its title', () => {
  fireEvent.keyDown(screen.getByRole('textbox'), {key: 'Enter'})
  expect(onLabelChange).toHaveBeenCalledExactlyOnceWith('Phones')
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('keeps its name with Escape', () => {
  fireEvent.keyDown(screen.getByRole('textbox'), {key: 'Escape'})
  expect(onLabelChange).not.toHaveBeenCalled()
  expect(screen.getByRole('button', {name: 'Android'})).toBeTruthy()
})
