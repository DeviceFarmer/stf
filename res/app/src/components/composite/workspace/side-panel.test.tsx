import {useState} from 'react'
import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {panelMaxWidth, panelMinWidth, SidePanel} from './side-panel'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Panel({side}: {side: 'left' | 'right'}) {
  const [width, setWidth] = useState(320)
  return <SidePanel side={side} width={width} onWidthChange={setWidth} />
}

function renderHandle(side: 'left' | 'right') {
  render(<MantineProvider><Panel side={side} /></MantineProvider>)
  return screen.getByRole('separator')
}

it.each([['left', 'ArrowRight', 'ArrowLeft'], ['right', 'ArrowLeft', 'ArrowRight']] as const)(
  'resizes the %s panel from the keyboard, within its limits', (side, wider, narrower) => {
    const handle = renderHandle(side)
    fireEvent.keyDown(handle, {key: wider})
    expect(handle.getAttribute('aria-valuenow')).toBe('336')
    for (let press = 0; press < 40; press++) {
      fireEvent.keyDown(handle, {key: wider})
    }
    expect(handle.getAttribute('aria-valuenow')).toBe(String(panelMaxWidth))
    for (let press = 0; press < 40; press++) {
      fireEvent.keyDown(handle, {key: narrower})
    }
    expect(handle.getAttribute('aria-valuenow')).toBe(String(panelMinWidth))
  }
)

it('follows the pointer only while the edge is held', () => {
  const handle = renderHandle('left')
  let held = false
  handle.setPointerCapture = () => {
    held = true
  }
  handle.hasPointerCapture = () => held

  fireEvent.pointerMove(handle, {clientX: 400})
  expect(handle.getAttribute('aria-valuenow')).toBe('320')
  fireEvent.pointerDown(handle, {button: 0, clientX: 320})
  fireEvent.pointerMove(handle, {clientX: 400})
  expect(handle.getAttribute('aria-valuenow')).toBe('400')
})
