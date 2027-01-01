import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import {scalingCoordinator} from '@/core/scaling'
import {bindScreenTouch} from './screen-touch'

function fixture(singleTouch = false, canPinch = true) {
  const root = document.createElement('div')
  Object.defineProperties(root, {offsetWidth: {value: 400}, offsetHeight: {value: 700}})
  const control = {gestureStart: vi.fn(), gestureStop: vi.fn(), touchDown: vi.fn(), touchUp: vi.fn()
    , touchMove: vi.fn(), touchCommit: vi.fn(), touchReset: vi.fn()}
  const unbind = bindScreenTouch({
    root, input: document.createElement('input')
  , fingers: Array.from({length: 10}, () => document.createElement('span'))
  , screen: {rotation: 0, bounds: {x: 0, y: 0, w: 0, h: 0}}
  , scaler: scalingCoordinator(1170, 2532), control: control as unknown as Control, singleTouch
  , screenSessionId: null, canPinch: () => canPinch
  })
  return {root, control, unbind}
}

function touchEvent(type: string, id: number, held: boolean) {
  const finger = {identifier: id, pageX: 100, pageY: 100} as Touch
  return new TouchEvent(type, {touches: held ? [finger] : [], changedTouches: [finger], cancelable: true})
}

it('cancels a held touch without sending a tap and permits the next gesture', () => {
  const {root, control, unbind} = fixture()
  try {
    root.dispatchEvent(touchEvent('touchstart', 1, true))
    document.dispatchEvent(touchEvent('touchcancel', 2, false))
    expect(control.touchReset).not.toHaveBeenCalled()
    document.dispatchEvent(touchEvent('touchcancel', 1, false))
    expect(control.touchReset).toHaveBeenCalledExactlyOnceWith(3)
    expect(control.gestureStop).toHaveBeenCalledExactlyOnceWith(4)
    expect(control.touchUp).not.toHaveBeenCalled()

    root.dispatchEvent(touchEvent('touchstart', 3, true))
    document.dispatchEvent(touchEvent('touchend', 3, false))
    expect(control.gestureStart.mock.calls).toEqual([[0], [5]])
    expect(control.touchUp).toHaveBeenCalledExactlyOnceWith(8, 0)
    expect(control.gestureStop.mock.calls).toEqual([[4], [10]])
  }
  finally {
    unbind()
  }
})

it.each([true, false])('starts Alt-click only if pinch is supported (singleTouch: %s)', (singleTouch) => {
  const {root, control, unbind} = fixture(singleTouch)
  try {
    root.dispatchEvent(new MouseEvent('mousedown', {altKey: true, clientX: 100, clientY: 100, cancelable: true}))
    document.dispatchEvent(new MouseEvent('mouseup'))
    expect(control.touchDown.mock.calls.map(([, slot]) => slot)).toEqual(singleTouch ? [] : [0, 1])
    expect(control.touchUp.mock.calls.map(([, slot]) => slot)).toEqual(singleTouch ? [] : [0, 1])
  }
  finally {
    unbind()
  }
})

it.each([true, false])('touches with one finger while Alt is for something else (singleTouch: %s)', (singleTouch) => {
  const {root, control, unbind} = fixture(singleTouch, false)
  try {
    root.dispatchEvent(new MouseEvent('mousedown', {altKey: true, clientX: 100, clientY: 100, cancelable: true}))
    root.dispatchEvent(new MouseEvent('mousemove', {altKey: true, clientX: 120, clientY: 100, cancelable: true}))
    document.dispatchEvent(new MouseEvent('mouseup'))
    expect(control.touchDown.mock.calls.map(([, slot]) => slot)).toEqual([0])
  }
  finally {
    unbind()
  }
})

it('ignores simultaneous iPhone contacts and accepts the next single-finger gesture', () => {
  const {root, control, unbind} = fixture(true)
  try {
    const touches = [1, 2].map(identifier => ({identifier, pageX: 100, pageY: 100}) as Touch)
    root.dispatchEvent(new TouchEvent('touchstart', {touches, changedTouches: touches, cancelable: true}))
    document.dispatchEvent(new TouchEvent('touchend', {changedTouches: touches, cancelable: true}))
    expect(control.gestureStart).not.toHaveBeenCalled()
    expect(control.touchDown).not.toHaveBeenCalled()
    expect(control.touchUp).not.toHaveBeenCalled()

    root.dispatchEvent(touchEvent('touchstart', 3, true))
    document.dispatchEvent(touchEvent('touchend', 3, false))
    expect(control.touchDown).toHaveBeenCalledOnce()
    expect(control.touchUp).toHaveBeenCalledOnce()
  }
  finally {
    unbind()
  }
})

it('resets a held mouse gesture on window blur or unbind', () => {
  const {root, control, unbind} = fixture()
  try {
    root.dispatchEvent(new MouseEvent('mousedown', {clientX: 100, clientY: 100, cancelable: true}))
    window.dispatchEvent(new Event('blur'))
    document.dispatchEvent(new MouseEvent('mouseup'))
    expect(control.touchReset).toHaveBeenCalledExactlyOnceWith(3)
    expect(control.gestureStop).toHaveBeenCalledExactlyOnceWith(4)
    expect(control.touchUp).not.toHaveBeenCalled()

    root.dispatchEvent(new MouseEvent('mousedown', {clientX: 100, clientY: 100, cancelable: true}))
    unbind()
    expect(control.touchReset.mock.calls).toEqual([[3], [8]])
    expect(control.gestureStop.mock.calls).toEqual([[4], [9]])
  }
  finally {
    unbind()
  }
})

describe('wheel scrolling', () => {
  type Call = [string, ...number[]]

  function wheelFixture(rotation = 0) {
    const root = document.createElement('div')
    Object.defineProperties(root, {offsetWidth: {value: 400}, offsetHeight: {value: 700}})
    const calls: Call[] = []
    const times: number[] = []
    const log = (name: string) => (_seq: number, ...args: number[]) => {
      calls.push([name, ...args.map(value => Math.round(value * 10000) / 10000)])
      times.push(Date.now())
    }
    const control = {gestureStart: log('start'), gestureStop: log('stop'), touchDown: log('down')
      , touchUp: log('up'), touchMove: log('move'), touchCommit: log('commit'), touchReset: log('reset')}
    const screen = {rotation, bounds: {x: 0, y: 0, w: 0, h: 0}}
    const unbind = bindScreenTouch({
      root, input: document.createElement('input')
    , fingers: Array.from({length: 10}, () => document.createElement('span'))
    , screen
    , scaler: scalingCoordinator(1170, 2532), control: control as unknown as Control, singleTouch: false
    , screenSessionId: null
    })
    function wheel(init: WheelEventInit & {clientX?: number, clientY?: number}) {
      const event = new WheelEvent('wheel', {clientX: 200, clientY: 350, cancelable: true, ...init})
      root.dispatchEvent(event)
      return event
    }
    function take() {
      times.length = 0
      return calls.splice(0)
    }

    /** Positions of the finger: where it went down and where each move took it. */
    function path() {
      return calls.filter(([name]) => name === 'down' || name === 'move').map(([, , x, y]) => [x!, y!])
    }
    return {root, screen, wheel, take, path, calls, times, unbind}
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('glides one finger against the scroll and lifts it once the wheel goes quiet', () => {
    const {wheel, take, path, calls, times, unbind} = wheelFixture()
    try {
      expect(wheel({deltaY: 80}).defaultPrevented).toBe(true)
      // Down, then a short move past the touch slop in its own frame.
      expect(calls).toEqual([['start'], ['down', 0, 0.5, 0.5, 0.5], ['commit']
        , ['move', 0, 0.5, 0.47, 0.5], ['commit']])
      vi.advanceTimersByTime(1000)
      const ys = path().map(([, y]) => y!)
      expect(ys.at(-1)).toBe(0.4)
      const steps = ys.slice(2).map((y, i) => ys[i + 1]! - y)
      expect(steps.length).toBeGreaterThan(3)
      // Each frame covers less than the one before, down to a short last step.
      expect(steps.slice(0, -1).every((step, i) => step > 0 && (i === 0 || step < steps[i - 1]!))).toBe(true)
      expect(steps.at(-1)).toBeGreaterThan(0)
      expect(steps.at(-1)).toBeLessThanOrEqual(0.003)
      const up = calls.findIndex(([name]) => name === 'up')
      expect(calls.slice(up)).toEqual([['up', 0], ['commit'], ['stop']])
      expect(times[up]! - times[up - 2]!).toBe(150)
      take()
    }
    finally {
      unbind()
    }
  })

  it('adds wheel events that arrive during the glide to it', () => {
    const {wheel, path, calls, unbind} = wheelFixture()
    try {
      wheel({deltaY: 80})
      vi.advanceTimersByTime(48)
      wheel({deltaY: -40})
      vi.advanceTimersByTime(1000)
      expect(path().at(-1)).toEqual([0.5, 0.45])
      expect(calls.filter(([name]) => name === 'start')).toHaveLength(1)
    }
    finally {
      unbind()
    }
  })

  it('does not touch the screen for a nudge too short to scroll', () => {
    const {wheel, take, path, unbind} = wheelFixture()
    try {
      wheel({deltaY: 24})
      vi.advanceTimersByTime(1000)
      wheel({deltaY: 24})
      vi.advanceTimersByTime(900)
      expect(take()).toEqual([])
      wheel({deltaY: 24})
      vi.advanceTimersByTime(1000)
      expect(path()[0]).toEqual([0.5, 0.5])
      expect(path().at(-1)).toEqual([0.5, 0.44])
    }
    finally {
      unbind()
    }
  })

  it('maps the wheel through the screen rotation', () => {
    const {wheel, path, unbind} = wheelFixture(90)
    try {
      wheel({deltaY: 80})
      vi.advanceTimersByTime(1000)
      expect(path()[0]).toEqual([0.5, 0.5])
      expect(path().at(-1)).toEqual([0.7164, 0.5])
    }
    finally {
      unbind()
    }
  })

  it('scrolls sideways with Shift and counts line deltas', () => {
    const {wheel, path, unbind} = wheelFixture()
    try {
      wheel({deltaY: 2, deltaMode: WheelEvent.DOM_DELTA_LINE, shiftKey: true})
      vi.advanceTimersByTime(1000)
      const [x, y] = path().at(-1)!
      expect(y).toBe(0.5)
      expect(x).toBeLessThan(0.4)
    }
    finally {
      unbind()
    }
  })

  it('gives the finger room and restarts it after a rest at the edge', () => {
    const {wheel, take, path, calls, unbind} = wheelFixture()
    try {
      wheel({deltaY: 80, clientY: 50})
      vi.advanceTimersByTime(200)
      expect(path()[0]).toEqual([0.5, 0.32])
      expect(path().at(-1)).toEqual([0.5, 0.22])
      take()
      wheel({deltaY: 240, clientY: 50})
      vi.advanceTimersByTime(1000)
      // The first stroke went down before take().
      const strokes: number[][][] = [[]]
      for (const [name, , x, y] of calls) {
        if (name === 'down') {
          strokes.push([])
        }
        if (name === 'down' || name === 'move') {
          strokes.at(-1)!.push([x!, y!])
        }
      }
      expect(strokes).toHaveLength(2)
      expect(strokes[0]!.at(-1)).toEqual([0.5, 0.02])
      expect(strokes[1]![0]).toEqual([0.5, 0.32])
      expect(strokes[1]!.at(-1)).toEqual([0.5, 0.22])
      expect(calls.filter(([name]) => name === 'up')).toHaveLength(2)
    }
    finally {
      unbind()
    }
  })

  it('splits a long continuous scroll into strokes of about a second', () => {
    const {wheel, calls, unbind} = wheelFixture()
    try {
      for (let i = 0; i < 100; ++i) {
        wheel({deltaY: 2.4})
        vi.advanceTimersByTime(16)
      }
      vi.advanceTimersByTime(1000)
      const names = calls.map(([name]) => name)
      expect(names.filter(name => name === 'start')).toHaveLength(2)
      expect(names.filter(name => name === 'up')).toHaveLength(2)
    }
    finally {
      unbind()
    }
  })

  it('scrolls a single notch of a zoomed Linux browser', () => {
    const {wheel, path, unbind} = wheelFixture()
    try {
      wheel({deltaY: 48})
      vi.advanceTimersByTime(1000)
      expect(path()[0]).toEqual([0.5, 0.5])
      expect(path().at(-1)).toEqual([0.5, 0.44])
    }
    finally {
      unbind()
    }
  })

  it('never brings a stroke back to where it went down', () => {
    const {wheel, calls, unbind} = wheelFixture()
    try {
      wheel({deltaY: 80})
      vi.advanceTimersByTime(48)
      wheel({deltaY: -160})
      vi.advanceTimersByTime(1000)
      const strokes: number[][][] = []
      for (const [name, , x, y] of calls) {
        if (name === 'down') {
          strokes.push([])
        }
        if (name === 'down' || name === 'move') {
          strokes.at(-1)!.push([x!, y!])
        }
      }
      expect(strokes).toHaveLength(2)
      // The first stroke stops at its first move and lifts as a swipe, not a tap.
      expect(strokes[0]!.at(-1)).toEqual([0.5, 0.47])
      expect(Math.min(...strokes[0]!.map(([, y]) => y!))).toBeLessThan(0.47)
      // The second stroke scrolls the other way.
      expect(strokes[1]!.at(-1)![1]).toBeGreaterThan(strokes[1]![0]![1]!)
    }
    finally {
      unbind()
    }
  })

  it('caps the travel queued by a fast spin', () => {
    const {wheel, path, unbind} = wheelFixture()
    try {
      for (let i = 0; i < 40; ++i) {
        wheel({deltaY: 200})
      }
      vi.advanceTimersByTime(5000)
      const ys = path().map(([, y]) => y!)
      const travel = ys.slice(1).reduce((sum, y, i) => sum + Math.max(0, ys[i]! - y), 0)
      expect(travel).toBeCloseTo(1, 1)
    }
    finally {
      unbind()
    }
  })

  it('drops travel queued for another rotation', () => {
    const {screen, wheel, calls, unbind} = wheelFixture()
    try {
      wheel({deltaY: 640})
      vi.advanceTimersByTime(100)
      screen.rotation = 90
      vi.advanceTimersByTime(2000)
      expect(calls.filter(([name]) => name === 'down')).toHaveLength(1)
      expect(calls.filter(([name]) => name === 'up')).toHaveLength(1)
    }
    finally {
      unbind()
    }
  })

  it('ends the stroke before a click and ignores the wheel during a drag', () => {
    const {root, wheel, take, unbind} = wheelFixture()
    try {
      wheel({deltaY: 80})
      take()
      root.dispatchEvent(new MouseEvent('mousedown', {clientX: 100, clientY: 100, cancelable: true}))
      expect(take().slice(0, 4)).toEqual([['up', 0], ['commit'], ['stop'], ['start']])
      wheel({deltaY: 80})
      vi.advanceTimersByTime(1000)
      expect(take()).toEqual([])
      document.dispatchEvent(new MouseEvent('mouseup'))
    }
    finally {
      unbind()
    }
  })

  it.each(['blur', 'unbind'])('resets a held wheel stroke on %s without a late lift', (how) => {
    const {wheel, take, unbind} = wheelFixture()
    try {
      wheel({deltaY: 80})
      take()
      if (how === 'blur') {
        window.dispatchEvent(new Event('blur'))
      }
      else {
        unbind()
      }
      vi.advanceTimersByTime(1000)
      expect(take()).toEqual([['reset'], ['stop']])
    }
    finally {
      unbind()
    }
  })

  it('leaves a trackpad pinch to the browser', () => {
    const {wheel, take, unbind} = wheelFixture()
    try {
      expect(wheel({deltaY: 80, ctrlKey: true}).defaultPrevented).toBe(false)
      vi.advanceTimersByTime(1000)
      expect(take()).toEqual([])
    }
    finally {
      unbind()
    }
  })
})

it('finds the same point on a screen that an ancestor scales', () => {
  const {root, control, unbind} = fixture()
  const touchedAt = (clientX: number, clientY: number) => {
    root.dispatchEvent(new MouseEvent('mousedown', {clientX, clientY, cancelable: true}))
    document.dispatchEvent(new MouseEvent('mouseup'))
    return control.touchDown.mock.calls.at(-1)!.slice(2, 4)
  }
  try {
    root.getBoundingClientRect = () => new DOMRect(0, 0, 400, 700)
    const before = touchedAt(100, 200)
    root.getBoundingClientRect = () => new DOMRect(50, 60, 200, 350)
    expect(touchedAt(100, 160)).toEqual(before)
  }
  finally {
    unbind()
  }
})

it('leaves the middle button to what the screen is on', () => {
  const {root, control, unbind} = fixture()
  try {
    root.dispatchEvent(new MouseEvent('mousedown', {button: 1, clientX: 100, clientY: 100, cancelable: true}))
    expect(control.touchDown).not.toHaveBeenCalled()
  }
  finally {
    unbind()
  }
})
