import {useState} from 'react'
import {MantineProvider, Modal} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {Dialog} from './dialog'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Example() {
  const [open, setOpen] = useState(true)
  const [confirming, setConfirming] = useState(true)
  return (
    <MantineProvider env='test'>
      <Dialog open={open} onOpenChange={setOpen} title='Settings'><button type='button'>Inside</button></Dialog>
      <Modal opened={confirming} onClose={() => setConfirming(false)} title='Confirm'>
        <button type='button'>Yes</button>
      </Modal>
    </MantineProvider>
  )
}

it('closes one dialog at a time with Escape', () => {
  render(<Example />)
  const yes = screen.getByRole('button', {name: 'Yes'})
  yes.focus()
  fireEvent.keyDown(yes, {key: 'Escape'})
  expect(screen.queryByRole('dialog', {name: 'Confirm'})).toBeNull()
  expect(screen.getByRole('dialog', {name: 'Settings'})).toBeTruthy()

  const inside = screen.getByRole('button', {name: 'Inside'})
  inside.focus()
  fireEvent.keyDown(inside, {key: 'Escape'})
  expect(screen.queryByRole('dialog')).toBeNull()
})
