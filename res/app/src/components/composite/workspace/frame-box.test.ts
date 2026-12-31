import {expect, it} from 'vitest'
import {boundsOf, resizeBox} from './frame-box'

const start = {x: 100, y: 50, width: 200, height: 400}
const limits = {minWidth: 50, maxWidth: 400}

it('keeps the proportions and the opposite side when it is resized', () => {
  expect(resizeBox(start, {x: 1, y: 1}, 50, 100, limits)).toEqual({x: 100, y: 50, width: 250, height: 500})
  expect(resizeBox(start, {x: -1, y: -1}, 50, 100, limits)).toEqual({x: 150, y: 150, width: 150, height: 300})
  expect(resizeBox(start, {x: 1, y: 0}, 50, 0, limits)).toEqual({x: 100, y: 0, width: 250, height: 500})
  expect(resizeBox(start, {x: 1, y: 1}, 25, 50, {...limits, fromCenter: true}))
    .toEqual({x: 75, y: 0, width: 250, height: 500})
})

it('stays within its limits', () => {
  expect(resizeBox(start, {x: 1, y: 0}, -900, 0, limits).width).toBe(50)
  expect(resizeBox(start, {x: 1, y: 0}, 900, 0, limits).width).toBe(400)
})

it('surrounds several boxes', () => {
  expect(boundsOf([start, {x: 0, y: 100, width: 50, height: 50}])).toEqual({x: 0, y: 50, width: 300, height: 400})
})
