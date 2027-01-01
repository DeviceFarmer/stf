import type {Control} from '@/core/control'
import type {ScalingCoordinator} from '@/core/scaling'
import type {ScreenGeometry} from './screen-stream'

export interface ScreenTouchOptions {
  root: HTMLElement
  input: HTMLInputElement
  fingers: HTMLElement[]
  screen: ScreenGeometry
  scaler: ScalingCoordinator
  control: Control
  singleTouch: boolean
  screenSessionId: string | null
  displayRevision?: string

  /** Whether Alt adds a second finger to the mouse right now. By default it does. */
  canPinch?: () => boolean
}

const SEQ_CYCLE = 100
const MOUSE_PRESSURE = 0.5
const SECONDARY_BUTTON = 3

// `button`, not `which`
const MIDDLE_BUTTON = 1

// Wheel scrolling drags one finger. Lengths are fractions of the device screen.
/** A wheel delta of this many pixels drags the finger along the long side of the screen. */
const WHEEL_SCREEN_PX = 800
const WHEEL_LINE_PX = 40
const WHEEL_PAGE_PX = 800

/**
 * Travel needed before the finger goes down, so a short stroke never ends as a tap. One
 * notch is enough even when it is small: Chromium on Linux reports 53 px, less when zoomed.
 */
const WHEEL_START = 0.04

/** Shorter travel adds up with the next wheel events and is forgotten after this long. */
const WHEEL_FORGET_MS = 1000

/** Queued travel is capped, so a fast spin does not keep the device scrolling afterwards. */
const WHEEL_MAX_TRAVEL = 1

/**
 * The first move past the touch slop only starts the drag: Android scrolls from the next one.
 * It also batches the moves of one frame, so the rest of the travel follows a frame later.
 */
const WHEEL_KICK = 0.03
const WHEEL_KICK_MS = 32

/** Keeps the finger out of the system gesture areas along the edges when it goes down. */
const WHEEL_ANCHOR_MARGIN = 0.08
const WHEEL_EDGE_MARGIN = 0.02

/** Room the finger gets ahead of it when the cursor is near the edge it moves to. */
const WHEEL_ROOM = 0.3

/**
 * The finger glides: each frame it covers this share of the travel left, down to a last
 * step this short. iOS flings with the speed of the last move however long the finger then
 * rests (CoreDevice input sends nothing while it rests), so only a slow last move stops it.
 */
const WHEEL_FRAME_MS = 16
const WHEEL_EASE = 0.4
const WHEEL_LAST_STEP = 0.003

/** The finger lifts after this long without wheel events. */
const WHEEL_IDLE_MS = 150

/** Rest before lifting at an edge or after a long stroke, then start a new stroke. */
const WHEEL_SETTLE_MS = 100

/** Longer strokes are split: replayed swipes (WDA, foldable displays) only arrive after the lift. */
const WHEEL_STROKE_MS = 1000

interface Point {
  x: number
  y: number
}

/** Maps view pixels around the centre of the screen to device fractions. */
interface WheelFrame {
  center: Point
  origin: Point
  matrix: [number, number, number, number]
  pxScale: number
}

const WHEEL_UNIT_PX: Record<number, number> = {
  [WheelEvent.DOM_DELTA_LINE]: WHEEL_LINE_PX
  , [WheelEvent.DOM_DELTA_PAGE]: WHEEL_PAGE_PX
}

function wheelPixels(e: WheelEvent): Point {
  const unit = WHEEL_UNIT_PX[e.deltaMode] ?? 1
  return e.shiftKey && !e.deltaX ? {x: e.deltaY * unit, y: 0} : {x: e.deltaX * unit, y: e.deltaY * unit}
}

function addTravel(base: Point, travel: Point): Point {
  const cap = (value: number) => Math.min(Math.max(value, -WHEEL_MAX_TRAVEL), WHEEL_MAX_TRAVEL)
  return {x: cap(base.x + travel.x), y: cap(base.y + travel.y)}
}

function sameFrame(a: WheelFrame, b: WheelFrame) {
  return a.center.x === b.center.x && a.center.y === b.center.y &&
    a.matrix.every((value, i) => value === b.matrix[i])
}

function anchorAxis(value: number, travel: number, leads: boolean) {
  let low = WHEEL_ANCHOR_MARGIN
  let high = 1 - WHEEL_ANCHOR_MARGIN
  if (leads && travel > 0) {
    high = Math.min(high, 1 - WHEEL_EDGE_MARGIN - WHEEL_ROOM)
  }
  else if (leads && travel < 0) {
    low = Math.max(low, WHEEL_EDGE_MARGIN + WHEEL_ROOM)
  }
  return Math.min(Math.max(value, low), high)
}

export function bindScreenTouch(options: ScreenTouchOptions): () => void {
  const {root, input, fingers, screen, scaler, control, singleTouch, screenSessionId, displayRevision
    , canPinch = () => true} = options
  const slots: number[] = []
  const slotted: Record<string, number> = Object.create(null)
  let seq = -1
  let activeGesture: 'mouse' | 'touch' | 'wheel' | null = null
  let fakePinch = false
  let lastPossiblyBuggyMouseUpEvent: MouseEvent | null = null
  let wheelFrame: WheelFrame | null = null
  let wheelFinger: Point | null = null

  /** Where the stroke went down and its first move, which it never goes back past. */
  let wheelOrigin: Point = {x: 0, y: 0}
  let wheelHeading: Point = {x: 0, y: 0}
  let wheelPending: Point = {x: 0, y: 0}

  /** Travel that waits for the next stroke while a long one winds down. */
  let wheelCarry: Point | null = null
  let wheelCursor: Point = {x: 0, y: 0}
  let wheelStrokeStart = 0
  let wheelTimer: ReturnType<typeof setTimeout> | null = null
  let wheelHolding = false

  /** How far an ancestor, such as the canvas, scales the screen. The bounds are those before it. */
  let zoom = 1

  function nextSeq(): number {
    seq += 1
    if (seq >= SEQ_CYCLE) {
      seq = 0
    }
    return seq
  }

  function createSlots() {
    for (let i = 9; i >= 0; --i) {
      slots.push(i)
    }
  }

  function resetSlots() {
    for (const id of Object.keys(slotted)) {
      delete slotted[id]
    }
    slots.length = 0
    createSlots()
  }

  function activateFinger(index: number, x: number, y: number, pressure: number) {
    const scale = 0.5 + pressure
    fingers[index]!.classList.add('active')
    fingers[index]!.style.transform = `translate3d(${x}px,${y}px,0) scale(${scale},${scale})`
  }

  function deactivateFinger(index: number) {
    fingers[index]!.classList.remove('active')
  }

  function deactivateFingers() {
    for (const finger of fingers) {
      finger.classList.remove('active')
    }
  }

  function calculateBounds() {
    const rect = root.getBoundingClientRect()
    zoom = root.offsetWidth && rect.width ? rect.width / root.offsetWidth : 1
    screen.bounds.w = root.offsetWidth
    screen.bounds.h = root.offsetHeight
    screen.bounds.x = rect.left + window.scrollX
    screen.bounds.y = rect.top + window.scrollY
  }

  function pointIn(e: {pageX: number, pageY: number}): Point {
    return {x: (e.pageX - screen.bounds.x) / zoom, y: (e.pageY - screen.bounds.y) / zoom}
  }

  function scale(x: number, y: number) {
    return (screen.inputScaler ?? scaler).coords(screen.bounds.w, screen.bounds.h, x, y, screen.rotation)
  }

  function mouseMoveListener(e: MouseEvent) {
    if (e.which === SECONDARY_BUTTON) {
      return
    }
    e.preventDefault()

    const pinch = !singleTouch && e.altKey && canPinch()
    const addGhostFinger = !fakePinch && pinch
    const deleteGhostFinger = fakePinch && !pinch

    fakePinch = pinch

    const {x, y} = pointIn(e)
    const scaled = scale(x, y)

    control.touchMove(nextSeq(), 0, scaled.xP, scaled.yP, MOUSE_PRESSURE)

    if (addGhostFinger) {
      control.touchDown(nextSeq(), 1, 1 - scaled.xP, 1 - scaled.yP, MOUSE_PRESSURE)
    }
    else if (deleteGhostFinger) {
      control.touchUp(nextSeq(), 1)
    }
    else if (fakePinch) {
      control.touchMove(nextSeq(), 1, 1 - scaled.xP, 1 - scaled.yP, MOUSE_PRESSURE)
    }

    control.touchCommit(nextSeq())

    activateFinger(0, x, y, MOUSE_PRESSURE)

    if (deleteGhostFinger) {
      deactivateFinger(1)
    }
    else if (fakePinch) {
      activateFinger(1, screen.bounds.w - x, screen.bounds.h - y, MOUSE_PRESSURE)
    }
  }

  function stopMousing() {
    activeGesture = null
    root.removeEventListener('mousemove', mouseMoveListener)
    document.removeEventListener('mouseup', mouseUpListener)
    document.removeEventListener('mouseleave', mouseUpListener)
    deactivateFingers()
    control.gestureStop(nextSeq())
  }

  function mouseUpListener(e: MouseEvent) {
    if (activeGesture !== 'mouse' || e.which === SECONDARY_BUTTON || e.button === MIDDLE_BUTTON) {
      return
    }
    e.preventDefault()

    control.touchUp(nextSeq(), 0)

    if (fakePinch) {
      control.touchUp(nextSeq(), 1)
    }

    control.touchCommit(nextSeq())

    deactivateFinger(0)

    if (fakePinch) {
      deactivateFinger(1)
    }

    stopMousing()
  }

  function measureWheelFrame(): WheelFrame | null {
    const {w, h} = screen.bounds
    if (!(w > 2 && h > 2)) {
      return null
    }
    const center = {x: w / 2, y: h / 2}
    const origin = scale(center.x, center.y)
    const right = scale(center.x + 1, center.y)
    const down = scale(center.x, center.y + 1)
    const matrix: WheelFrame['matrix'] = [right.xP - origin.xP, down.xP - origin.xP
      , right.yP - origin.yP, down.yP - origin.yP]
    if (!(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) > 0)) {
      return null
    }
    // The letterboxed image spans 1 / slope pixels along each view axis.
    const longSide = Math.max(1 / Math.max(Math.abs(matrix[0]), Math.abs(matrix[2]))
      , 1 / Math.max(Math.abs(matrix[1]), Math.abs(matrix[3])))
    return {center, origin: {x: origin.xP, y: origin.yP}, matrix, pxScale: longSide / WHEEL_SCREEN_PX}
  }

  function showWheelFinger() {
    const {center, origin, matrix: [a, b, c, d]} = wheelFrame!
    const dx = wheelFinger!.x - origin.x
    const dy = wheelFinger!.y - origin.y
    const det = a * d - b * c
    activateFinger(0, center.x + (d * dx - b * dy) / det, center.y + (a * dy - c * dx) / det, MOUSE_PRESSURE)
  }

  function clearWheelTimer() {
    if (wheelTimer !== null) {
      clearTimeout(wheelTimer)
      wheelTimer = null
    }
    wheelHolding = false
  }

  function stopWheel() {
    clearWheelTimer()
    wheelFinger = null
    activeGesture = null
    deactivateFingers()
    control.gestureStop(nextSeq())
  }

  function liftWheel() {
    control.touchUp(nextSeq(), 0)
    control.touchCommit(nextSeq())
    stopWheel()
  }

  function endWheel() {
    clearWheelTimer()
    wheelPending = {x: 0, y: 0}
    wheelCarry = null
    if (wheelFinger) {
      liftWheel()
    }
  }

  function beginWheelStroke() {
    const cursor = scale(wheelCursor.x, wheelCursor.y)
    const {x, y} = wheelPending
    const longest = Math.max(Math.abs(x), Math.abs(y))
    wheelFinger = {
      x: anchorAxis(cursor.xP, x, Math.abs(x) >= longest / 2)
      , y: anchorAxis(cursor.yP, y, Math.abs(y) >= longest / 2)
    }
    wheelStrokeStart = Date.now()
    startGesture('wheel')
    control.touchDown(nextSeq(), 0, wheelFinger.x, wheelFinger.y, MOUSE_PRESSURE)
    control.touchCommit(nextSeq())
    const kick = Math.min(1, WHEEL_KICK / longest)
    wheelOrigin = {...wheelFinger}
    wheelHeading = {x: kick * x, y: kick * y}
    wheelFinger.x += kick * x
    wheelFinger.y += kick * y
    wheelPending = {x: x * (1 - kick), y: y * (1 - kick)}
    control.touchMove(nextSeq(), 0, wheelFinger.x, wheelFinger.y, MOUSE_PRESSURE)
    control.touchCommit(nextSeq())
    showWheelFinger()
    holdWheel(WHEEL_KICK_MS, () => glideWheelFinger(wheelFinger!))
  }

  /** Wheel events only add up while the finger waits for a later frame. */
  function holdWheel(ms: number, then: () => void) {
    wheelHolding = true
    wheelTimer = setTimeout(() => {
      wheelTimer = null
      wheelHolding = false
      then()
    }, ms)
  }

  /**
   * Share of the pending travel that keeps the finger off the screen edges and from going
   * back past its first move: a stroke that ends near where it went down is replayed as a
   * tap on WDA, so a reversal rests, lifts and continues in a new stroke instead.
   */
  function wheelReach(finger: Point) {
    let share = 1
    const back = wheelPending.x * wheelHeading.x + wheelPending.y * wheelHeading.y
    if (back < 0) {
      const ahead = (finger.x - wheelOrigin.x) * wheelHeading.x + (finger.y - wheelOrigin.y) * wheelHeading.y
      const kick = wheelHeading.x * wheelHeading.x + wheelHeading.y * wheelHeading.y
      share = Math.min(share, (ahead - kick) / -back)
    }
    for (const axis of ['x', 'y'] as const) {
      const travel = wheelPending[axis]
      if (travel > 0) {
        share = Math.min(share, (1 - WHEEL_EDGE_MARGIN - finger[axis]) / travel)
      }
      else if (travel < 0) {
        share = Math.min(share, (WHEEL_EDGE_MARGIN - finger[axis]) / travel)
      }
    }
    return Math.max(share, 0)
  }

  function glideWheelFinger(finger: Point) {
    if (!wheelCarry && Date.now() - wheelStrokeStart >= WHEEL_STROKE_MS) {
      wheelCarry = {x: 0, y: 0}
    }
    const share = wheelReach(finger)
    const reach = {x: wheelPending.x * share, y: wheelPending.y * share}
    const last = Math.max(Math.abs(reach.x), Math.abs(reach.y)) <= WHEEL_LAST_STEP
    const step = last ? 1 : WHEEL_EASE
    if (reach.x || reach.y) {
      finger.x += reach.x * step
      finger.y += reach.y * step
      wheelPending = {x: wheelPending.x - reach.x * step, y: wheelPending.y - reach.y * step}
      control.touchMove(nextSeq(), 0, finger.x, finger.y, MOUSE_PRESSURE)
      control.touchCommit(nextSeq())
      showWheelFinger()
    }
    if (!last) {
      holdWheel(WHEEL_FRAME_MS, () => glideWheelFinger(finger))
    }
    else if (share < 1 || wheelCarry) {
      holdWheel(WHEEL_SETTLE_MS, () => {
        liftWheel()
        if (wheelCarry) {
          wheelPending = addTravel(wheelPending, wheelCarry)
          wheelCarry = null
        }
        advanceWheel()
      })
    }
    else {
      wheelTimer = setTimeout(endWheel, WHEEL_IDLE_MS)
    }
  }

  /** Measures the screen again; travel queued for another rotation or size is dropped. */
  function refreshWheelFrame() {
    calculateBounds()
    const frame = measureWheelFrame()
    if (!frame || !wheelFrame || !sameFrame(frame, wheelFrame)) {
      wheelPending = {x: 0, y: 0}
      wheelCarry = null
    }
    wheelFrame = frame
  }

  function advanceWheel() {
    clearWheelTimer()
    if (!wheelFinger) {
      refreshWheelFrame()
      if (Math.max(Math.abs(wheelPending.x), Math.abs(wheelPending.y)) < WHEEL_START) {
        wheelTimer = setTimeout(endWheel, WHEEL_FORGET_MS)
        return
      }
      beginWheelStroke()
    }
    else {
      glideWheelFinger(wheelFinger)
    }
  }

  function wheelListener(e: WheelEvent) {
    // Chrome reports a trackpad pinch as a wheel event with Ctrl held.
    if (e.ctrlKey) {
      return
    }
    e.preventDefault()
    if (activeGesture !== 'wheel') {
      if (activeGesture) {
        return
      }
      refreshWheelFrame()
    }
    if (!wheelFrame) {
      return
    }
    wheelCursor = pointIn(e)
    const delta = wheelPixels(e)
    // The finger drags the content, so it moves against the scroll direction.
    const x = -delta.x * wheelFrame.pxScale
    const y = -delta.y * wheelFrame.pxScale
    const [a, b, c, d] = wheelFrame.matrix
    const travel = {x: a * x + b * y, y: c * x + d * y}
    if (wheelCarry) {
      wheelCarry = addTravel(wheelCarry, travel)
    }
    else {
      wheelPending = addTravel(wheelPending, travel)
    }
    if (!wheelHolding) {
      advanceWheel()
    }
  }

  function startGesture(kind: 'mouse' | 'touch' | 'wheel') {
    activeGesture = kind
    if (displayRevision) {
      control.gestureStart(nextSeq(), undefined, displayRevision)
    }
    else if (screenSessionId) {
      control.gestureStart(nextSeq(), screenSessionId)
    }
    else {
      control.gestureStart(nextSeq())
    }
  }

  function mouseDownListener(e: MouseEvent) {
    // The middle button drags the canvas that the screen may be on
    if (e.which === SECONDARY_BUTTON || e.button === MIDDLE_BUTTON) {
      return
    }
    if (activeGesture === 'wheel') {
      endWheel()
    }
    if (activeGesture) {
      return
    }
    e.preventDefault()
    const pinch = e.altKey && canPinch()
    if (singleTouch && pinch) {
      return
    }

    fakePinch = pinch

    calculateBounds()
    startGesture('mouse')
    input.focus({preventScroll: true})

    const {x, y} = pointIn(e)
    const scaled = scale(x, y)

    control.touchDown(nextSeq(), 0, scaled.xP, scaled.yP, MOUSE_PRESSURE)

    if (fakePinch) {
      control.touchDown(nextSeq(), 1, 1 - scaled.xP, 1 - scaled.yP, MOUSE_PRESSURE)
    }

    control.touchCommit(nextSeq())

    activateFinger(0, x, y, MOUSE_PRESSURE)

    if (fakePinch) {
      activateFinger(1, screen.bounds.w - x, screen.bounds.h - y, MOUSE_PRESSURE)
    }

    root.addEventListener('mousemove', mouseMoveListener)
    document.addEventListener('mouseup', mouseUpListener)
    document.addEventListener('mouseleave', mouseUpListener)

    if (lastPossiblyBuggyMouseUpEvent && lastPossiblyBuggyMouseUpEvent.timeStamp > e.timeStamp) {
      mouseUpListener(lastPossiblyBuggyMouseUpEvent)
    }
    else {
      lastPossiblyBuggyMouseUpEvent = null
    }
  }

  function mouseUpBugWorkaroundListener(e: MouseEvent) {
    lastPossiblyBuggyMouseUpEvent = e
  }

  function touchMoveListener(e: TouchEvent) {
    e.preventDefault()
    if (singleTouch && e.touches.length > 1) {
      cancelGesture()
      return
    }

    for (const touch of Array.from(e.changedTouches)) {
      const slot = slotted[touch.identifier]
      if (typeof slot !== 'undefined') {
        const {x, y} = pointIn(touch)
        const pressure = touch.force || 0.5
        const scaled = scale(x, y)

        control.touchMove(nextSeq(), slot, scaled.xP, scaled.yP, pressure)
        activateFinger(slot, x, y, pressure)
      }
    }

    control.touchCommit(nextSeq())
  }

  function stopTouching() {
    activeGesture = null
    root.removeEventListener('touchmove', touchMoveListener)
    document.removeEventListener('touchend', touchEndListener)
    document.removeEventListener('touchleave', touchEndListener)
    document.removeEventListener('touchcancel', touchCancelListener)
    deactivateFingers()
    control.gestureStop(nextSeq())
  }

  function cancelGesture() {
    if (!activeGesture) {
      return
    }
    // Release the current sequenced gesture when the local pointer is cancelled.
    control.touchReset(nextSeq())
    if (activeGesture === 'mouse') {
      lastPossiblyBuggyMouseUpEvent = null
      stopMousing()
    }
    else if (activeGesture === 'wheel') {
      wheelPending = {x: 0, y: 0}
      wheelCarry = null
      stopWheel()
    }
    else {
      resetSlots()
      stopTouching()
    }
  }

  function touchCancelListener(e: TouchEvent) {
    if (Array.from(e.changedTouches).some(touch => touch.identifier in slotted)) {
      cancelGesture()
    }
  }

  function touchEndListener(event: Event) {
    const e = event as TouchEvent
    let foundAny = false

    for (const touch of Array.from(e.changedTouches)) {
      const slot = slotted[touch.identifier]
      if (typeof slot !== 'undefined') {
        delete slotted[touch.identifier]
        slots.push(slot)
        control.touchUp(nextSeq(), slot)
        deactivateFinger(slot)
        foundAny = true
      }
    }

    if (foundAny) {
      control.touchCommit(nextSeq())
      if (!Object.keys(slotted).length) {
        stopTouching()
      }
    }
  }

  function touchStartListener(e: TouchEvent) {
    e.preventDefault()
    if (singleTouch && e.touches.length !== 1) {
      if (activeGesture === 'touch') {
        cancelGesture()
      }
      return
    }

    calculateBounds()

    if (e.touches.length === e.changedTouches.length) {
      cancelGesture()
      startGesture('touch')
    }
    if (activeGesture !== 'touch') {
      return
    }

    const currentTouches: Record<string, number> = Object.create(null)
    for (const touch of Array.from(e.touches)) {
      currentTouches[touch.identifier] = 1
    }

    if (Object.keys(slotted).some((id) => !(id in currentTouches))) {
      resetSlots()
      control.touchReset(nextSeq())
      deactivateFingers()
    }

    if (!slots.length) {
      throw new Error('Ran out of multitouch slots')
    }

    for (const touch of Array.from(e.changedTouches)) {
      const slot = slots.pop() as number
      const {x, y} = pointIn(touch)
      const pressure = touch.force || 0.5
      const scaled = scale(x, y)

      slotted[touch.identifier] = slot
      control.touchDown(nextSeq(), slot, scaled.xP, scaled.yP, pressure)
      activateFinger(slot, x, y, pressure)
    }

    root.addEventListener('touchmove', touchMoveListener, {passive: false})
    document.addEventListener('touchend', touchEndListener)
    document.addEventListener('touchleave', touchEndListener)
    document.addEventListener('touchcancel', touchCancelListener)

    control.touchCommit(nextSeq())
  }

  root.addEventListener('touchstart', touchStartListener, {passive: false})
  root.addEventListener('mousedown', mouseDownListener)
  root.addEventListener('mouseup', mouseUpBugWorkaroundListener)
  root.addEventListener('wheel', wheelListener, {passive: false})
  window.addEventListener('blur', cancelGesture)

  createSlots()

  return () => {
    cancelGesture()
    clearWheelTimer()
    wheelPending = {x: 0, y: 0}
    wheelCarry = null
    root.removeEventListener('wheel', wheelListener)
    root.removeEventListener('touchstart', touchStartListener)
    root.removeEventListener('mousedown', mouseDownListener)
    root.removeEventListener('mouseup', mouseUpBugWorkaroundListener)
    window.removeEventListener('blur', cancelGesture)
  }
}
