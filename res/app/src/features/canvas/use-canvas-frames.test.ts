import {renderHook} from '@testing-library/react'
import {expect, it} from 'vitest'
import type {Device} from '@/core/devices/types'
import {originalSize, resolutionScale, useCanvasFrames} from './use-canvas-frames'

const deviceOf = (width: number, height: number, inches?: number, rotation = 0) => (
  {platform: 'Android', display: {width, height, rotation, inches}} as Device)
const bezel = 14

it('shows devices as large as they are next to each other, whatever their resolution', () => {
  const phone = originalSize(deviceOf(1440, 2560, 5))
  const tablet = originalSize(deviceOf(800, 1280, 10))
  expect(Math.hypot(phone.width - bezel, phone.height - bezel)).toBeCloseTo(5 * 96, -1)
  expect(Math.hypot(tablet.width - bezel, tablet.height - bezel)).toBeCloseTo(10 * 96, -1)
})

it('turns the size with the device', () => {
  const {width, height} = originalSize(deviceOf(800, 1280, 10))
  expect(originalSize(deviceOf(800, 1280, 10, 90))).toEqual({width: height, height: width})
})

it('has a scale at which a screen is as large as its resolution', () => {
  const device = deviceOf(1440, 2560, 5)
  expect((originalSize(device).width - bezel) * resolutionScale(device)!).toBeCloseTo(1440)
  expect(resolutionScale({platform: 'Android'} as Device)).toBeUndefined()
})

it('places new devices from left to right in the order of the list, whoever uses them', () => {
  const devices = [{present: false}, {present: true}, {present: true, using: true}].map((state, index) => (
    {...deviceOf(1000, 2000, 5), ...state, serial: `${index}`} as Device))
  const {result} = renderHook(() => useCanvasFrames(devices))
  const lefts = devices.map((device) => result.current.frameOf(device).box.x)
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b))
})
