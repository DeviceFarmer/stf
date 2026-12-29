import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {MemoryRouter} from 'react-router'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'
import DeviceControlPanel from './DeviceControlPanel'

vi.mock('@/core/devices/store', () => ({useUserDevices: () => ({devices: []})}))
vi.mock('../screen/DeviceScreen', () => ({DeviceScreen: () => <div data-testid='screen' />}))

const rotate = vi.fn()
const resizeTo = vi.fn(resize)
function resize(width: number, height: number) {
  vi.stubGlobal('outerWidth', width)
  vi.stubGlobal('outerHeight', height)
  window.dispatchEvent(new Event('resize'))
}
const size = () => `${window.outerWidth}x${window.outerHeight}`

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
  }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  resizeTo.mockImplementation(resize)
  vi.stubGlobal('resizeTo', resizeTo)
  resize(300, 600)
  resizeTo.mockClear()
  rotate.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const upright = {width: 1000, height: 2000}
const settle = () => vi.advanceTimersByTime(1000)
function panel(rotation: number | null, standalone = true, screenSize = upright) {
  const device = {serial: 'phone', platform: 'Android', owner: null
    , display: {...screenSize, rotation}} as Device
  return <AuthProviders><MemoryRouter initialEntries={[standalone ? '/c/phone?standalone' : '/control/phone']}>
    <DeviceControlPanel device={device} control={{rotate} as unknown as Control} standalone />
  </MemoryRouter></AuthProviders>
}

it('turns the window with the phone and back, without shrinking it', () => {
  const {rerender} = render(panel(0))
  expect(resizeTo).not.toHaveBeenCalled()
  for (const [rotation, expected] of [[90, '600x300'], [270, '600x300'], [0, '300x600'], [180, '300x600']] as const) {
    rerender(panel(rotation))
    expect(size()).toBe(expected)
  }
  expect(resizeTo).toHaveBeenCalledTimes(2)
})

it('leaves the window alone until the phone has turned', async() => {
  vi.useRealTimers()
  render(panel(0))
  fireEvent.contextMenu(screen.getByTestId('screen'))
  fireEvent.click(await screen.findByText('Rotate Left'))
  expect(rotate).toHaveBeenCalledWith(90)
  expect(resizeTo).not.toHaveBeenCalled()
})

it.each([
  [0, 300, 900, '300x600'], [0, 700, 600, '300x600']
, [90, 900, 300, '600x300'], [90, 600, 700, '600x300']
])('keeps the shape of a phone at %d when the window becomes %dx%d', (rotation, width, height, expected) => {
  render(panel(rotation))
  settle()
  resize(width, height)
  expect(size()).toBe(expected)
})

it('turns a window that opens in the other position than the phone', () => {
  resize(600, 300)
  render(panel(0))
  expect(size()).toBe('300x600')
})

it('never resizes a window that is not the standalone one', () => {
  const {rerender} = render(panel(0, false))
  rerender(panel(90, false))
  resize(700, 600)
  expect(resizeTo).not.toHaveBeenCalled()
})

const area = () => window.outerWidth * window.outerHeight
const unfolded = {width: 2208, height: 1840}
const cover = {width: 1080, height: 2092}

it.each([[0, 846, 705], [90, 705, 846]])('keeps its size over fold cycles of a phone at %d', (rotation, width, height) => {
  vi.stubGlobal('screen', {availWidth: 1600, availHeight: 1200})
  resize(width, height)
  const start = area()
  const {rerender} = render(panel(rotation, true, unfolded))
  for (let i = 0; i < 6; i++) {
    rerender(panel(rotation, true, cover))
    expect(window.outerWidth > window.outerHeight).toBe(rotation === 90)
    const ratio = Math.min(window.outerWidth, window.outerHeight) / Math.max(window.outerWidth, window.outerHeight)
    expect(ratio).toBeCloseTo(1080 / 2092, 2)
    expect(Math.abs(area() / start - 1)).toBeLessThan(0.01)
    rerender(panel(rotation, true, unfolded))
    expect(Math.abs(window.outerWidth - width)).toBeLessThanOrEqual(1)
    expect(Math.abs(window.outerHeight - height)).toBeLessThanOrEqual(1)
  }
})

it('comes back to its size after a turn while folded', () => {
  vi.stubGlobal('screen', {availWidth: 1600, availHeight: 1200})
  resize(846, 705)
  const {rerender} = render(panel(0, true, unfolded))
  for (let i = 0; i < 5; i++) {
    rerender(panel(0, true, cover))
    rerender(panel(90, true, cover))
    rerender(panel(90, true, unfolded))
    rerender(panel(0, true, unfolded))
  }
  expect(Math.abs(window.outerWidth - 846)).toBeLessThanOrEqual(1)
  expect(Math.abs(window.outerHeight - 705)).toBeLessThanOrEqual(1)
})

it('stays on the visible screen and gets its size back afterwards', () => {
  const moveTo = vi.fn()
  vi.stubGlobal('moveTo', moveTo)
  vi.stubGlobal('screen', {availWidth: 1400, availHeight: 900, availLeft: 0, availTop: 25})
  vi.stubGlobal('screenX', 100)
  vi.stubGlobal('screenY', 125)
  resize(1080, 900)
  const {rerender} = render(panel(0, true, unfolded))
  for (let i = 0; i < 5; i++) {
    rerender(panel(0, true, cover))
    expect(window.outerHeight).toBeLessThanOrEqual(900)
    expect(window.outerHeight).toBeGreaterThan(890)
    expect(moveTo).toHaveBeenLastCalledWith(100, 25 + 900 - window.outerHeight)
    rerender(panel(0, true, unfolded))
  }
  expect(Math.abs(window.outerWidth - 1080)).toBeLessThanOrEqual(2)
})

it('takes the size the user gave it while folded', () => {
  vi.stubGlobal('screen', {availWidth: 1600, availHeight: 1200})
  resize(846, 705)
  const {rerender} = render(panel(0, true, unfolded))
  rerender(panel(0, true, cover))
  settle()
  resize(300, 581)
  rerender(panel(0, true, unfolded))
  expect(Math.abs(area() / (300 * 581) - 1)).toBeLessThan(0.01)
})

it('takes the size the user gave it after the stream started again', () => {
  vi.stubGlobal('screen', {availWidth: 1600, availHeight: 1200})
  resize(846, 705)
  const {rerender} = render(panel(0, true, unfolded))
  rerender(panel(0, true, cover))
  // Not known until the new stream is there
  rerender(panel(null, true, cover))
  settle()
  rerender(panel(0, true, cover))
  resize(300, 581)
  rerender(panel(0, true, unfolded))
  expect(Math.abs(area() / (300 * 581) - 1)).toBeLessThan(0.01)
})

it('takes a new shape that is as tall as the old one', () => {
  vi.stubGlobal('screen', {availWidth: 1600, availHeight: 1200})
  resize(300, 581)
  const {rerender} = render(panel(0, true, cover))
  rerender(panel(0, true, {width: 1080, height: 1300}))
  expect(window.outerWidth / window.outerHeight).toBeCloseTo(1080 / 1300, 2)
  expect(Math.abs(area() / (300 * 581) - 1)).toBeLessThan(0.01)
})

describe('in a browser that reports the old size for a moment', () => {
  beforeEach(() => {
    vi.stubGlobal('screen', {availWidth: 1600, availHeight: 1200})
    let timers: ReturnType<typeof setTimeout>[] = []
    resizeTo.mockImplementation((width, height) => {
      timers.forEach(clearTimeout)
      timers = [
        setTimeout(() => window.dispatchEvent(new Event('resize')), 10)
      , setTimeout(() => resize(width, height), 50)
      ]
    })
  })

  it.each([5, 30, 1000])('keeps its size when folded, unfolded and turned %d ms apart', (pause) => {
    resize(846, 705)
    const {rerender} = render(panel(0, true, unfolded))
    const show = (rotation: number, screenSize: typeof upright) => {
      rerender(panel(rotation, true, screenSize))
      vi.advanceTimersByTime(pause)
    }
    for (let i = 0; i < 5; i++) {
      show(0, cover)
      show(90, cover)
      show(90, unfolded)
      show(0, unfolded)
    }
    settle()
    expect(Math.abs(window.outerWidth - 846)).toBeLessThanOrEqual(1)
    expect(Math.abs(window.outerHeight - 705)).toBeLessThanOrEqual(1)
  })
})

it('gets its size back after the browser made it smaller than asked, for a fold or a turn', () => {
  vi.stubGlobal('screen', {availWidth: 1600, availHeight: 1200})
  resize(846, 705)
  resizeTo.mockImplementation((width, height) => resize(width, Math.min(height, 800)))
  const {rerender} = render(panel(0, true, unfolded))
  const show = (rotation: number, screenSize: typeof upright) => {
    rerender(panel(rotation, true, screenSize))
    settle()
  }
  for (let i = 0; i < 5; i++) {
    show(0, cover)
    expect(size()).toBe('413x800')
    show(0, unfolded)
    show(90, unfolded)
    show(90, cover)
    show(0, cover)
    expect(size()).toBe('413x800')
    show(0, unfolded)
    expect(Math.abs(window.outerWidth - 846)).toBeLessThanOrEqual(1)
    expect(Math.abs(window.outerHeight - 705)).toBeLessThanOrEqual(1)
  }
})
