import {expect, it} from 'vitest'
import {boxBetween, contentsOf, parentOf, sectionAt, withContents, wrapBox} from './section-box'

const sections = {
  outer: {x: 0, y: 0, width: 1000, height: 1000}
  , inner: {x: 100, y: 100, width: 300, height: 300}
}
const frames = {
  inInner: {x: 150, y: 150, width: 100, height: 100}
  , inOuter: {x: 600, y: 600, width: 100, height: 100}
  , mostlyOut: {x: 960, y: 0, width: 100, height: 100}
}

it('puts things in the innermost section that has their middle', () => {
  expect(sectionAt({x: 200, y: 200}, sections)).toBe('inner')
  expect(parentOf('inInner', sections, frames)).toBe('inner')
  expect(parentOf('inner', sections, frames)).toBe('outer')
  expect(parentOf('outer', sections, frames)).toBeUndefined()
  expect(parentOf('mostlyOut', sections, frames)).toBeUndefined()
  expect(contentsOf('outer', sections, frames).sort()).toEqual(['inInner', 'inOuter', 'inner'])
})

it('moves the contents along, unless they have a place of their own', () => {
  const changed = {outer: {...sections.outer, x: 10}, inOuter: frames.inOuter}
  expect(withContents(changed, sections, frames)).toEqual({
    ...changed
    , inner: {...sections.inner, x: 110}
    , inInner: {...frames.inInner, x: 160}
  })
})

it('leaves the contents where they are when a section only changes its size', () => {
  const changed = {inner: {...sections.inner, width: 500}}
  expect(withContents(changed, sections, frames)).toMatchObject({inInner: frames.inInner})
})

it('makes boxes from corners and around frames', () => {
  expect(boxBetween({x: 50, y: 10}, {x: 20, y: 40})).toEqual({x: 20, y: 10, width: 30, height: 30})
  expect(wrapBox([frames.inInner])).toEqual({x: 110, y: 86, width: 180, height: 204})
})
