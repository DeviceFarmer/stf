import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {Toolbar, ToolbarButton} from './toolbar'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('moves between its buttons with the arrow keys', () => {
  render(
    <MantineProvider>
      <Toolbar aria-label='Tools'><ToolbarButton>One</ToolbarButton><ToolbarButton>Two</ToolbarButton></Toolbar>
    </MantineProvider>
  )
  const one = screen.getByRole('button', {name: 'One'})
  one.focus()
  fireEvent.keyDown(one, {key: 'ArrowRight'})
  expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Two'}))
})
