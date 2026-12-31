import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import CanvasPage from './CanvasPage'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('innerWidth', 1280)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPage() {
  render(<MantineProvider><CanvasPage /></MantineProvider>)
}

it('shows the top right pill only while the details panel is closed', () => {
  renderPage()
  expect(screen.queryByRole('toolbar', {name: 'Details'})).toBeNull()

  const details = screen.getByRole('complementary', {name: 'Details'})
  fireEvent.click(details.querySelector('button')!)
  expect(screen.queryByRole('complementary', {name: 'Details'})).toBeNull()
  expect(screen.getByRole('complementary', {name: 'Left panel'})).toBeTruthy()

  // The focus follows the button that was used
  const open = screen.getByRole('toolbar', {name: 'Details'}).querySelector('button')!
  expect(document.activeElement).toBe(open)
  fireEvent.click(open)
  expect(screen.queryByRole('toolbar', {name: 'Details'})).toBeNull()
  expect(screen.getByRole('complementary', {name: 'Details'})).toBeTruthy()
})

it('starts with the panels closed on a narrow window', () => {
  vi.stubGlobal('innerWidth', 400)
  renderPage()
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.getAllByRole('toolbar')).toHaveLength(3)
})
