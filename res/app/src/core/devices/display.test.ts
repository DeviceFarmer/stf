import {expect, it} from 'vitest'
import {reportedInches, screenInches} from './display'
import type {Device} from './types'

const ios = (model: string, width: number, height: number) => (
  {platform: 'iOS', model, display: {width, height, rotation: 0, xdpi: 0, ydpi: 0}} as Device)

it.each([
  ['iPhone12,1', 828, 1792, 6.1]
  , ['iPhone14,2', 1170, 2532, 6.1]
  , ['iPhone17,4', 1290, 2796, 6.7]
  , ['iPad13,1', 1640, 2360, 10.9]
  , ['iPad14,1', 1488, 2266, 8.3]
])('knows the size of an %s from its resolution', (model, width, height, inches) => {
  expect(screenInches(ios(model, width, height))).toBeCloseTo(inches, 0)
})

it('takes the size that a device reports, and makes none up', () => {
  const android = {platform: 'Android', display: {width: 800, height: 1340, rotation: 0, size: 8.68}} as Device
  expect(screenInches(android)).toBe(8.68)
  expect(reportedInches({width: 1, height: 1, rotation: 0, inches: 0, size: NaN})).toBeUndefined()
  expect(screenInches({platform: 'Android', display: {width: 800, height: 1340, rotation: 0}} as Device)).toBeUndefined()
})
