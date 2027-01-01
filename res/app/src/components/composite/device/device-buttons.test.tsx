import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {libraryBody} from '@/core/device-bodies/bodies'
import {bodyLayout} from '@/core/device-bodies/layout'
import {DeviceButtons} from './device-buttons'

beforeEach(() => {
  // jsdom has no pointer capture
  Element.prototype.setPointerCapture = vi.fn()
})
afterEach(cleanup)

function renderButtons() {
  const body = libraryBody('galaxyS5')!
  const power = {label: 'Power', onDown: vi.fn(), onUp: vi.fn()}
  const view = render(
    <MantineProvider>
      <DeviceButtons body={body} layout={bodyLayout(body, {width: 300, height: 600})} actions={{power}} />
    </MantineProvider>
  )
  return {...view, power}
}

it('only has the buttons that do something', () => {
  renderButtons()
  expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Power'])
})

it('holds a button for as long as the pointer is down', () => {
  const {power} = renderButtons()
  const button = screen.getByRole('button')
  fireEvent.pointerDown(button, {button: 0})
  expect(power.onDown).toHaveBeenCalledOnce()
  expect(power.onUp).not.toHaveBeenCalled()
  fireEvent.pointerUp(button)
  fireEvent.lostPointerCapture(button)
  expect(power.onUp).toHaveBeenCalledOnce()
})

it('leaves the other mouse buttons alone', () => {
  const {power} = renderButtons()
  fireEvent.pointerDown(screen.getByRole('button'), {button: 2})
  expect(power.onDown).not.toHaveBeenCalled()
})

it('lets go of a held button that goes away', () => {
  const {power, unmount} = renderButtons()
  fireEvent.pointerDown(screen.getByRole('button'), {button: 0})
  unmount()
  expect(power.onUp).toHaveBeenCalledOnce()
})
