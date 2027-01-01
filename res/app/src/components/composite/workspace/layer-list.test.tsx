import {useState} from 'react'
import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {LayerList} from './layer-list'

const rowHeight = 40

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn()}))

  // jsdom has no layout: every row is 40px high, one below the other
  vi.spyOn(HTMLLIElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
    return new DOMRect(0, Array.from(this.parentElement!.children).indexOf(this) * rowHeight, 240, rowHeight)
  })
  HTMLLIElement.prototype.setPointerCapture = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function List({onSelect}: {onSelect: (id: string) => void}) {
  const [order, setOrder] = useState(['a', 'b', 'c'])
  return (
    <LayerList aria-label='Devices' items={order.map((id) => ({id, label: id}))}
      onSelect={onSelect} onReorder={setOrder} />
  )
}

function renderList() {
  const onSelect = vi.fn()
  render(<MantineProvider><List onSelect={onSelect} /></MantineProvider>)
  return onSelect
}

function order(): Array<string | null> {
  return screen.getAllByRole('listitem').map((row) => row.textContent)
}

it('drags a row to a new place, without selecting it', () => {
  const onSelect = renderList()
  const [first] = screen.getAllByRole('listitem')
  fireEvent.pointerDown(first!, {button: 0, clientY: 20})
  fireEvent.pointerMove(first!, {clientY: 75})
  fireEvent.pointerUp(first!)
  fireEvent.click(screen.getByRole('button', {name: 'a'}))
  expect(order()).toEqual(['b', 'a', 'c'])
  expect(onSelect).not.toHaveBeenCalled()
})

it('selects on a click that barely moves', () => {
  const onSelect = renderList()
  const row = screen.getAllByRole('listitem')[1]!
  fireEvent.pointerDown(row, {button: 0, clientY: 60})
  fireEvent.pointerMove(row, {clientY: 62})
  fireEvent.pointerUp(row)
  fireEvent.click(screen.getByRole('button', {name: 'b'}))
  expect(order()).toEqual(['a', 'b', 'c'])
  expect(onSelect).toHaveBeenCalledWith('b', false)
  fireEvent.click(screen.getByRole('button', {name: 'c'}), {shiftKey: true})
  expect(onSelect).toHaveBeenLastCalledWith('c', true)
})

it('moves the focus with the arrow keys, and the row with Alt', () => {
  renderList()
  const row = screen.getByRole('button', {name: 'a'})
  row.focus()
  fireEvent.keyDown(row, {key: 'ArrowDown', altKey: true})
  expect(order()).toEqual(['b', 'a', 'c'])
  expect(document.activeElement?.textContent).toBe('a')
  fireEvent.keyDown(document.activeElement!, {key: 'ArrowDown'})
  expect(document.activeElement?.textContent).toBe('c')
})
