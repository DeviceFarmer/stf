import {expect, it} from 'vitest'
import {libraryBodies, libraryBody} from './bodies'
import {bodyLayout, buttonAreas} from './layout'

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

it('turns the buttons with the body', () => {
  const body = libraryBody('galaxyS5')!
  const power = (rotation: number) => (
    buttonAreas(body, bodyLayout(body, {width: 300, height: 533}, rotation)).find(({kind}) => kind === 'power')!)
  expect([0, 90, 180, 270].map((rotation) => power(rotation).side)).toEqual(['right', 'top', 'left', 'bottom'])

  // It is in the upper half, so at the left once the top is there
  const upright = power(0).box
  const left = power(90).box
  expect(left.x).toBeCloseTo(upright.y)
  expect(left.y).toBeCloseTo(1 - upright.x - upright.width)
  expect(left.width).toBeCloseTo(upright.height)
})

it('keeps every button on its body', () => {
  for (const body of libraryBodies) {
    for (const rotation of [0, 90, 180, 270]) {
      for (const {box} of buttonAreas(body, bodyLayout(body, panel, rotation))) {
        expect(Math.min(box.x, box.y)).toBeGreaterThanOrEqual(-1e-9)
        expect(Math.max(box.x + box.width, box.y + box.height)).toBeLessThanOrEqual(1 + 1e-9)
      }
    }
  }
})
