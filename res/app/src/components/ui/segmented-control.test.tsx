import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, expect, it, vi} from 'vitest'
import {SegmentedControl} from './segmented-control'

vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

afterEach(cleanup)

it('names a segment that only shows an icon', () => {
  const onValueChange = vi.fn()
  render(
    <MantineProvider>
      <SegmentedControl aria-label='Align' value='start' onValueChange={onValueChange}
        segments={[{value: 'start', label: 'Start', icon: <svg />}, {value: 'end', label: 'End', icon: <svg />}]} />
    </MantineProvider>
  )
  expect(screen.getByRole<HTMLInputElement>('radio', {name: 'Start'}).checked).toBe(true)
  fireEvent.click(screen.getByRole('radio', {name: 'End'}))
  expect(onValueChange).toHaveBeenCalledWith('end')
})
