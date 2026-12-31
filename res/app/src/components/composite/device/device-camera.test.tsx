import {cleanup, render} from '@testing-library/react'
import {afterEach, expect, it} from 'vitest'
import {cameraKinds, typicalCameras, typicalCornerCamera} from '@/core/device-bodies/camera'
import {DeviceCamera} from './device-camera'

afterEach(cleanup)

it('measures the cameras of the library', () => {
  const {punch, island, notch} = typicalCameras
  expect(punch.width).toBe(punch.height)
  expect(island.width).toBeGreaterThan(island.height)
  expect(notch.width).toBeGreaterThan(island.width)
  expect(notch.top).toBe(0)
  for (const kind of cameraKinds) {
    const {width, height} = typicalCameras[kind]
    expect(height).toBeGreaterThan(0.05)
    expect(width).toBeLessThan(2)
  }
})

it('has its real size, and turns with the device', () => {
  const {container} = render(<DeviceCamera kind='punch' pixelsPerInch={200} rotation={90} />)
  const svg = container.querySelector('svg')!
  expect(parseFloat(svg.style.width)).toBeCloseTo(typicalCameras.punch.width * 200, 3)
  expect(container.querySelector<HTMLElement>('[data-camera]')!.style.transform).toContain('rotate(-90deg)')
})

it('puts a pinhole in a corner, clear of both edges', () => {
  const {side, width, top} = typicalCornerCamera
  expect(side).toBeGreaterThan(width / 2)
  expect(top).toBeGreaterThan(0)
  const {container} = render(<DeviceCamera kind='punch' position='left' pixelsPerInch={100} />)
  const {style} = container.querySelector('svg')!
  expect(parseFloat(style.left)).toBeCloseTo((side - width / 2) * 100, 3)
  expect(style.right).toBe('')
})

it('keeps a notch in the center', () => {
  const {container} = render(<DeviceCamera kind='notch' position='left' pixelsPerInch={100} />)
  expect(container.querySelector('[data-position]')!.getAttribute('data-position')).toBe('center')
  expect(container.querySelector('svg')!.style.left).toBe('')
})
