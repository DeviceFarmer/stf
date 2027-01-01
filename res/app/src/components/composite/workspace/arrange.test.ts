import {expect, it} from 'vitest'
import mapValues from 'lodash/mapValues'
import {alignBoxes, distributeBoxes, layOutBoxes, readingOrder, type LayoutOptions} from './arrange'
import type {FrameBoxes} from './frame-box'

const boxes: FrameBoxes = {
  a: {x: 100, y: 10, width: 20, height: 40}
  , b: {x: 0, y: 0, width: 40, height: 20}
  , c: {x: 10, y: 100, width: 30, height: 30}
}
const options: LayoutOptions = {
  mode: 'row', gap: 10, align: 'start', justify: 'start', columns: 2, origin: {x: 0, y: 0}, length: 0
}
const places = (placed: FrameBoxes) => mapValues(placed, ({x, y}) => [x, y])

it('aligns edges and middles', () => {
  expect(places(alignBoxes(boxes, 'x', 'end'))).toEqual({a: [100, 10], b: [80, 0], c: [90, 100]})
  expect(places(alignBoxes(boxes, 'y', 'center'))).toEqual({a: [100, 45], b: [0, 55], c: [10, 50]})
})

it('distributes the space evenly', () => {
  expect(places(distributeBoxes(boxes, 'y'))).toEqual({b: [0, 0], a: [100, 40], c: [10, 100]})
})

it('reads row by row', () => {
  expect(readingOrder(boxes)).toEqual(['b', 'a', 'c'])
})

it('lays out a row and a column', () => {
  expect(places(layOutBoxes(boxes, options))).toEqual({b: [0, 0], a: [50, 0], c: [80, 0]})
  expect(places(layOutBoxes(boxes, {...options, mode: 'column', align: 'end'})))
    .toEqual({b: [0, 0], a: [20, 30], c: [10, 80]})
})

it('justifies in the length that is left', () => {
  expect(places(layOutBoxes(boxes, {...options, length: 130, justify: 'end'})))
    .toEqual({b: [20, 0], a: [70, 0], c: [100, 0]})
  expect(places(layOutBoxes(boxes, {...options, length: 130, justify: 'between'})))
    .toEqual({b: [0, 0], a: [60, 0], c: [100, 0]})
})

it('lays out a grid whose columns and rows fit the largest box', () => {
  expect(places(layOutBoxes(boxes, {...options, mode: 'grid', align: 'center', justify: 'center'})))
    .toEqual({b: [0, 10], a: [50, 0], c: [5, 50]})
})
