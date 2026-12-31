import {expect, it} from 'vitest'
import {libraryBodies, libraryBody} from './bodies'
import {bodyLayout} from './layout'

const iphone = libraryBody('iPhone11')!
const panel = {width: 300, height: 649.35}

it('is as large as the screen needs', () => {
  const {width, height, hole, screen, turns} = bodyLayout(iphone, panel)
  expect(turns).toBe(0)
  expect(width * hole.width * screen.width).toBeCloseTo(panel.width, 5)
  expect(height * hole.height * screen.height).toBeCloseTo(panel.height, 5)
  expect(width / height).toBeCloseTo(iphone.width / iphone.height, 5)
})

it('turns with the device', () => {
  const upright = bodyLayout(iphone, panel)
  const left = bodyLayout(iphone, panel, 90)
  const right = bodyLayout(iphone, panel, 270)
  expect([left.turns, right.turns]).toEqual([1, 3])
  expect(left.width).toBeCloseTo(upright.height, 5)

  // What was at the top is at the left, or at the right
  expect(left.hole.x).toBeCloseTo(upright.hole.y, 5)
  expect(1 - right.hole.x - right.hole.width).toBeCloseTo(upright.hole.y, 5)
})

it('fits a screen of any shape into any body', () => {
  for (const body of libraryBodies) {
    for (const shape of [panel, {width: 800, height: 600}, {width: 500, height: 500}]) {
      for (const rotation of [0, 90, 180, 270]) {
        const {width, height, hole, screen} = bodyLayout(body, shape, rotation)
        const shown = rotation % 180 ? shape.height : shape.width
        expect(width * hole.width * screen.width).toBeCloseTo(shown, 5)
        for (const part of [screen.x, screen.y, hole.x, hole.y]) {
          expect(part).toBeGreaterThanOrEqual(-1e-9)
        }
        expect(height).toBeGreaterThan(0)
      }
    }
  }
})

it('leaves a TV standing', () => {
  expect(bodyLayout(libraryBody('sonyBravia8II55')!, panel, 90).turns).toBe(0)
})
