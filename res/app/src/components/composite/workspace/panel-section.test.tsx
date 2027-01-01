import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, expect, it} from 'vitest'
import {PanelSection} from './panel-section'

afterEach(cleanup)

it('closes and opens, and keeps its actions', () => {
  render(<PanelSection title='Devices' actions={<button type='button'>Add</button>}><a href='#one'>One</a></PanelSection>)
  const title = screen.getByRole('button', {name: 'Devices'})
  expect(screen.getByRole('link')).toBeTruthy()
  fireEvent.click(title)
  expect(title.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByRole('button', {name: 'Add'})).toBeTruthy()
  fireEvent.click(title)
  expect(screen.getByRole('link')).toBeTruthy()
})
