import {useState} from 'react'
import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {CanvasProvider, WorkspaceCanvas, type CanvasSection} from './canvas'
import type {FrameBoxes} from './frame-box'

const start: FrameBoxes = {
  Phone: {x: 100, y: 50, width: 200, height: 400}
  , Tablet: {x: 600, y: 700, width: 300, height: 200}
}
const onEnteredChange = vi.fn()
let boxes: FrameBoxes
let selected: string[]

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  onEnteredChange.mockReset()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Around both frames
const area: CanvasSection = {id: 'Area', label: 'Area', box: {x: 0, y: 0, width: 1000, height: 1000}}

function Example({initial, entered, sections = []}: {
  initial: string[]
  entered: string | null
  sections?: CanvasSection[]
}) {
  const [currentBoxes, setBoxes] = useState(start)
  const [currentSelected, setSelected] = useState(initial)
  boxes = currentBoxes
  selected = currentSelected
  return (
    <WorkspaceCanvas
      frames={Object.entries(currentBoxes).map(([id, box]) => (
        {id, label: id, box, minWidth: 50, maxWidth: 400, content: <input aria-label={`Inside ${id}`} />}))}
      onBoxesChange={(changed) => setBoxes((current) => ({...current, ...changed}))}
      sections={sections}
      selected={currentSelected}
      onSelectedChange={setSelected}
      entered={entered}
      onEnteredChange={onEnteredChange}
    />
  )
}

function renderCanvas(initial: string[] = [], entered: string | null = null, sections: CanvasSection[] = []) {
  render(
    <MantineProvider>
      <CanvasProvider><Example initial={initial} entered={entered} sections={sections} /></CanvasProvider>
    </MantineProvider>
  )
}

const frame = (name: string) => screen.getByRole('group', {name})
const cover = (name: string) => frame(name).querySelector('[data-frame-cover]')!
const title = (name: string) => screen.getByRole('button', {name})

function click(target: Element, init: object = {}) {
  fireEvent.pointerDown(target, {button: 0, ...init})
  fireEvent.click(target, {detail: 1, ...init})
}

it('selects a frame as soon as it is pressed, and shows its handles', () => {
  renderCanvas()
  expect(document.querySelector('[data-frame-handle]')).toBeNull()
  fireEvent.pointerDown(cover('Phone'), {button: 0})
  expect(selected).toEqual(['Phone'])
  expect(document.querySelectorAll('[data-frame-handle]')).toHaveLength(8)
})

it('adds frames to the selection with Shift, and takes them away again', () => {
  renderCanvas()
  click(cover('Phone'))
  click(cover('Tablet'), {shiftKey: true})
  expect(selected).toEqual(['Phone', 'Tablet'])
  expect(document.querySelector('[data-frame-handle]')).toBeNull()
  click(cover('Phone'), {shiftKey: true})
  expect(selected).toEqual(['Tablet'])
})

it('keeps several selected while one of them is pressed, and selects it alone on a click', () => {
  renderCanvas(['Phone', 'Tablet'])
  fireEvent.pointerDown(cover('Phone'), {button: 0})
  expect(selected).toEqual(['Phone', 'Tablet'])
  fireEvent.click(cover('Phone'), {detail: 1})
  expect(selected).toEqual(['Phone'])
})

it('moves all selected frames with the arrow keys, further with Shift', () => {
  renderCanvas(['Phone', 'Tablet'])
  fireEvent.keyDown(title('Phone'), {key: 'ArrowRight'})
  fireEvent.keyDown(title('Phone'), {key: 'ArrowUp', shiftKey: true})
  expect(boxes).toEqual({
    Phone: {x: 101, y: 40, width: 200, height: 400}
    , Tablet: {x: 601, y: 690, width: 300, height: 200}
  })
})

it('resizes by a corner, with Alt from the centre', () => {
  renderCanvas(['Phone'])
  const corner = document.querySelector('[data-frame-handle][data-x="1"][data-y="1"]')!
  function drag(x: number, y: number, init: object = {}) {
    fireEvent.pointerDown(corner, {button: 0, clientX: 0, clientY: 0})
    fireEvent.pointerMove(document, {clientX: x / 2, clientY: y / 2, ...init})
    fireEvent.pointerMove(document, {clientX: x, clientY: y, ...init})
    fireEvent.pointerUp(document, {clientX: x, clientY: y, ...init})
  }
  drag(50, 100)
  expect(boxes.Phone).toEqual({x: 100, y: 50, width: 250, height: 500})
  drag(-25, -50, {altKey: true})
  expect(boxes.Phone).toEqual({x: 125, y: 100, width: 200, height: 400})
})

it('enters a frame with a double click or Enter, and leaves it with Escape', () => {
  renderCanvas(['Phone'])
  fireEvent.doubleClick(cover('Phone'))
  fireEvent.keyDown(title('Phone'), {key: 'Enter'})
  expect(onEnteredChange.mock.calls).toEqual([['Phone'], ['Phone']])
  cleanup()

  renderCanvas(['Phone'], 'Phone')
  expect(frame('Phone').querySelector('[data-frame-cover]')).toBeNull()
  fireEvent.keyDown(screen.getByLabelText('Inside Phone'), {key: 'ArrowRight'})
  expect(boxes).toEqual(start)
  fireEvent.keyDown(screen.getByLabelText('Inside Phone'), {key: 'Escape'})
  expect(onEnteredChange).toHaveBeenLastCalledWith(null)
  expect(selected).toEqual(['Phone'])
})

it('clears the selection with Escape', () => {
  renderCanvas(['Phone'])
  fireEvent.keyDown(title('Phone'), {key: 'Escape'})
  expect(selected).toEqual([])
})

it('opens a section with a double click or Enter, and goes back to it with Escape', () => {
  renderCanvas(['Area'], null, [area])
  const section = frame('Area')
  const canvas = document.querySelector('[data-canvas]')!
  fireEvent.doubleClick(section.querySelector('[data-section-area]')!, {clientX: 20, clientY: 20})
  expect(selected).toEqual([])
  expect(section.hasAttribute('data-open')).toBe(true)

  // What is in it can be selected without leaving it
  click(cover('Phone'))
  expect(selected).toEqual(['Phone'])
  expect(section.hasAttribute('data-open')).toBe(true)

  fireEvent.keyDown(canvas, {key: 'Escape'})
  expect(selected).toEqual([])
  fireEvent.keyDown(canvas, {key: 'Escape'})
  expect(selected).toEqual(['Area'])
  expect(section.hasAttribute('data-open')).toBe(false)

  fireEvent.keyDown(canvas, {key: 'Enter'})
  expect(section.hasAttribute('data-open')).toBe(true)
})

it('leaves a double click on the title of a section or in a frame to them', () => {
  renderCanvas(['Area'], null, [area])
  fireEvent.doubleClick(title('Area'), {clientX: 20, clientY: 20})
  fireEvent.doubleClick(cover('Phone'), {clientX: 150, clientY: 100})
  expect(frame('Area').hasAttribute('data-open')).toBe(false)
})
