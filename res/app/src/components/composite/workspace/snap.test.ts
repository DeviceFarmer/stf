import {expect, it} from 'vitest'
import {snapBox} from './snap'

const other = {x: 200, y: 0, width: 100, height: 100}

it('lines up edges and middles that are close', () => {
  expect(snapBox({x: 90, y: 3, width: 50, height: 50}, [other], 5)).toMatchObject({dx: 0, dy: -3})
  expect(snapBox({x: 90, y: 27, width: 50, height: 50}, [other], 5)).toMatchObject({dx: 0, dy: -2})
  expect(snapBox({x: 146, y: 300, width: 50, height: 50}, [other], 5)).toMatchObject({dx: 4, dy: 0})
})

it('draws a guide along everything that lines up', () => {
  expect(snapBox({x: 0, y: 2, width: 50, height: 60}, [other], 5).guides).toEqual([{x1: 0, y1: 0, x2: 300, y2: 0}])
})

it('leaves a box alone that is far from the others', () => {
  expect(snapBox({x: 500, y: 500, width: 50, height: 50}, [other], 5)).toEqual({dx: 0, dy: 0, guides: [], spacing: []})
  expect(snapBox({x: 500, y: 500, width: 50, height: 50}, [], 5)).toEqual({dx: 0, dy: 0, guides: [], spacing: []})
})
