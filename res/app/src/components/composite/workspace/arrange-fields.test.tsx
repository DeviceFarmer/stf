import {useState} from 'react'
import {MantineProvider} from '@mantine/core'
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, expect, it, vi} from 'vitest'
import {ArrangeFields, type ArrangeLabels} from './arrange-fields'
import {moveBox, type FrameBoxes} from './frame-box'

vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
})

const labels = Object.fromEntries(['left', 'center', 'right', 'top', 'middle', 'bottom', 'distributeAcross'
  , 'distributeDown', 'layout', 'free', 'row', 'column', 'grid', 'align', 'justify', 'start', 'end', 'between', 'gap'
  , 'columns', 'width', 'height'].map((name) => [name, name])) as unknown as ArrangeLabels
let boxes: FrameBoxes
let setBoxes: (boxes: FrameBoxes) => void

afterEach(cleanup)

function Example() {
  [boxes, setBoxes] = useState<FrameBoxes>({
    a: {x: 10, y: 20, width: 100, height: 200}
    , b: {x: 400, y: 60, width: 50, height: 100}
  })
  return <MantineProvider><ArrangeFields boxes={boxes} onBoxesChange={setBoxes} labels={labels} /></MantineProvider>
}

function setNumber(name: string, value: string) {
  const field = screen.getByRole('textbox', {name})
  fireEvent.change(field, {target: {value}})
  fireEvent.keyDown(field, {key: 'Enter'})
}

it('lines up frames', () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('button', {name: 'bottom'}))
  expect(boxes.b).toMatchObject({x: 400, y: 120})
  expect(screen.getByRole<HTMLButtonElement>('button', {name: 'distributeAcross'}).disabled).toBe(true)
})

it('lays them out in a row, and stays where they were moved to', () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('radio', {name: 'row'}))
  expect(boxes).toMatchObject({a: {x: 10, y: 20}, b: {x: 150, y: 20}})
  fireEvent.click(screen.getByRole('radio', {name: 'between'}))
  expect(boxes.b!.x).toBe(400)
  fireEvent.click(screen.getAllByRole('radio', {name: 'end'})[1]!)
  setNumber('gap', '10')
  expect(boxes).toMatchObject({a: {x: 290}, b: {x: 400}})
})

it('follows frames that were moved together', () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('radio', {name: 'column'}))
  expect(boxes).toMatchObject({a: {x: 10, y: 20}, b: {x: 10, y: 260}})
  const moved = Object.fromEntries(Object.entries(boxes).map(([id, box]) => [id, moveBox(box, 1000, 0)]))
  act(() => setBoxes(moved))
  setNumber('gap', '0')
  expect(boxes).toMatchObject({a: {x: 1010, y: 20}, b: {x: 1010, y: 220}})
})
