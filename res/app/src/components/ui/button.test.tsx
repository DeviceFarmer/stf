import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {Button, type ButtonProps} from './button'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderButton(props: ButtonProps) {
  render(<MantineProvider><Button {...props} /></MantineProvider>)
}

it.each(['default', 'outline'] as const)('keeps Mantine\'s colours of its own %s variant out', (variant) => {
  renderButton({variant, children: 'Save'})
  expect(screen.getByRole('button', {name: 'Save'}).getAttribute('style') ?? '').not.toContain('--button-bg')
})

it('does not submit a form unless asked to', () => {
  renderButton({children: 'Save'})
  expect(screen.getByRole('button').getAttribute('type')).toBe('button')
})

it('ignores clicks while it is loading', () => {
  const onClick = vi.fn()
  renderButton({loading: true, onClick, children: 'Save'})
  fireEvent.click(screen.getByRole('button'))
  expect(onClick).not.toHaveBeenCalled()
})

it('renders its child as the button with asChild', () => {
  renderButton({asChild: true, children: <a href='/help'>Help</a>})
  const link = screen.getByRole('link', {name: 'Help'})
  expect(link.getAttribute('href')).toBe('/help')
  expect(link.getAttribute('data-variant')).toBe('ui-default')
  expect(screen.queryByRole('button')).toBeNull()
})
