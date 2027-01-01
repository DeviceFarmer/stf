import {expect, it} from 'vitest'
import type {FrameBox} from './frame-box'
import {snapBox} from './snap'
import {spacingGuides} from './spacing'

const at = (x: number, width = 100, y = 0): FrameBox => ({x, y, width, height: 100})
const lengths = (box: FrameBox, others: FrameBox[]) => (
  spacingGuides(box, others, 'x').map(({start, end}) => end - start))

it('snaps to the middle between two boxes', () => {
  const others = [at(0), at(337)]
  const {dx, spacing} = snapBox(at(166, 100, 20), others, 5)
  expect(dx).toBe(2.5)
  expect(spacing.map(({start, end}) => end - start)).toEqual([68.5, 68.5])
})

it('snaps to a space as wide as the one between two others, on either side of them', () => {
  const others = [at(0), at(140)]
  expect(snapBox(at(283, 77, 33), others, 5).dx).toBe(-3)
  expect(snapBox(at(-120, 77, 33), others, 5).dx).toBe(3)
  expect(lengths(at(280), others)).toEqual([40, 40])
})

it('works down a column too', () => {
  const others = [{x: 0, y: 0, width: 100, height: 100}, {x: 0, y: 130, width: 100, height: 100}]
  const {dy, spacing} = snapBox({x: 13, y: 262, width: 50, height: 61}, others, 5)
  expect(dy).toBe(-2)
  expect(spacing).toEqual([{axis: 'y', start: 100, end: 130, at: 50}, {axis: 'y', start: 230, end: 260, at: 38}])
})

it('leaves out what is in another row, and a section around everything', () => {
  expect(lengths(at(280), [at(0, 100, 500), at(140)])).toEqual([])
  const section = {x: -50, y: -50, width: 1000, height: 300}
  expect(lengths(at(280), [section, at(0), at(140)])).toEqual([40, 40])
})

it('prefers the exact middle to a space elsewhere that is nearly as wide', () => {
  const others = [at(0), at(359.6), at(540.4)]
  const {dx, spacing} = snapBox(at(182, 100, 20), others, 5)
  expect(182 + dx).toBeCloseTo(179.8)
  expect(new Set(spacing.map(({start, end}) => Math.round(end - start)))).toEqual(new Set([80]))
})
