import {cleanup, render, screen} from '@testing-library/react'
import {afterEach, expect, it} from 'vitest'
import {libraryBody} from '@/core/device-bodies/bodies'
import {bodyLayout} from '@/core/device-bodies/layout'
import {DeviceBody} from './device-body'

afterEach(cleanup)

function renderBody(id: string, color?: string) {
  const body = libraryBody(id)!
  const layout = bodyLayout(body, {width: 300, height: 600})
  const {container} = render(<DeviceBody body={body} layout={layout} color={color ?? null}>Screen</DeviceBody>)
  return container.querySelector('img')!
}

const isAfter = (a: Element, b: Element) => !!(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)

it('puts a picture with a hole over the screen', () => {
  const art = renderBody('iPhone11', 'green')
  expect(art.getAttribute('src')).toBe('/static/app/build/device-bodies/iPhone11/portrait_green.svg')
  expect(isAfter(art, screen.getByText('Screen'))).toBe(true)
})

it('puts a picture without a hole below the screen', () => {
  expect(isAfter(renderBody('galaxyS5'), screen.getByText('Screen'))).toBe(false)
})

it('takes the first color for one that the body does not have', () => {
  expect(renderBody('galaxyTabA11', 'pink').getAttribute('src')).toContain('portrait_grey.svg')
})
