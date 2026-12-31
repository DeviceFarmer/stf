import {useState} from 'react'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {WorkspaceCanvas} from './workspace'

beforeEach(() => {
  HTMLDivElement.prototype.setPointerCapture = vi.fn()
})

afterEach(cleanup)

function Canvas() {
  const [pan, setPan] = useState({x: 10, y: 0})
  return <WorkspaceCanvas data-testid='canvas' data-pan={`${pan.x},${pan.y}`} pan={pan} onPanChange={setPan} />
}

function drag(button: number): string | undefined {
  render(<Canvas />)
  const canvas = screen.getByTestId('canvas')
  fireEvent.pointerDown(canvas, {button, clientX: 100, clientY: 100})
  fireEvent.pointerMove(canvas, {clientX: 130, clientY: 80})
  fireEvent.lostPointerCapture(canvas)
  fireEvent.pointerMove(canvas, {clientX: 300, clientY: 300})
  return canvas.dataset.pan
}

it('pans while the middle button is held', () => {
  expect(drag(1)).toBe('40,-20')
})

it('leaves the other buttons alone', () => {
  expect(drag(0)).toBe('10,0')
})
