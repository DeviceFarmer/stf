import type {Device} from '@/core/devices/types'
import {canViewDevice, hasControlAccess, isAutomated} from '@/core/devices/enhance'
import {scalingCoordinator, type ScalingCoordinator} from '@/core/scaling'
import {rotator} from './rotator'
import {startHevcScreen, supportsAndroidH264, supportsHevcScreen} from './screen-hevc'
import {startMseH264Screen, supportsMseH264} from './screen-h264-mse'
import {createScreenRecorder, type RecordingCallbacks, type ScreenRecorder} from './screen-recorder'
import type {AndroidDisplayTarget, FoldablePostureMode} from '../../../../../../lib/types/android-display'
import {isFoldablePostureMode} from '../../../../../../lib/util/displayutil'

export interface ScreenBounds {
  x: number
  y: number
  w: number
  h: number
}

export interface ScreenGeometry {
  rotation: number
  bounds: ScreenBounds
  inputScaler?: ScalingCoordinator
}

export type DisplayError = false | 'hevc-unsupported' | 'coredevice-unsupported' |
  'hevc-unavailable' | 'hevc-locked' | 'hevc-insecure' | 'hevc-automation'
export type ScreenStreamStatus = 'reconnecting' | 'disconnected' | 'offline' | null

// null until the first Android frame of a connection is drawn
export type AndroidScreenCodec = 'h264' | 'jpeg' | null

export interface AndroidDisplayState {
  selected: AndroidDisplayTarget
  singleTouch: boolean
  posture?: FoldablePostureMode
  projection?: true
}

export interface ScreenStreamOptions {
  url: string
  root: HTMLElement
  positioner: HTMLElement
  canvas: HTMLCanvasElement
  screen: ScreenGeometry
  wdaScreen: boolean
  getDevice: () => Device
  isShown: () => boolean

  // Whether it is not shown for now only, and keeps the last frame until the next one.
  isPaused?: () => boolean
  canControl: () => boolean
  onDisplayError: (error: DisplayError) => void
  onFirstFrame: () => void
  onInputReady: (sessionId: string | null) => void
  onWdaInputReady: (ready: boolean) => void
  onStatusChange: (status: ScreenStreamStatus) => void
  onAndroidDisplay?: (state: AndroidDisplayState | null) => void
  onAndroidInputReady?: (revision: string | null) => void
  onFoldSwitchInterrupted?: () => void
  onAndroidCodec?: (codec: AndroidScreenCodec) => void
  // whether the device unit offers the sound of the device, on this same URL
  onAndroidAudio?: (available: boolean) => void
}

export interface FoldSwitchScreen {
  prepareFoldSwitch: (mode: FoldablePostureMode) => boolean
  acceptFoldSwitch: (revision: string) => void
  cancelFoldSwitch: () => void
}

export interface RecordableScreen {
  // Returns false if the screen is not streaming H.264.
  startRecording: (callbacks: RecordingCallbacks) => boolean
  stopRecording: () => void
}

export interface ScreenStream extends FoldSwitchScreen, RecordableScreen {
  checkEnabled: () => void
  resize: () => void
  retry: () => void
  stop: () => void
}

interface BoundSize {
  w: number
  h: number
}

interface FoldSwitch {
  previousRevision: string
  mode: FoldablePostureMode
  revision: string | null
  observedRevisions: Set<string>
  frame: {revision: string, data: Blob} | null
}

const MAX_HEVC_RETRIES = 3
const FOLD_TRANSITION_MS = 250
// outer bound from `on` to the first decoded H.264 frame
const H264_START_TIMEOUT_MS = 10000
// The longest an H.264 frame waits for the rotation that matches its shape. A device whose rotation
// never arrives still gets its frames drawn, as before the wait.
const H264_ROTATION_HOLD_MS = 1500

const streamOptions = {
  autoScaleForRetina: true
  , density: Math.max(1, Math.min(1.5, window.devicePixelRatio || 1))
  , minscale: 0.36
}

function vendorBackingStorePixelRatio(g: CanvasRenderingContext2D): number {
  const vendor = g as unknown as Record<string, number | undefined>
  return vendor.webkitBackingStorePixelRatio ||
    vendor.mozBackingStorePixelRatio ||
    vendor.msBackingStorePixelRatio ||
    vendor.oBackingStorePixelRatio ||
    vendor.backingStorePixelRatio || 1
}

function isSideways(rotation: number): boolean {
  return rotation === 90 || rotation === 270
}

function screenCodecOverride(): string | null {
  try {
    return localStorage.getItem('stf.screenCodec')
  }
  catch {
    return null
  }
}

// Decoded frames are upright and scaled, with dimensions aligned to 8 pixels.
function frameMatchesDisplay(
  frameWidth: number, frameHeight: number, display: {width: number, height: number, rotation: number}
): boolean {
  const width = isSideways(display.rotation) ? display.height : display.width
  const height = isSideways(display.rotation) ? display.width : display.height
  return Math.abs(frameWidth * height - frameHeight * width) <= 8 * (width + height)
}

function h264HeaderSize(header: string): {width: number, height: number} | null {
  try {
    const {width, height} = JSON.parse(header) as {width?: unknown; height?: unknown}
    return typeof width === 'number' && typeof height === 'number' ? {width, height} : null
  }
  catch {
    return null
  }
}

function h264HeaderKey(header: string): string {
  try {
    const {codec, width, height} = JSON.parse(header) as {codec?: unknown; width?: unknown; height?: unknown}
    return JSON.stringify([codec, width, height])
  }
  catch {
    return header
  }
}

function isDisplayTarget(target: AndroidDisplayTarget | null | undefined): target is AndroidDisplayTarget {
  return !!target && target.id === 0 &&
    Number.isSafeInteger(target.width) && target.width > 0 &&
    Number.isSafeInteger(target.height) && target.height > 0 &&
    [0, 90, 180, 270].includes(target.rotation) &&
    typeof target.revision === 'string' && /^[a-z0-9-]{1,64}$/i.test(target.revision)
}

export function startScreenStream(options: ScreenStreamOptions): ScreenStream {
  const {root, positioner, canvas, screen, wdaScreen, getDevice} = options
  const g = canvas.getContext('2d') as CanvasRenderingContext2D
  const devicePixelRatio = window.devicePixelRatio || 1
  const frontBackRatio = devicePixelRatio / vendorBackingStorePixelRatio(g)

  let ws: WebSocket | null = null
  let finishHevcClose: (() => void) | null = null
  let stopped = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryAttempt = 0
  let hevcRequested = false
  let awaitingLockStatus = false
  let observedAutomation = false
  let hevcInput: 'waiting' | 'available' | 'requested' | 'ready' = 'waiting'
  let hevc: ReturnType<typeof startHevcScreen> | null = null
  let wdaInputReady = false
  let androidDisplay: AndroidDisplayTarget | null = null
  let foldPosture: FoldablePostureMode | null = null
  let revisionedProjection = false
  let foldSwitch: FoldSwitch | null = null
  let drawnFoldFrame: {display: AndroidDisplayTarget, reservationId: string} | null = null
  let cancelFoldTransition: (() => void) | null = null
  // Legacy Android providers send frames without a display revision.
  let appliedDisplay: string | null | undefined
  let androidInputReady: string | null = null
  // The Android codec of the current socket; 'pending' while browser support is checked.
  let androidCodec: 'pending' | 'h264' | 'jpeg' = 'jpeg'
  let h264: ReturnType<typeof startHevcScreen> | null = null
  let h264Header: string | null = null
  let h264Size: {width: number, height: number} | null = null
  let recorder: ScreenRecorder | null = null
  let shownCodec: AndroidScreenCodec = null
  // Media Source Extensions play H.264 where WebCodecs is missing (a non-secure context).
  let h264Mse = false
  let h264StartBound: ReturnType<typeof setTimeout> | undefined
  // Without `displays` (a device that doesn't fold), the latest H.264 frame whose shape doesn't
  // match the device's rotation yet: scrcpy sends the new orientation before STF reports it.
  let heldH264: {image: HTMLCanvasElement, width: number, height: number} | null = null
  // when frames started to wait for a rotation, and the timer that draws the last one at the bound
  let holdSince: number | null = null
  let holdTimer: ReturnType<typeof setTimeout> | undefined
  // the device rotation the H.264 stream was last checked against
  let h264Rotation: number | null = null

  let adjustedBoundSize: BoundSize | null = null
  let lastSize: string | null = null
  let androidSubscribed = false
  let canvasAspect = 1
  let parentAspect = 1
  let displayError: DisplayError = false
  let framesDrawn = 0
  let framesReceived = 0
  let newestDrawnFrame = 0
  let frameGeneration = 0
  let transportLost = false
  // Who held the device when the Android socket was opened. A provider that checks access refuses
  // or closes the socket on an ownership change; the next change opens it again.
  let connectedAccess: string | null = null
  let reconnectingAndroid = false
  let streamStatus: ScreenStreamStatus = null

  function isOpen(): boolean {
    return ws !== null && ws.readyState === WebSocket.OPEN
  }

  function sendSize() {
    if (!isIPhone() && ws && isOpen() && adjustedBoundSize) {
      const revision = revisionedProjection && androidDisplay ? `${androidDisplay.revision} ` : ''
      if (revision && !androidSubscribed) {
        return
      }
      const message = `size ${revision}${adjustedBoundSize.w}x${adjustedBoundSize.h}`
      if (message !== lastSize) {
        ws.send(message)
        lastSize = message
      }
    }
  }

  function setDisplayError(error: DisplayError) {
    if (displayError === error) {
      return
    }
    displayError = error
    options.onDisplayError(error)
    updateStatus()
  }

  function updateStatus() {
    const device = getDevice()
    let next: ScreenStreamStatus = null
    if (!stopped && options.isShown() && !document.hidden && !displayError &&
      (hasControlAccess(device) || isAutomated(device))) {
      if (!device.present || device.status !== 3 || !device.ready) {
        transportLost = true
        next = 'offline'
      }
      else if (transportLost) {
        next = device.platform === 'iOS' || reconnectingAndroid ? 'reconnecting' : 'disconnected'
      }
    }
    if (next !== streamStatus) {
      streamStatus = next
      options.onStatusChange(next)
    }
  }

  function setAndroidInputReady(revision: string | null) {
    if (androidInputReady !== revision) {
      androidInputReady = revision
      options.onAndroidInputReady?.(revision)
    }
  }

  function isPaused(): boolean {
    return !stopped && options.isPaused?.() === true && canViewDevice(getDevice()) && root.classList.contains('has-frame')
  }

  function clearFrame(keepFoldFrame = false) {
    if (wdaInputReady) {
      wdaInputReady = false
      options.onWdaInputReady(false)
    }
    setAndroidInputReady(null)
    frameGeneration += 1
    cancelFoldTransition?.()
    if (!keepFoldFrame) {
      if (foldSwitch) {
        foldSwitch = null
        options.onFoldSwitchInterrupted?.()
      }
      if (isPaused()) {
        root.classList.add('stale')
        return
      }
      drawnFoldFrame = null
      g.clearRect(0, 0, canvas.width, canvas.height)
      root.classList.remove('has-frame', 'stale')
    }
  }

  function adjustBoundedSize(w: number, h: number): BoundSize {
    const display = androidDisplay ?? getDevice().display
    const displayWidth = display ? display.width : 0
    const displayHeight = display ? display.height : 0
    let sw = w * streamOptions.density
    let sh = h * streamOptions.density
    let f = displayWidth * streamOptions.minscale

    if (sw < f) {
      sw *= f / sw
      sh *= f / sh
    }

    f = displayHeight * streamOptions.minscale
    if (sh < f) {
      sw *= f / sw
      sh *= f / sh
    }

    const fitsDisplay = displayWidth && displayHeight ?
      Math.min(1, Math.max(displayWidth / sw, displayHeight / sh)) :
      1

    return {w: Math.ceil(sw * fitsDisplay), h: Math.ceil(sh * fitsDisplay)}
  }

  function updateBounds(): boolean {
    const w = screen.bounds.w = root.offsetWidth
    const h = screen.bounds.h = root.offsetHeight

    if (!w || !h) {
      return false
    }

    adjustedBoundSize = isSideways(screen.rotation) ? adjustBoundedSize(h, w) : adjustBoundedSize(w, h)
    sendSize()
    return true
  }

  function shouldViewScreen(): boolean {
    return options.isShown() && canViewDevice(getDevice()) && !document.hidden
  }

  function shouldUpdateScreen(): boolean {
    return shouldViewScreen() && isOpen() &&
      (!isIPhone() || (wdaScreen ? canControlIPhone() : !isLockedIPhone() && !isAutomated(getDevice())))
  }

  function isIPhone(): boolean {
    return getDevice().platform === 'iOS'
  }

  function isLockedIPhone(): boolean {
    return isIPhone() && getDevice().ios?.locked === true
  }

  function canControlIPhone(): boolean {
    const device = getDevice()
    return isIPhone() && hasControlAccess(device) && !isAutomated(device) && options.canControl()
  }

  function requestHevcInput() {
    if (hevcInput === 'available' && canControlIPhone() && ws && isOpen()) {
      hevcInput = 'requested'
      ws.send('hevc ready')
    }
  }

  function closeHevc() {
    if (hevcInput === 'ready') {
      options.onInputReady(null)
    }
    hevcInput = 'waiting'
    hevcRequested = false
    hevc?.close()
    hevc = null
    delete screen.inputScaler
  }

  function closeSocket(waitForClose = false) {
    if (ws) {
      const socket = ws
      ws = null
      socket.onerror = socket.onclose = socket.onmessage = socket.onopen = null
      if (waitForClose) {
        // Wait for the peer to receive the preceding `off` before opening a new stream.
        const finish = () => {
          if (finishHevcClose === finish) {
            clearTimeout(deadline)
            socket.onclose = null
            finishHevcClose = null
            if (!stopped) {
              queueMicrotask(checkIosEnabled)
            }
          }
        }
        const deadline = setTimeout(finish, 1000)
        finishHevcClose = socket.onclose = finish
      }
      socket.close()
    }
  }

  function cancelRetry() {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function closeIosConnection() {
    const waitForClose = hevcRequested
    if (ws) {
      if ((hevcRequested || wdaScreen) && isOpen()) {
        ws.send('off')
      }
      transportLost ||= !isPaused() && (hevc !== null || wdaInputReady)
      clearFrame()
    }
    closeHevc()
    cancelRetry()
    closeSocket(waitForClose)
  }

  function iosBlock(): DisplayError | undefined {
    if (!shouldViewScreen()) {
      return false
    }
    if (isAutomated(getDevice())) {
      return 'hevc-automation'
    }
    if (wdaScreen) {
      return canControlIPhone() ? undefined : false
    }
    if (isLockedIPhone()) {
      return 'hevc-locked'
    }
    if (window.isSecureContext === false) {
      return 'hevc-insecure'
    }
    if (!supportsHevcScreen()) {
      return 'hevc-unsupported'
    }
    return undefined
  }

  function checkIosEnabled() {
    if (stopped) {
      return
    }
    const block = iosBlock()
    if (typeof block !== 'undefined') {
      observedAutomation = block === 'hevc-automation'
      awaitingLockStatus = false
      closeIosConnection()
      retryAttempt = 0
      setDisplayError(block)
      updateStatus()
      return
    }
    if (displayError === 'hevc-locked' || (observedAutomation && displayError === 'hevc-automation')) {
      setDisplayError(false)
    }
    observedAutomation = false
    if (!ws && awaitingLockStatus && getDevice().ios?.locked === false) {
      awaitingLockStatus = false
      retryAttempt = 0
      cancelRetry()
      if (displayError === 'hevc-unavailable') {
        setDisplayError(false)
      }
    }
    if ((hevcInput === 'requested' || hevcInput === 'ready') && !canControlIPhone()) {
      closeIosConnection()
    }
    updateStatus()
    if (!displayError && updateBounds() && !ws && !finishHevcClose && !retryTimer) {
      connect()
    }
    requestHevcInput()
  }

  function accessKey() {
    const device = getDevice()
    return JSON.stringify([device.owner?.email, device.owner?.reservationId, device.using
      , device.adminAccess, device.usage])
  }

  function checkEnabled() {
    if (isIPhone()) {
      checkIosEnabled()
      return
    }
    if (!ws && !stopped && !displayError && shouldViewScreen() && accessKey() !== connectedAccess) {
      reconnectingAndroid = true
      connect()
    }
    followDeviceRotation()
    const newEnabled = shouldUpdateScreen()
    updateStatus()
    if (newEnabled === androidSubscribed) {
      updateBounds()
    }
    else if (newEnabled) {
      // `h264` must reach the device before the first `on`.
      if (!updateBounds() || !ws || androidCodec === 'pending') {
        return
      }
      ws.send('on')
      androidSubscribed = true
      armH264StartBound(ws)
      sendSize()
    }
    else {
      androidSubscribed = false
      if (revisionedProjection) {
        lastSize = null
      }
      // The device replays the header on the next `on`.
      closeH264()
      clearFrame()
      if (ws && isOpen()) {
        ws.send('off')
      }
    }
  }

  function maybeFlipLetterbox() {
    root.classList.toggle('letterboxed', parentAspect < canvasAspect)
  }

  const cachedScreen: ScreenGeometry = {rotation: 0, bounds: {x: 0, y: 0, w: 0, h: 0}}
  let cachedImageWidth = 0
  let cachedImageHeight = 0
  let cachedImageScale = 0
  let cssRotation = 0
  let alwaysUpright = false

  function applyQuirks(banner: {quirks: {alwaysUpright: boolean}}) {
    if (alwaysUpright !== banner.quirks.alwaysUpright) {
      // the next frame may have the same size but needs the other layout
      cachedImageWidth = 0
    }
    alwaysUpright = banner.quirks.alwaysUpright
    root.classList.toggle('quirk-always-upright', alwaysUpright)
  }

  function canKeepFoldFrame() {
    const reservationId = getDevice().owner?.reservationId
    return foldPosture !== null && !!reservationId && reservationId === drawnFoldFrame?.reservationId &&
      options.canControl() && shouldUpdateScreen()
  }

  function updateAndroidDisplay(state: AndroidDisplayState) {
    const target = state?.selected
    if (typeof target?.id === 'number' && target.id !== 0) {
      // An earlier preview may still stream a secondary display. Never mark its frames
      // ready for input on the primary display.
      androidDisplay = null
      foldPosture = null
      root.classList.remove('revisioned-rotation')
      appliedDisplay = null
      transportLost = true
      clearFrame()
      options.onAndroidDisplay?.(null)
      updateStatus()
      return
    }
    if (!isDisplayTarget(target) || typeof state.singleTouch !== 'boolean') {
      return
    }
    foldPosture = isFoldablePostureMode(state.posture) ? state.posture : null
    revisionedProjection = state.projection === true
    root.classList.toggle('revisioned-rotation', revisionedProjection || foldPosture !== null)
    const displayChanged = androidDisplay?.revision !== target.revision
    if (displayChanged) {
      appliedDisplay = null
      clearFrame(canKeepFoldFrame())
      androidDisplay = target
      foldSwitch?.observedRevisions.add(target.revision)
      screen.rotation = target.rotation
      screen.inputScaler = scalingCoordinator(target.width, target.height)
    }
    updateBounds()
    options.onAndroidDisplay?.({
      selected: target
    , singleTouch: state.singleTouch
    , ...(foldPosture ? {posture: foldPosture} : {})
    , ...(revisionedProjection ? {projection: true} : {})
    })
    // Frames for the new display may already have been dropped, and a static
    // screen sends no more. A panel switch asks once it is confirmed instead.
    if (displayChanged && !foldSwitch) {
      requestH264Keyframe()
    }
  }

  function hasImageAreaChanged(width: number, height: number, scale: number): boolean {
    return cachedScreen.bounds.w !== screen.bounds.w ||
      cachedScreen.bounds.h !== screen.bounds.h ||
      cachedImageWidth !== width ||
      cachedImageHeight !== height ||
      cachedImageScale !== scale ||
      cachedScreen.rotation !== screen.rotation
  }

  function updateImageArea(width: number, height: number, scale: number) {
    if (!hasImageAreaChanged(width, height, scale)) {
      return
    }

    cachedImageWidth = width
    cachedImageHeight = height
    cachedImageScale = scale

    if (streamOptions.autoScaleForRetina) {
      canvas.width = cachedImageWidth * scale
      canvas.height = cachedImageHeight * scale
      g.scale(scale, scale)
    }
    else {
      canvas.width = cachedImageWidth
      canvas.height = cachedImageHeight
    }

    cssRotation += rotator(cachedScreen.rotation, screen.rotation)
    canvas.style.transform = `rotate(${cssRotation}deg)`

    cachedScreen.bounds.h = screen.bounds.h
    cachedScreen.bounds.w = screen.bounds.w
    cachedScreen.rotation = screen.rotation

    if (isSideways(screen.rotation) && !alwaysUpright) {
      canvasAspect = height / width
      root.classList.add('rotated')
    }
    else {
      canvasAspect = width / height
      root.classList.remove('rotated')
    }

    positioner.style.transform = alwaysUpright ? `rotate(${-cssRotation}deg)` : ''

    maybeFlipLetterbox()
  }

  function drawImage(image: CanvasImageSource, width: number, height: number, scale = frontBackRatio) {
    updateImageArea(width, height, scale)
    g.drawImage(image, 0, 0, width, height)
    transportLost = false
    reconnectingAndroid = false
    if (displayError) {
      setDisplayError(false)
    }
    updateStatus()
    root.classList.add('has-frame')
    root.classList.remove('stale')
    if (framesDrawn++ === 0) {
      options.onFirstFrame()
    }
  }

  function snapshotFoldFrame(display: AndroidDisplayTarget): HTMLCanvasElement | null {
    const previous = drawnFoldFrame?.display
    if (!previous ||
      (previous.width === display.width && previous.height === display.height) ||
      !canKeepFoldFrame() ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof canvas.animate !== 'function' ||
      !canvas.offsetWidth || !canvas.offsetHeight) {
      return null
    }

    // Freeze the old layout outside .positioner, whose sizing and rotation will change.
    const snapshot = document.createElement('canvas')
    const context = snapshot.getContext('2d')
    if (!context) {
      return null
    }
    snapshot.width = canvas.width
    snapshot.height = canvas.height
    context.drawImage(canvas, 0, 0)
    snapshot.className = 'fold-transition-frame'
    snapshot.setAttribute('aria-hidden', 'true')

    const rect = canvas.getBoundingClientRect()
    const bounds = root.getBoundingClientRect()
    const transforms = [positioner, canvas].map(element => getComputedStyle(element).transform)
      .filter(transform => transform && transform !== 'none')
    Object.assign(snapshot.style, {
      width: `${canvas.offsetWidth}px`
    , height: `${canvas.offsetHeight}px`
    , left: `${rect.left - bounds.left + (rect.width - canvas.offsetWidth) / 2}px`
    , top: `${rect.top - bounds.top + (rect.height - canvas.offsetHeight) / 2}px`
    , transform: transforms.join(' ')
    })
    return snapshot
  }

  function fadeFoldFrame(snapshot: HTMLCanvasElement, ready: () => void) {
    root.append(snapshot)
    const options = {duration: FOLD_TRANSITION_MS, easing: 'ease-in-out'}
    const incoming = canvas.animate([{opacity: 0}, {opacity: 1}], options)
    const outgoing = snapshot.animate([{opacity: 1}, {opacity: 0}], {...options, fill: 'forwards'})
    const dispose = () => {
      outgoing.onfinish = null
      outgoing.cancel()
      incoming.cancel()
      snapshot.remove()
      cancelFoldTransition = null
    }
    cancelFoldTransition = dispose
    outgoing.onfinish = () => {
      dispose()
      ready()
    }
  }

  function prepareFoldSwitch(mode: FoldablePostureMode) {
    if (foldSwitch || !androidInputReady || !canKeepFoldFrame()) {
      return false
    }
    foldSwitch = {previousRevision: androidInputReady, mode, revision: null
      , observedRevisions: new Set([androidInputReady]), frame: null}
    clearFrame(true)
    return true
  }

  function drawBufferedFoldFrame(frame: FoldSwitch['frame']) {
    if (frame && ws && shouldUpdateScreen() && frame.revision === appliedDisplay &&
      frame.revision === androidDisplay?.revision) {
      drawFrame(frame.data, ws)
    }
  }

  function acceptedFoldRevision(request: FoldSwitch): string | null {
    // Follow hinge can move again while the command reply and screen are in flight.
    // Only follow a newer revision once the acknowledged one appeared in this stream.
    if (request.mode === 'sensor' && foldPosture === 'sensor' && request.revision &&
        request.observedRevisions.has(request.revision) && androidDisplay) {
      return androidDisplay.revision
    }
    return request.revision
  }

  function acceptFoldSwitch(revision: string) {
    if (!foldSwitch) {
      return
    }
    const {previousRevision, frame} = foldSwitch
    foldSwitch.revision = revision
    const acceptedRevision = acceptedFoldRevision(foldSwitch)
    if (acceptedRevision === previousRevision && acceptedRevision === appliedDisplay &&
      acceptedRevision === androidDisplay?.revision && canKeepFoldFrame()) {
      foldSwitch = null
      setAndroidInputReady(acceptedRevision)
      drawBufferedFoldFrame(frame)
      return
    }
    foldSwitch.frame = null
    if (frame?.revision === acceptedRevision) {
      drawBufferedFoldFrame(frame)
    }
    // Decoded frames are not buffered, and a static screen sends no more.
    requestH264Keyframe()
  }

  function cancelFoldSwitch() {
    if (!foldSwitch) {
      return
    }
    const {frame} = foldSwitch
    foldSwitch = null
    cancelFoldTransition?.()
    if (appliedDisplay && appliedDisplay === androidDisplay?.revision &&
      appliedDisplay === drawnFoldFrame?.display.revision && canKeepFoldFrame()) {
      setAndroidInputReady(appliedDisplay)
    }
    drawBufferedFoldFrame(frame)
    requestH264Keyframe()
  }

  function presentAndroidFrame(image: CanvasImageSource, width: number, height: number) {
    const generation = frameGeneration
    const display = androidDisplay && androidInputReady !== androidDisplay.revision && !cancelFoldTransition ?
      androidDisplay : null
    const snapshot = display ? snapshotFoldFrame(display) : null
    drawImage(image, width, height)
    if (display) {
      const reservationId = getDevice().owner?.reservationId
      drawnFoldFrame = foldPosture && reservationId ? {display, reservationId} : null
      const ready = () => {
        if (generation === frameGeneration && shouldUpdateScreen() &&
          reservationId === getDevice().owner?.reservationId) {
          foldSwitch = null
          setAndroidInputReady(display.revision)
        }
      }
      if (snapshot) {
        fadeFoldFrame(snapshot, ready)
      }
      else {
        ready()
      }
    }
  }

  function canDrawJpeg(): boolean {
    // Legacy Android providers send frames without a display revision.
    return shouldUpdateScreen() &&
      (typeof appliedDisplay === 'undefined' || appliedDisplay === androidDisplay?.revision)
  }

  function showCodec(codec: AndroidScreenCodec) {
    if (shownCodec !== codec) {
      shownCodec = codec
      options.onAndroidCodec?.(codec)
    }
  }

  function endRecording(reason: 'user' | 'interrupted') {
    recorder?.stop(reason, performance.now())
  }

  function startRecording(callbacks: RecordingCallbacks): boolean {
    if (!h264 || shownCodec !== 'h264' || recorder) {
      return false
    }
    recorder = createScreenRecorder(() => h264Size, {
      ...callbacks
    , onEnd: (reason, parts) => {
        recorder = null
        callbacks.onEnd(reason, parts)
      }
    })
    // A file starts with a keyframe, and a still screen sends none by itself.
    requestH264Keyframe()
    return true
  }

  function closeH264() {
    // The stream is gone, so save what was recorded.
    endRecording('interrupted')
    showCodec(null)
    endH264Hold()
    h264Rotation = null
    clearH264StartBound()
    h264?.close()
    h264 = null
    h264Header = null
  }

  // A device that never sends a header (scrcpy keeps failing to start) would
  // leave the screen black until it gives up. Bound the wait for the first
  // decoded frame; the 6 s decoder watchdog only starts with a header.
  function armH264StartBound(socket: WebSocket) {
    clearH264StartBound()
    if (androidCodec !== 'h264') {
      return
    }
    h264StartBound = setTimeout(() => {
      h264StartBound = undefined
      if (ws === socket && androidCodec === 'h264' && androidSubscribed) {
        fallBackToJpeg(socket, true)
      }
    }, H264_START_TIMEOUT_MS)
  }

  function clearH264StartBound() {
    clearTimeout(h264StartBound)
    h264StartBound = undefined
  }

  // The device's rotation, for a device that doesn't fold: there, the device record is the only
  // source, and it follows a rotation later than the frames do.
  function deviceRotation() {
    const display = getDevice().display
    return display && display.width > 0 && display.height > 0 &&
      [0, 90, 180, 270].includes(display.rotation) ? display : null
  }

  // Keeps a frame whose shape doesn't match the device's rotation, drawn once the rotation catches
  // up. Returns false for a frame to draw now, with the screen turned to the current rotation.
  function holdH264Frame(image: CanvasImageSource, width: number, height: number): boolean {
    const display = deviceRotation()
    if (!display) {
      return false
    }
    h264Rotation = display.rotation
    if (frameMatchesDisplay(width, height, display)) {
      endH264Hold()
      screen.rotation = display.rotation
      return false
    }
    if (holdSince === null) {
      holdSince = performance.now()
      holdTimer = setTimeout(drawHeldH264Frame, H264_ROTATION_HOLD_MS)
    }
    else if (performance.now() - holdSince >= H264_ROTATION_HOLD_MS) {
      // Drawn now: the timer must not paint the older copy over it. Keep holdSince, so later
      // frames are drawn at once too.
      clearTimeout(holdTimer)
      holdTimer = undefined
      heldH264 = null
      return false
    }
    // Decoded frames are closed after this callback, so keep a copy.
    const copy = heldH264?.image ?? document.createElement('canvas')
    copy.width = width
    copy.height = height
    copy.getContext('2d')?.drawImage(image, 0, 0, width, height)
    heldH264 = {image: copy, width, height}
    return true
  }

  function endH264Hold() {
    clearTimeout(holdTimer)
    holdTimer = undefined
    holdSince = null
    heldH264 = null
  }

  function drawHeld(rotation: number | null) {
    const held = heldH264
    heldH264 = null
    if (held && h264 && shouldUpdateScreen()) {
      if (rotation !== null) {
        screen.rotation = rotation
      }
      drawH264Frame(held.image, held.width, held.height)
    }
  }

  function drawH264Frame(image: CanvasImageSource, width: number, height: number) {
    presentAndroidFrame(image, width, height)
    // only a drawn frame proves H.264 works for this viewer
    clearH264StartBound()
    root.setAttribute('data-screen-codec', 'h264')
    showCodec('h264')
  }

  // The rotation never came: draw the frame as before the wait. Later frames are drawn at once.
  function drawHeldH264Frame() {
    holdTimer = undefined
    drawHeld(null)
  }

  // Called when the device record may have changed: draws a held frame that now matches, and asks
  // for a keyframe after a turn that keeps the frame's shape (90° to 270°), which a still screen
  // would not send by itself.
  function followDeviceRotation() {
    const display = deviceRotation()
    if (!h264 || androidDisplay || !display || display.rotation === h264Rotation) {
      return
    }
    const previous = h264Rotation
    h264Rotation = display.rotation
    const held = heldH264
    if (held && frameMatchesDisplay(held.width, held.height, display)) {
      endH264Hold()
      heldH264 = held
      drawHeld(display.rotation)
    }
    // A turn that changes the frame's shape restarts capture on the device by itself.
    else if (!held && previous !== null && isSideways(previous) === isSideways(display.rotation)) {
      requestH264Keyframe()
    }
  }

  function requestH264Keyframe() {
    if (h264 && ws && isOpen()) {
      ws.send('h264 keyframe')
    }
  }

  // resubscribe: the device still streams H.264 to this viewer (a decoder
  // error here); after `h264 unavailable` it already moved it to minicap.
  function fallBackToJpeg(socket: WebSocket, resubscribe: boolean) {
    // This socket stays on JPEG; the next connection negotiates again.
    closeH264()
    androidCodec = 'jpeg'
    if (ws === socket && isOpen()) {
      socket.send('jpeg')
      if (resubscribe && androidSubscribed) {
        // Re-subscribe so the device moves this viewer to minicap.
        socket.send('off')
        socket.send('on')
      }
    }
  }

  function openH264(header: string, socket: WebSocket) {
    const key = h264HeaderKey(header)
    // An identical header follows a capture reset; its keyframe resynchronizes the decoder.
    if (androidCodec !== 'h264' || !androidSubscribed || (h264 && h264Header === key)) {
      return
    }
    // not closeH264(): the bound for the first frame keeps running
    h264?.close()
    const present = (image: CanvasImageSource, width: number, height: number) => {
      if (h264 !== session || ws !== socket || !shouldUpdateScreen()) {
        return
      }
      // Not gated on the `start` banner, which can be stale after a 180° rotation;
      // a panel switch follows the `displays` revision instead.
      if (foldSwitch && (!androidDisplay || acceptedFoldRevision(foldSwitch) !== androidDisplay.revision)) {
        return
      }
      // `displays` precedes the encoder restart: skip old-geometry frames still in flight.
      if (androidDisplay && !frameMatchesDisplay(width, height, androidDisplay)) {
        return
      }
      if (!androidDisplay && holdH264Frame(image, width, height)) {
        return
      }
      drawH264Frame(image, width, height)
    }
    const onKeyframe = () => {
      if (h264 === session && ws === socket && isOpen()) {
        socket.send('h264 keyframe')
      }
    }
    const onError = () => {
      if (h264 === session && ws === socket) {
        fallBackToJpeg(socket, true)
      }
    }
    const session = h264Mse ?
      startMseH264Screen(header, {
        onFrame: video => present(video, video.videoWidth, video.videoHeight), onKeyframe, onError
      }) :
      startHevcScreen(header, {
        onFrame: frame => present(frame, frame.displayWidth, frame.displayHeight), onKeyframe, onError
      }, {idleTimeout: false})
    h264 = session
    h264Header = key
    h264Size = h264HeaderSize(header)
  }

  function receiveAndroidData(data: ArrayBuffer, socket: WebSocket) {
    const bytes = new Uint8Array(data, 0, Math.min(2, data.byteLength))
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      if (androidCodec === 'h264') {
        // An older provider ignores `h264` and keeps sending JPEG.
        androidCodec = 'jpeg'
        closeH264()
      }
      if (canDrawJpeg()) {
        drawFrame(new Blob([data], {type: 'image/jpeg'}), socket)
      }
    }
    else if (h264 && shouldUpdateScreen()) {
      recorder?.receive(data, performance.now())
      h264.receive(data)
    }
  }

  function negotiateAndroidCodec(socket: WebSocket) {
    if (screenCodecOverride() === 'jpeg' || (!supportsHevcScreen() && !supportsMseH264())) {
      checkEnabled()
      return
    }
    androidCodec = 'pending'
    supportsAndroidH264().then((webCodecs) => {
      if (ws !== socket || stopped || !isOpen()) {
        return
      }
      // WebCodecs draws with less delay; MSE is the fallback.
      h264Mse = !webCodecs && supportsMseH264()
      const supported = webCodecs || h264Mse
      androidCodec = supported ? 'h264' : 'jpeg'
      if (supported) {
        socket.send('h264')
      }
      checkEnabled()
    })
  }

  function drawFrame(data: Blob, socket: WebSocket) {
    if (foldSwitch && (!appliedDisplay || acceptedFoldRevision(foldSwitch) !== appliedDisplay)) {
      if (appliedDisplay) {
        foldSwitch.frame = {revision: appliedDisplay, data}
      }
      return
    }
    framesReceived += 1
    const frame = framesReceived
    const generation = frameGeneration

    createImageBitmap(data)
      .then((bitmap) => {
        if (ws !== socket || generation !== frameGeneration || !shouldUpdateScreen() ||
          frame < newestDrawnFrame) {
          bitmap.close()
          return
        }
        newestDrawnFrame = frame
        try {
          presentAndroidFrame(bitmap, bitmap.width, bitmap.height)
          if (!isIPhone()) {
            root.setAttribute('data-screen-codec', 'jpeg')
            showCodec('jpeg')
          }
          if (wdaScreen && !wdaInputReady) {
            retryAttempt = 0
            wdaInputReady = true
            options.onWdaInputReady(true)
          }
        }
        finally {
          bitmap.close()
        }
      })
      .catch(() => undefined)
  }

  function failIosStream(error: Exclude<DisplayError, false>) {
    closeIosConnection()
    if (error === 'hevc-unavailable') {
      transportLost = true
      scheduleRetry()
      checkIosEnabled()
    }
    else {
      setDisplayError(error)
    }
  }

  function openHevc(header: string, socket: WebSocket) {
    if (hevc || !hevcRequested || !shouldUpdateScreen()) {
      return
    }
    frameGeneration += 1
    const session = startHevcScreen(header, {
      onFrame: (frame) => {
        if (hevc !== session || ws !== socket || !shouldUpdateScreen()) {
          return
        }
        const {displayWidth: width, displayHeight: height} = frame
        if (width <= 0 || width >= height) {
          failIosStream('hevc-unavailable')
          return
        }
        // The registration screenshot can predate a rotation. Draw and scale
        // input from the same complete, currently decoded portrait frame.
        if (!screen.inputScaler || cachedImageWidth !== width || cachedImageHeight !== height) {
          screen.inputScaler = scalingCoordinator(width, height)
        }
        drawImage(frame, width, height, 1)
        retryAttempt = 0
        awaitingLockStatus = false
        if (hevcInput === 'waiting') {
          hevcInput = 'available'
          requestHevcInput()
        }
      }
      , onKeyframe: () => {
        if (hevc === session && ws === socket && shouldUpdateScreen()) {
          socket.send('hevc keyframe')
        }
      }
      , onError: reason => {
        if (hevc === session && ws === socket && shouldUpdateScreen()) {
          failIosStream(reason === 'unsupported' ? 'hevc-unsupported' : 'hevc-unavailable')
        }
      }
    })
    hevc = session
  }

  function connect() {
    const socket = new WebSocket(options.url)
    const iphone = isIPhone()
    connectedAccess = iphone ? null : accessKey()
    const native = iphone && !wdaScreen
    // Of the pictures that follow, if the provider tells it
    let frameRotation: number | null = null
    socket.binaryType = native || !iphone ? 'arraybuffer' : 'blob'
    ws = socket
    lastSize = null
    androidSubscribed = false
    androidCodec = 'jpeg'
    closeH264()
    socket.onmessage = (message: MessageEvent) => {
      if (ws !== socket || stopped) {
        return
      }
      const display = getDevice().display
      screen.rotation = native ? 0 : (androidDisplay?.rotation ?? frameRotation ?? display?.rotation ?? 0)

      if (message.data instanceof ArrayBuffer) {
        if (!iphone) {
          receiveAndroidData(message.data, socket)
        }
        else if (hevc && shouldUpdateScreen()) {
          hevc.receive(message.data)
        }
      }
      else if (message.data instanceof Blob) {
        if (!native && canDrawJpeg()) {
          drawFrame(message.data, socket)
        }
      }
      else if (typeof message.data === 'string' && message.data.startsWith('hevc input ready ')) {
        const sessionId = message.data.slice('hevc input ready '.length)
        if (hevcInput === 'requested' && sessionId.length > 0 && sessionId.length <= 128 &&
          !/[^A-Za-z0-9-]/.test(sessionId) &&
          canControlIPhone() && shouldUpdateScreen()) {
          hevcInput = 'ready'
          options.onInputReady(sessionId)
        }
      }
      else if (typeof message.data === 'string' && /^rotation (0|90|180|270)$/.test(message.data)) {
        if (iphone && wdaScreen) {
          frameRotation = Number(message.data.slice('rotation '.length))
        }
      }
      else if (message.data === 'hevc automation') {
        if (hevcRequested || wdaScreen) {
          failIosStream('hevc-automation')
        }
      }
      else if (message.data === 'hevc unsupported' || message.data === 'hevc unavailable') {
        if (hevcRequested && shouldUpdateScreen()) {
          const error = message.data === 'hevc unsupported' ? 'coredevice-unsupported' : 'hevc-unavailable'
          failIosStream(error)
        }
      }
      else if (typeof message.data === 'string' && message.data.startsWith('hevc ')) {
        openHevc(message.data.slice('hevc '.length), socket)
      }
      else if (message.data === 'audio available' && !iphone) {
        options.onAndroidAudio?.(true)
      }
      else if (message.data === 'h264 unavailable' && !iphone) {
        if (androidCodec === 'h264') {
          fallBackToJpeg(socket, false)
        }
      }
      else if (typeof message.data === 'string' && message.data.startsWith('h264 ') && !iphone) {
        openH264(message.data.slice('h264 '.length), socket)
      }
      else if (typeof message.data === 'string' && message.data.startsWith('displays ') && !iphone) {
        try {
          updateAndroidDisplay(JSON.parse(message.data.slice('displays '.length)))
        }
        catch {
          // Ignore malformed stream metadata.
        }
      }
      else if (typeof message.data === 'string' && message.data.startsWith('start ')) {
        try {
          const banner = JSON.parse(message.data.slice('start '.length))
          if (typeof banner?.quirks?.alwaysUpright !== 'boolean') {
            return
          }
          if (androidDisplay) {
            if (!isDisplayTarget(banner.display) || banner.display.revision !== androidDisplay.revision) {
              appliedDisplay = null
              if (androidCodec === 'h264') {
                // Decoded frames are not gated on the banner, which can be stale
                // after a same-size 180° rotation.
                applyQuirks(banner)
                return
              }
              clearFrame(canKeepFoldFrame())
              return
            }
            appliedDisplay = androidDisplay.revision
          }
          applyQuirks(banner)
        }
        catch {
          // Ignore malformed stream metadata.
        }
      }
    }

    socket.onopen = () => {
      if (ws !== socket || stopped) {
        return
      }
      if (iphone) {
        checkIosEnabled()
        if (ws === socket) {
          if (native) {
            // Native status, frames and input acknowledgement belong to this socket only.
            awaitingLockStatus = getDevice().ios?.locked !== false
            hevcRequested = true
            socket.send('hevc')
          }
          socket.send('on')
        }
        return
      }
      negotiateAndroidCodec(socket)
    }
    socket.onclose = () => {
      if (ws !== socket || stopped) {
        return
      }
      ws = null
      closeHevc()
      closeH264()
      androidCodec = 'jpeg'
      root.removeAttribute('data-screen-codec')
      androidSubscribed = false
      transportLost = true
      reconnectingAndroid = false
      options.onAndroidAudio?.(false)
      clearFrame()
      if (androidDisplay) {
        androidDisplay = null
        appliedDisplay = null
        foldPosture = null
        root.classList.remove('revisioned-rotation')
        options.onAndroidDisplay?.(null)
      }
      updateStatus()
      if (iphone) {
        scheduleRetry()
      }
    }
    socket.onerror = () => {
      if (ws === socket && !stopped) {
        closeHevc()
        closeH264()
        transportLost = true
        reconnectingAndroid = false
        clearFrame()
        updateStatus()
      }
    }
  }

  function scheduleRetry() {
    // A recovered iPhone may register before Kubernetes has restored its screen route.
    if (!stopped && !ws && !retryTimer && !displayError && typeof iosBlock() === 'undefined') {
      if (!wdaScreen && retryAttempt >= MAX_HEVC_RETRIES) {
        setDisplayError('hevc-unavailable')
        return
      }
      retryTimer = setTimeout(() => {
        retryTimer = null
        checkIosEnabled()
      }, Math.min(5000, 500 * 2 ** Math.min(4, retryAttempt++)))
    }
  }

  function resize() {
    parentAspect = root.offsetWidth / root.offsetHeight
    maybeFlipLetterbox()
  }

  function retry() {
    if (!isIPhone() && streamStatus === 'disconnected' && !ws && shouldViewScreen()) {
      reconnectingAndroid = true
      connect()
      updateStatus()
      return
    }
    if (displayError === 'hevc-unavailable' && typeof iosBlock() === 'undefined') {
      retryAttempt = 0
      transportLost = true
      setDisplayError(false)
      checkIosEnabled()
    }
  }

  function stop() {
    stopped = true
    root.classList.remove('revisioned-rotation')
    root.removeAttribute('data-screen-codec')
    closeHevc()
    closeH264()
    clearFrame()
    updateStatus()
    cancelRetry()
    closeSocket()
    finishHevcClose?.()
  }

  if (isIPhone()) {
    checkIosEnabled()
  }
  else {
    connect()
  }
  resize()

  return {
    checkEnabled, resize, retry, stop, prepareFoldSwitch, acceptFoldSwitch, cancelFoldSwitch, startRecording
  , stopRecording: () => endRecording('user')
  }
}
