import {afterEach, describe, expect, it, onTestFinished, vi} from 'vitest'
import type {Device} from '@/core/devices/types'
import {startScreenStream, type ScreenGeometry} from './screen-stream'

class Socket {
  static OPEN = 1
  static instances: Socket[] = []
  readyState = 0
  binaryType = ''
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  sent: string[] = []
  constructor() {
    Socket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  message(data: ArrayBuffer | Blob | string) {
    this.onmessage?.(new MessageEvent('message', {data}))
  }
}

class Chunk {
  constructor(readonly options: EncodedVideoChunkInit) {}
}

class Decoder {
  static instances: Decoder[] = []
  static isConfigSupported = vi.fn(async(_config: VideoDecoderConfig) => ({supported: true}))
  state: CodecState = 'unconfigured'
  decodeQueueSize = 0
  configure = vi.fn((_config: VideoDecoderConfig) => {
    this.state = 'configured'
  })
  decode = vi.fn((_chunk: Chunk) => {
    this.decodeQueueSize += 1
  })
  reset = vi.fn(() => {
    this.decodeQueueSize = 0
    this.state = 'unconfigured'
  })
  close = vi.fn(() => {
    this.state = 'closed'
  })

  constructor(private readonly callbacks: VideoDecoderInit) {
    Decoder.instances.push(this)
  }

  output(timestamp: number, displayWidth = 1170, displayHeight = 2532) {
    const frame = {timestamp, displayWidth, displayHeight, close: vi.fn()}
    this.callbacks.output(frame as unknown as VideoFrame)
    return frame
  }

  fail() {
    this.state = 'closed'
    this.callbacks.error(new DOMException('Could not decode the frame', 'EncodingError'))
  }
}

function enableHevc() {
  Decoder.instances = []
  Decoder.isConfigSupported.mockReset().mockResolvedValue({supported: true})
  vi.stubGlobal('VideoDecoder', Decoder)
  vi.stubGlobal('EncodedVideoChunk', Chunk)
}

const hevcHeader = 'hevc ' + JSON.stringify({codec: 'hvc1.1.6.L123.B0', description: btoa('config')})
const hevcInputReady = 'hevc input ready screen-session'
const accessUnit = (kind: number) => Uint8Array.of(kind, 0, 0, 0, 2, 0x26, 0x01).buffer
const jpegFrame = () => Uint8Array.of(0xff, 0xd8, 0xff, 0xd9).buffer

function fixture(platform = 'iOS', canDecodeHevc = true, overrides: Partial<Device> = {}, wdaScreen = false) {
  if (platform === 'iOS' && canDecodeHevc) {
    enableHevc()
  }
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Socket)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const bitmap = {width: 100, height: 200, close: vi.fn()}
  const decode = vi.fn().mockResolvedValue(bitmap)
  vi.stubGlobal('createImageBitmap', decode)
  Socket.instances = []
  const getOtherCanvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const root = document.createElement('div')
  Object.defineProperties(root, {
    offsetWidth: {value: 400, configurable: true}
  , offsetHeight: {value: 700, configurable: true}
  })
  const canvas = document.createElement('canvas')
  const context = {clearRect: vi.fn(), scale: vi.fn(), drawImage: vi.fn()}
  canvas.getContext = vi.fn(() => context) as unknown as typeof canvas.getContext
  const device = {platform, using: true, present: true, ready: true, status: 3
    , display: {width: 1170, height: 2532}, ...overrides} as Device
  const shown = vi.fn(() => true)
  const paused = vi.fn(() => false)
  const canControl = vi.fn(() => true)
  const onStatusChange = vi.fn()
  const onDisplayError = vi.fn()
  const onFirstFrame = vi.fn()
  const onInputReady = vi.fn()
  const onWdaInputReady = vi.fn()
  const onAndroidDisplay = vi.fn()
  const onAndroidInputReady = vi.fn()
  const onAndroidCodec = vi.fn()
  const onAndroidAudio = vi.fn()
  const screen: ScreenGeometry = {rotation: 0, bounds: {x: 0, y: 0, w: 0, h: 0}}
  const positioner = document.createElement('div')
  const stream = startScreenStream({url: 'wss://stf.test/screen', root
    , positioner, canvas
    , screen
    , wdaScreen
    , getDevice: () => device, isShown: shown, isPaused: paused, canControl, onDisplayError, onFirstFrame
    , onInputReady, onWdaInputReady, onStatusChange, onAndroidDisplay, onAndroidInputReady, onAndroidCodec
    , onAndroidAudio})
  return {
    device, stream, root, canvas, context, getOtherCanvasContext, decode, bitmap, hidden, shown, paused, onStatusChange
  , canControl, onDisplayError, onFirstFrame, onInputReady, onWdaInputReady, onAndroidDisplay
  , onAndroidInputReady, onAndroidCodec, onAndroidAudio, screen, positioner
  }
}

function foldFixture(reducedMotion = false) {
  const owner = {email: 'operator@example.test', reservationId: 'reservation-one'}
  const view = fixture('Android', true, {owner})
  Object.defineProperties(view.canvas, {offsetWidth: {value: 300}, offsetHeight: {value: 400}})
  vi.stubGlobal('matchMedia', () => ({matches: reducedMotion}))
  const snapshotContext = {drawImage: vi.fn()}
  view.getOtherCanvasContext.mockReturnValue(snapshotContext as unknown as CanvasRenderingContext2D)

  const prototype = HTMLCanvasElement.prototype
  const previousAnimate = Object.getOwnPropertyDescriptor(prototype, 'animate')
  const animate = vi.fn((_keyframes: Keyframe[], _options: KeyframeAnimationOptions) => ({
    cancel: vi.fn(), onfinish: null as (() => void) | null
  }))
  Object.defineProperty(prototype, 'animate', {value: animate, configurable: true})
  onTestFinished(() => {
    if (previousAnimate) {
      Object.defineProperty(prototype, 'animate', previousAnimate)
    }
    else {
      Reflect.deleteProperty(prototype, 'animate')
    }
  })

  const socket = Socket.instances[0]!
  socket.open()
  const unfolded = {id: 0, width: 1812, height: 2176, rotation: 0, revision: 'inner'}
  const folded = {...unfolded, width: 904, height: 2316, revision: 'outer'}
  const announce = (display: typeof unfolded, posture = 'folded') => socket.message('displays ' +
    JSON.stringify({selected: display, singleTouch: display === folded, posture, projection: true}))
  const start = (display: typeof unfolded) => socket.message('start ' +
    JSON.stringify({display, quirks: {alwaysUpright: false}}))
  async function frame() {
    socket.message(new Blob([jpegFrame()], {type: 'image/jpeg'}))
    await vi.advanceTimersByTimeAsync(0)
  }
  return {...view, animate, snapshotContext, socket, unfolded, folded, announce, start, frame}
}

async function showHevcFrame(socket: Socket) {
  socket.message(hevcHeader)
  socket.message(accessUnit(0))
  await vi.advanceTimersByTimeAsync(0)
  const decoder = Decoder.instances.at(-1)!
  decoder.output(decoder.decode.mock.calls[0]![0].options.timestamp)
}

afterEach(() => {
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Android display stream', () => {
  it('publishes only valid Foldable posture metadata and clears it on disconnect', () => {
    const {stream, onAndroidDisplay} = fixture('Android')
    const socket = Socket.instances[0]!
    socket.open()
    const main = {id: 0, width: 1080, height: 2400, rotation: 0, revision: 'main-display'}
    const metadata = {selected: main, singleTouch: false}
    const announce = (state: unknown) => socket.message('displays ' + JSON.stringify(state))

    announce({...metadata, ids: [0, 2]})
    expect(onAndroidDisplay).toHaveBeenLastCalledWith(metadata)
    announce({...metadata, posture: 'unfolded'})
    expect(onAndroidDisplay).toHaveBeenLastCalledWith({...metadata, posture: 'unfolded'})
    announce({...metadata, posture: 'unsupported'})
    expect(onAndroidDisplay).toHaveBeenLastCalledWith(metadata)
    socket.close()
    expect(onAndroidDisplay).toHaveBeenLastCalledWith(null)
    stream.stop()
  })

  it('drops pending JPEGs when the primary display changes geometry', async() => {
    const {stream, context, decode, bitmap, screen, onAndroidInputReady} = fixture('Android')
    const socket = Socket.instances[0]!
    socket.open()
    const main = {id: 0, width: 1812, height: 2176, rotation: 0, revision: 'unfolded-frame'}
    const folded = {id: 0, width: 904, height: 2316, rotation: 90, revision: 'folded-frame'}
    const announce = (selected: typeof main) => socket.message('displays ' +
      JSON.stringify({selected, singleTouch: selected === folded}))
    const start = (display: typeof main) => socket.message('start ' +
      JSON.stringify({display, quirks: {alwaysUpright: false}}))
    const jpeg = new Blob([jpegFrame()], {type: 'image/jpeg'})

    announce(main)
    start(main)
    socket.message(jpeg)
    await vi.advanceTimersByTimeAsync(0)
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(main.revision)
    const mainScaler = screen.inputScaler

    let finishDecode!: (image: typeof bitmap) => void
    decode.mockReturnValueOnce(new Promise(resolve => {
      finishDecode = resolve
    }))
    socket.message(jpeg)

    announce(folded)
    start(main)
    socket.message(jpeg)
    finishDecode(bitmap)
    await vi.advanceTimersByTimeAsync(0)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(decode).toHaveBeenCalledTimes(2)
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(null)
    expect(screen.rotation).toBe(folded.rotation)
    expect(screen.inputScaler).not.toBe(mainScaler)

    start(folded)
    socket.message(jpeg)
    await vi.advanceTimersByTimeAsync(0)
    expect(context.drawImage).toHaveBeenCalledTimes(2)
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(folded.revision)
    stream.stop()
  })

  it('does not show or enable touch on frames from a secondary display', async() => {
    const {stream, decode, onAndroidDisplay, onAndroidInputReady} = fixture('Android')
    const socket = Socket.instances[0]!
    socket.open()
    const selected = {id: 2, width: 800, height: 600, rotation: 0, revision: 'secondary'}
    const primary = {...selected, id: 0, revision: 'primary'}
    const jpeg = new Blob([jpegFrame()], {type: 'image/jpeg'})
    const announce = (display: typeof selected) => socket.message('displays ' +
      JSON.stringify({selected: display, singleTouch: false}))
    const start = (display: typeof selected) => socket.message('start ' +
      JSON.stringify({display, quirks: {alwaysUpright: false}}))

    announce(selected)
    start(selected)
    socket.message(jpeg)
    await vi.advanceTimersByTimeAsync(0)
    expect(onAndroidDisplay).toHaveBeenLastCalledWith(null)
    expect(decode).not.toHaveBeenCalled()
    expect(onAndroidInputReady).not.toHaveBeenCalled()

    announce(primary)
    start({...selected, revision: primary.revision})
    socket.message(jpeg)
    await vi.advanceTimersByTimeAsync(0)
    expect(decode).not.toHaveBeenCalled()

    start(primary)
    socket.message(jpeg)
    await vi.advanceTimersByTimeAsync(0)
    expect(decode).toHaveBeenCalledOnce()
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(primary.revision)
    stream.stop()
  })
})

describe('Foldable panel transition', () => {
  it.each([[400, 700], [800, 1100]])('sends the current projection after resubscribing at %ix%i', (width, height) => {
    const view = foldFixture()
    view.announce(view.unfolded, 'sensor')
    const initialSize = view.socket.sent.at(-1)
    expect(initialSize).toMatch(/^size inner \d+x\d+$/)
    view.socket.sent.length = 0

    view.hidden.mockReturnValue(true)
    view.stream.checkEnabled()
    Object.defineProperties(view.root, {offsetWidth: {value: width}, offsetHeight: {value: height}})
    view.stream.checkEnabled()
    expect(view.socket.sent).toEqual(['off'])

    view.hidden.mockReturnValue(false)
    view.stream.checkEnabled()
    view.announce(view.unfolded, 'sensor')
    expect(view.socket.sent).toEqual(['off', 'on', expect.stringMatching(/^size inner \d+x\d+$/)])
    expect(view.socket.sent.at(-1) === initialSize).toBe(width === 400)
    view.stream.stop()
  })

  it('freezes before the command and buffers a matching frame until the provider confirms it', async() => {
    const view = foldFixture()
    view.announce(view.unfolded, 'sensor')
    view.start(view.unfolded)
    await view.frame()
    expect(view.socket.sent.filter(message => message.startsWith('size inner '))).toHaveLength(1)
    expect(view.stream.prepareFoldSwitch('folded')).toBe(true)
    expect(view.stream.prepareFoldSwitch('folded')).toBe(false)
    await view.frame()
    expect(view.decode).toHaveBeenCalledOnce()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)

    view.announce(view.folded)
    view.start(view.folded)
    await view.frame()
    expect(view.socket.sent.filter(message => message.startsWith('size outer '))).toHaveLength(1)
    expect(view.decode).toHaveBeenCalledOnce()
    expect(view.animate).not.toHaveBeenCalled()

    view.stream.acceptFoldSwitch(view.folded.revision)
    await vi.advanceTimersByTimeAsync(0)
    expect(view.decode).toHaveBeenCalledTimes(2)
    expect(view.animate).toHaveBeenCalledTimes(2)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)
    view.animate.mock.results[1]!.value.onfinish?.()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.folded.revision)
    view.stream.stop()
  })

  it('restores input immediately when the confirmed panel stayed the same', async() => {
    const view = foldFixture()
    view.announce(view.unfolded, 'unfolded')
    view.start(view.unfolded)
    await view.frame()
    expect(view.stream.prepareFoldSwitch('sensor')).toBe(true)
    view.announce(view.unfolded, 'sensor')
    view.stream.acceptFoldSwitch(view.unfolded.revision)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.unfolded.revision)
    expect(view.animate).not.toHaveBeenCalled()
    expect(view.decode).toHaveBeenCalledOnce()
    view.stream.stop()
  })

  it.each(['before', 'after'])('uses a newer hinge frame announced %s the acknowledgement', async(order) => {
    const view = foldFixture()
    view.announce(view.unfolded, 'unfolded')
    view.start(view.unfolded)
    await view.frame()
    expect(view.stream.prepareFoldSwitch('sensor')).toBe(true)

    const confirmed = {...view.unfolded, revision: 'hinge-confirmed'}
    view.announce(confirmed, 'sensor')
    if (order === 'after') {
      view.stream.acceptFoldSwitch(confirmed.revision)
    }
    view.announce(view.folded, 'sensor')
    view.start(view.folded)
    await view.frame()
    if (order === 'before') {
      expect(view.animate).not.toHaveBeenCalled()
      view.stream.acceptFoldSwitch(confirmed.revision)
      await vi.advanceTimersByTimeAsync(0)
    }

    expect(view.animate).toHaveBeenCalledTimes(2)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)
    view.animate.mock.results[1]!.value.onfinish?.()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.folded.revision)
    view.stream.stop()
  })

  it('keeps waiting when the acknowledged hinge revision has not appeared on this stream', async() => {
    const view = foldFixture()
    view.announce(view.unfolded, 'unfolded')
    view.start(view.unfolded)
    await view.frame()
    expect(view.stream.prepareFoldSwitch('sensor')).toBe(true)
    view.stream.acceptFoldSwitch('missing-revision')
    view.announce(view.folded, 'sensor')
    view.start(view.folded)
    await view.frame()

    expect(view.decode).toHaveBeenCalledOnce()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)
    view.stream.stop()
  })

  it('uses the final canvas angle immediately for revisioned rotation', async() => {
    const view = foldFixture()
    expect(view.root.classList.contains('revisioned-rotation')).toBe(false)
    view.announce(view.unfolded, 'sensor')
    expect(view.root.classList.contains('revisioned-rotation')).toBe(true)
    view.start(view.unfolded)
    await view.frame()

    const landscape = {...view.unfolded, rotation: 90, revision: 'landscape'}
    view.announce(landscape, 'sensor')
    view.start(landscape)
    await view.frame()
    expect(view.canvas.style.transform).toBe('rotate(-90deg)')
    expect(view.screen.rotation).toBe(90)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(landscape.revision)
    view.stream.stop()
    expect(view.root.classList.contains('revisioned-rotation')).toBe(false)
  })

  it('holds the old frame until the new panel draws, then crossfades before enabling input', async() => {
    const view = foldFixture()
    view.announce(view.unfolded, 'unfolded')
    view.start(view.unfolded)
    await view.frame()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith('inner')

    view.announce(view.folded)
    view.start(view.unfolded)
    await view.frame()
    expect(view.root.classList.contains('has-frame')).toBe(true)
    expect(view.context.drawImage).toHaveBeenCalledOnce()
    expect(view.animate).not.toHaveBeenCalled()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)

    view.start(view.folded)
    await view.frame()
    const previous = view.root.querySelector<HTMLCanvasElement>('.fold-transition-frame')!
    expect(previous.style.width).toBe('300px')
    expect(previous.style.height).toBe('400px')
    expect(previous.getAttribute('aria-hidden')).toBe('true')
    expect(view.snapshotContext.drawImage).toHaveBeenCalledExactlyOnceWith(view.canvas, 0, 0)
    expect(view.animate.mock.calls.map(([, animation]) => animation.duration)).toEqual([250, 250])
    await view.frame()
    expect(view.animate).toHaveBeenCalledTimes(2)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)

    view.animate.mock.results[1]!.value.onfinish?.()
    expect(view.root.querySelector('.fold-transition-frame')).toBeNull()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith('outer')
    view.stream.stop()
  })

  it.each([
    {reason: 'when the panel stays the same', reducedMotion: false}
  , {reason: 'with reduced motion enabled', reducedMotion: true}
  ])('skips the fade $reason', async({reducedMotion}) => {
    const view = foldFixture(reducedMotion)
    view.announce(view.unfolded)
    view.start(view.unfolded)
    await view.frame()

    const next = reducedMotion ? view.folded : {...view.unfolded, revision: 'new-revision'}
    view.announce(next, 'sensor')
    view.start(next)
    await view.frame()
    expect(view.animate).not.toHaveBeenCalled()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(next.revision)
    view.stream.stop()
  })

  it('removes the outgoing frame when the socket closes without enabling input', async() => {
    const view = foldFixture()
    view.announce(view.unfolded)
    view.start(view.unfolded)
    await view.frame()
    view.announce(view.folded)
    view.start(view.folded)
    await view.frame()
    expect(view.root.querySelector('.fold-transition-frame')).not.toBeNull()

    const outgoing = view.animate.mock.results[1]!.value
    view.socket.close()
    expect(outgoing.cancel).toHaveBeenCalledOnce()
    expect(outgoing.onfinish).toBeNull()
    expect(view.root.querySelector('.fold-transition-frame')).toBeNull()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)
    view.stream.stop()
  })
})

describe('iPhone WDA video', () => {
  it('draws JPEG video without WebCodecs, clears input on disconnect and waits for a replacement frame', async() => {
    const {stream, context, decode, bitmap, onDisplayError, onInputReady, onWdaInputReady, onStatusChange} =
      fixture('iOS', false, {ios: {locked: true} as NonNullable<Device['ios']>}, true)
    const socket = Socket.instances[0]!
    socket.open()
    expect(socket.binaryType).toBe('blob')
    expect(socket.sent).toEqual(['on'])
    const jpeg = new Blob([jpegFrame()], {type: 'image/jpeg'})
    socket.message(jpeg)
    await vi.advanceTimersByTimeAsync(0)
    expect(decode).toHaveBeenCalledWith(jpeg)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(onWdaInputReady).toHaveBeenCalledExactlyOnceWith(true)
    expect(onDisplayError).not.toHaveBeenCalled()
    expect(onInputReady).not.toHaveBeenCalled()

    let finishDecode!: (image: typeof bitmap) => void
    decode.mockReturnValueOnce(new Promise(resolve => {
      finishDecode = resolve
    }))
    socket.message(jpeg)
    socket.close()
    finishDecode(bitmap)
    await vi.advanceTimersByTimeAsync(500)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(onWdaInputReady).toHaveBeenLastCalledWith(false)
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    const replacement = Socket.instances[1]!
    replacement.open()
    expect(replacement.sent).toEqual(['on'])
    replacement.message(jpeg)
    await vi.advanceTimersByTimeAsync(0)
    expect(context.drawImage).toHaveBeenCalledTimes(2)
    expect(onWdaInputReady).toHaveBeenLastCalledWith(true)
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    stream.stop()
  })

  it('turns with the pictures when the provider tells their rotation, before the device record does', async() => {
    const {stream, screen, device} = fixture('iOS', false, {}, true)
    device.display!.rotation = 0
    const socket = Socket.instances[0]!
    socket.open()
    const picture = new Blob([jpegFrame()])
    socket.message(picture)
    await vi.advanceTimersByTimeAsync(0)
    expect(screen.rotation).toBe(0)
    socket.message('rotation 90')
    socket.message(picture)
    await vi.advanceTimersByTimeAsync(0)
    expect(screen.rotation).toBe(90)
    socket.message('rotation 45')
    socket.message(picture)
    expect(screen.rotation).toBe(90)
    stream.stop()
  })

  it('stops manual video when automation takes the reservation', async() => {
    const {stream, device, onDisplayError, onWdaInputReady} = fixture('iOS', false,
      {owner: {email: 'owner@example.test'}}, true)
    const socket = Socket.instances[0]!
    socket.open()
    socket.message(new Blob([jpegFrame()]))
    await vi.advanceTimersByTimeAsync(0)
    device.usage = 'automation'
    stream.checkEnabled()
    expect(socket.sent).toEqual(['on', 'off'])
    expect(socket.readyState).toBe(3)
    expect(onWdaInputReady).toHaveBeenLastCalledWith(false)
    expect(onDisplayError).toHaveBeenLastCalledWith('hevc-automation')
    await vi.advanceTimersByTimeAsync(5000)
    expect(Socket.instances).toHaveLength(1)
    stream.stop()
  })
})

describe('screen stream availability', () => {
  it('marks a lost iPhone stream until a CoreDevice frame is drawn', async() => {
    const {stream, root, context, decode, onStatusChange} = fixture()
    Socket.instances[0]!.open()
    await showHevcFrame(Socket.instances[0]!)
    expect(root.classList.contains('has-frame')).toBe(true)
    Socket.instances[0]!.onerror?.()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    Socket.instances[0]!.close()
    expect(context.clearRect).toHaveBeenCalled()
    expect(root.classList.contains('has-frame')).toBe(false)
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    await vi.advanceTimersByTimeAsync(500)
    Socket.instances[1]!.open()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    Socket.instances[1]!.message(jpegFrame())
    expect(decode).not.toHaveBeenCalled()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    await showHevcFrame(Socket.instances[1]!)
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    expect(root.classList.contains('has-frame')).toBe(true)
    stream.stop()
  })

  it('reports Android disconnection without claiming to reconnect or opening another socket', async() => {
    const {stream, onStatusChange} = fixture('Android')
    Socket.instances[0]!.open()
    Socket.instances[0]!.close()
    expect(onStatusChange).toHaveBeenLastCalledWith('disconnected')
    stream.checkEnabled()
    await vi.advanceTimersByTimeAsync(10000)
    expect(Socket.instances).toHaveLength(1)
    stream.stop()
  })

  it('opens the Android screen again once the device changes hands after a refused socket', async() => {
    // A free device watched before pressing Use: a provider that checks access refuses the socket.
    const {device, stream, onStatusChange} = fixture('Android', true, {using: false, owner: null})
    Socket.instances[0]!.close()
    stream.checkEnabled()
    expect(Socket.instances).toHaveLength(1)

    Object.assign(device, {using: true, owner: {email: 'user@example.test', reservationId: 'one'}})
    stream.checkEnabled()
    expect(Socket.instances).toHaveLength(2)
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    stream.checkEnabled()
    expect(Socket.instances).toHaveLength(2)
    Socket.instances[1]!.open()
    expect(Socket.instances[1]!.sent).toContain('on')

    // Closed by the provider when the reservation ends: nothing to reopen until someone holds it.
    Socket.instances[1]!.close()
    Object.assign(device, {using: false, owner: null})
    stream.checkEnabled()
    expect(Socket.instances).toHaveLength(2)
    Object.assign(device, {using: true, owner: {email: 'user@example.test', reservationId: 'two'}})
    stream.checkEnabled()
    expect(Socket.instances).toHaveLength(3)
    stream.stop()
  })

  it('retries Android on request and waits for a frame matching the new display', async() => {
    const view = foldFixture(true)
    view.announce(view.unfolded, 'unfolded')
    view.start(view.unfolded)
    await view.frame()
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.unfolded.revision)

    view.socket.close()
    expect(view.onStatusChange).toHaveBeenLastCalledWith('disconnected')
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)
    view.stream.retry()
    view.stream.retry()
    expect(Socket.instances).toHaveLength(2)
    expect(view.onStatusChange).toHaveBeenLastCalledWith('reconnecting')

    const replacement = Socket.instances[1]!
    replacement.open()
    expect(replacement.sent).toContain('on')
    replacement.message('displays ' + JSON.stringify({
      selected: view.folded, posture: 'folded', singleTouch: true, projection: true
    }))
    const start = (display: typeof view.folded) => replacement.message('start ' +
      JSON.stringify({display, quirks: {alwaysUpright: false}}))
    const frame = new Blob([jpegFrame()], {type: 'image/jpeg'})
    start(view.unfolded)
    replacement.message(frame)
    await vi.advanceTimersByTimeAsync(0)
    expect(view.decode).toHaveBeenCalledTimes(1)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(null)
    expect(view.onStatusChange).toHaveBeenLastCalledWith('reconnecting')

    start(view.folded)
    replacement.message(frame)
    await vi.advanceTimersByTimeAsync(0)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.folded.revision)
    expect(view.onStatusChange).toHaveBeenLastCalledWith(null)
    view.stream.stop()
  })

  it('distinguishes an offline device and resumes iPhone recovery when it returns', async() => {
    const {device, stream, onStatusChange} = fixture()
    Socket.instances[0]!.open()
    device.present = false
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('offline')
    Socket.instances[0]!.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(Socket.instances).toHaveLength(1)
    device.present = true
    device.status = 1
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('offline')
    device.status = 3
    device.ready = false
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('offline')
    device.ready = true
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    await vi.advanceTimersByTimeAsync(500)
    expect(Socket.instances).toHaveLength(2)
    Socket.instances[1]!.open()
    await showHevcFrame(Socket.instances[1]!)
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    stream.stop()
  })

  it('waits for a frame from a replacement socket when device metadata recovers', async() => {
    const {device, stream, onStatusChange} = fixture()
    Socket.instances[0]!.open()
    device.ready = false
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('offline')
    expect(Socket.instances[0]!.readyState).toBe(3)
    device.ready = true
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    Socket.instances[1]!.open()
    await showHevcFrame(Socket.instances[1]!)
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    stream.stop()
  })

  it('suppresses a connection notice while intentionally hidden or after release', () => {
    const {device, stream, shown, hidden, onStatusChange} = fixture()
    Socket.instances[0]!.open()
    Socket.instances[0]!.close()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    hidden.mockReturnValue(true)
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    hidden.mockReturnValue(false)
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    shown.mockReturnValue(false)
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    shown.mockReturnValue(true)
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    device.using = false
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    device.present = false
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    stream.stop()
  })

  it.each(['disconnect', 'hide', 'release', 'stop'])('discards a pending bitmap after %s', async(action) => {
    const {device, stream, decode, bitmap, context, shown, onStatusChange, onFirstFrame} = fixture('Android')
    let resolve!: (image: typeof bitmap) => void
    decode.mockImplementationOnce(() => new Promise((accept) => {
      resolve = accept
    }))
    Socket.instances[0]!.open()
    Socket.instances[0]!.message(new Blob(['stale']))
    if (action === 'disconnect') {
      Socket.instances[0]!.close()
    }
    else if (action === 'hide') {
      shown.mockReturnValue(false)
      stream.checkEnabled()
      shown.mockReturnValue(true)
      stream.checkEnabled()
    }
    else if (action === 'release') {
      device.using = false
      stream.checkEnabled()
    }
    else {
      stream.stop()
    }
    resolve(bitmap)
    await Promise.resolve()
    expect(bitmap.close).toHaveBeenCalled()
    expect(context.drawImage).not.toHaveBeenCalled()
    expect(onFirstFrame).not.toHaveBeenCalled()
    if (action === 'disconnect') {
      expect(onStatusChange).toHaveBeenLastCalledWith('disconnected')
    }
    stream.stop()
  })
})

describe('iPhone CoreDevice video', () => {
  it('negotiates on the existing socket and acknowledges only the first displayed video frame', async() => {
    vi.stubGlobal('isSecureContext', true)
    const {stream, context, decode, onInputReady} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    expect(socket.sent.slice(-2)).toEqual(['hevc', 'on'])
    expect(socket.binaryType).toBe('arraybuffer')
    socket.message(jpegFrame())
    socket.message(new Blob([jpegFrame()]))
    expect(context.drawImage).not.toHaveBeenCalled()

    socket.message(hevcHeader)
    socket.message(accessUnit(2))
    socket.message(accessUnit(1))
    await vi.advanceTimersByTimeAsync(0)
    const decoder = Decoder.instances[0]!
    expect(decoder.configure).toHaveBeenCalledWith(expect.objectContaining({
      codec: 'hvc1.1.6.L123.B0', optimizeForLatency: true
    }))
    expect(decoder.decode.mock.calls.map(([chunk]) => chunk.options.type)).toEqual(['key', 'delta'])
    expect(socket.sent).not.toContain('hevc ready')

    const first = decoder.output(decoder.decode.mock.calls[0]![0].options.timestamp)
    decoder.output(decoder.decode.mock.calls[1]![0].options.timestamp)
    expect(context.drawImage).toHaveBeenCalledWith(first, 0, 0, 1170, 2532)
    expect(first.close).toHaveBeenCalledOnce()
    expect(socket.sent.filter(message => message === 'hevc ready')).toHaveLength(1)
    expect(onInputReady).not.toHaveBeenCalled()
    socket.message('hevc input ready invalid token')
    socket.message('hevc input ready invalid\n')
    expect(onInputReady).not.toHaveBeenCalled()
    socket.message(hevcInputReady)
    socket.message('hevc input ready another-session')
    expect(onInputReady).toHaveBeenCalledOnce()
    expect(onInputReady).toHaveBeenLastCalledWith('screen-session')
    expect(decode).not.toHaveBeenCalled()
    stream.stop()
    expect(decoder.close).toHaveBeenCalledOnce()
    expect(onInputReady).toHaveBeenLastCalledWith(null)
  })

  it('draws complete portrait frames across resolution changes after landscape registration', async() => {
    const {stream, context, getOtherCanvasContext, onInputReady} = fixture('iOS', true, {
      display: {width: 2532, height: 1170, rotation: 90} as NonNullable<Device['display']>
    })
    const socket = Socket.instances[0]!
    socket.open()
    socket.message(hevcHeader)
    socket.message(accessUnit(0))
    await vi.advanceTimersByTimeAsync(0)
    const decoder = Decoder.instances[0]!
    const frame = decoder.output(decoder.decode.mock.calls[0]![0].options.timestamp, 1264, 2752)
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(frame, 0, 0, 1264, 2752)
    expect(socket.sent).toContain('hevc ready')
    socket.message(hevcInputReady)
    expect(onInputReady).toHaveBeenLastCalledWith('screen-session')

    socket.message(accessUnit(1))
    const full = decoder.output(decoder.decode.mock.calls[1]![0].options.timestamp, 720, 1280)
    expect(context.drawImage).toHaveBeenLastCalledWith(full, 0, 0, 720, 1280)
    expect(getOtherCanvasContext).not.toHaveBeenCalled()
    stream.stop()
  })

  it('closes on a landscape frame and reopens when it can draw a portrait frame', async() => {
    const {stream, context, onInputReady} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    await showHevcFrame(socket)
    socket.message(hevcInputReady)
    socket.message(accessUnit(1))
    const decoder = Decoder.instances[0]!
    decoder.output(decoder.decode.mock.calls[1]![0].options.timestamp, 2532, 1170)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(onInputReady.mock.calls).toEqual([['screen-session'], [null]])
    expect(socket.sent.at(-1)).toBe('off')
    await vi.advanceTimersByTimeAsync(500)
    const replacement = Socket.instances[1]!
    replacement.open()
    await showHevcFrame(replacement)
    replacement.message(hevcInputReady)
    expect(context.drawImage).toHaveBeenCalledTimes(2)
    expect(onInputReady).toHaveBeenLastCalledWith('screen-session')
    stream.stop()
  })

  it('does not start CoreDevice during automation and resumes only for a manual reservation', () => {
    const {device, stream, onDisplayError} = fixture('iOS', true, {
      using: false, usage: 'automation', owner: {email: 'runner@example.test'}
    })
    expect(Socket.instances).toHaveLength(0)
    expect(onDisplayError).toHaveBeenLastCalledWith('hevc-automation')
    device.owner = null
    stream.checkEnabled()
    expect(Socket.instances).toHaveLength(0)
    expect(onDisplayError).toHaveBeenLastCalledWith(false)
    device.using = true
    device.usage = null
    stream.checkEnabled()
    Socket.instances[0]!.open()
    expect(Socket.instances[0]!.sent).toEqual(['hevc', 'on'])
    stream.stop()
  })

  it('requests input only when the owner leaves view-only mode and releases it on return', async() => {
    const {stream, canControl, onInputReady} = fixture()
    const socket = Socket.instances[0]!
    canControl.mockReturnValue(false)
    socket.open()
    await showHevcFrame(socket)
    expect(socket.sent).not.toContain('hevc ready')
    socket.message(hevcInputReady)
    expect(onInputReady).not.toHaveBeenCalled()

    canControl.mockReturnValue(true)
    stream.checkEnabled()
    expect(socket.sent.at(-1)).toBe('hevc ready')
    socket.message(hevcInputReady)
    expect(onInputReady).toHaveBeenLastCalledWith('screen-session')

    canControl.mockReturnValue(false)
    stream.checkEnabled()
    expect(onInputReady).toHaveBeenLastCalledWith(null)
    expect(socket.sent.at(-1)).toBe('off')
    expect(socket.readyState).toBe(3)
    const replacement = Socket.instances[1]!
    replacement.open()
    await showHevcFrame(replacement)
    expect(replacement.sent).not.toContain('hevc ready')
    stream.stop()
  })

  it.each([true, false])('ignores an old socket after hiding and showing the screen (close: %s)', async(ackClose) => {
    const {stream, shown, context, onDisplayError, onInputReady} = fixture()
    const previous = Socket.instances[0]!
    previous.open()
    const queuedMessage = previous.onmessage!
    previous.close = () => {
      previous.readyState = 2
    }
    shown.mockReturnValue(false)
    stream.checkEnabled()
    shown.mockReturnValue(true)
    stream.checkEnabled()
    expect(previous.sent.at(-1)).toBe('off')
    expect(Socket.instances).toHaveLength(1)
    if (ackClose) {
      previous.readyState = 3
      previous.onclose?.()
      await vi.advanceTimersByTimeAsync(0)
    }
    else {
      await vi.advanceTimersByTimeAsync(1000)
    }
    const replacement = Socket.instances[1]!
    replacement.open()

    for (const data of [hevcHeader, accessUnit(0), hevcInputReady, 'hevc unavailable']) {
      queuedMessage(new MessageEvent('message', {data}))
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(Decoder.instances).toHaveLength(0)
    expect(context.drawImage).not.toHaveBeenCalled()
    expect(onDisplayError).not.toHaveBeenCalled()
    expect(onInputReady).not.toHaveBeenCalled()
    expect(replacement.sent).toEqual(['hevc', 'on'])

    await showHevcFrame(replacement)
    queuedMessage(new MessageEvent('message', {data: hevcInputReady}))
    expect(onInputReady).not.toHaveBeenCalled()
    replacement.message(hevcInputReady)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(replacement.sent).toEqual(['hevc', 'on', 'hevc ready'])
    expect(onInputReady).toHaveBeenLastCalledWith('screen-session')
    stream.stop()
  })

  it('shows a browser capability error without requesting a stream when WebCodecs is missing', () => {
    vi.stubGlobal('VideoDecoder', undefined)
    const {stream, onDisplayError} = fixture('iOS', false)
    expect(onDisplayError).toHaveBeenLastCalledWith('hevc-unsupported')
    expect(Socket.instances).toHaveLength(0)
    stream.stop()
  })

  it('identifies an insecure browser origin even if WebCodecs is exposed', () => {
    vi.stubGlobal('isSecureContext', false)
    const {stream, onDisplayError} = fixture()
    expect(onDisplayError).toHaveBeenLastCalledWith('hevc-insecure')
    expect(Socket.instances).toHaveLength(0)
    stream.stop()
  })

  it('stops streaming when the actual codec is unsupported and ignores stale video', async() => {
    const {stream, context, decode, onDisplayError} = fixture()
    Decoder.isConfigSupported.mockResolvedValueOnce({supported: false})
    const socket = Socket.instances[0]!
    socket.open()
    socket.message(hevcHeader)
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.sent.at(-1)).toBe('off')
    expect(onDisplayError).toHaveBeenLastCalledWith('hevc-unsupported')
    socket.message(accessUnit(0))
    socket.message(jpegFrame())
    expect(decode).not.toHaveBeenCalled()
    expect(context.drawImage).not.toHaveBeenCalled()
    stream.retry()
    expect(socket.sent).toEqual(['hevc', 'on', 'off'])
    stream.stop()
  })

  it('distinguishes unsupported devices from a transient provider failure', async() => {
    const {stream, onDisplayError, onStatusChange} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    socket.message('hevc unavailable')
    expect(onDisplayError).not.toHaveBeenCalled()
    expect(socket.sent.at(-1)).toBe('off')
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    await vi.advanceTimersByTimeAsync(500)
    const replacement = Socket.instances[1]!
    replacement.open()
    expect(replacement.sent).toEqual(['hevc', 'on'])
    await showHevcFrame(replacement)
    expect(onStatusChange).toHaveBeenLastCalledWith(null)
    replacement.message('hevc unsupported')
    expect(onDisplayError).toHaveBeenLastCalledWith('coredevice-unsupported')
    stream.retry()
    await vi.advanceTimersByTimeAsync(10000)
    expect(replacement.sent.at(-1)).toBe('off')
    expect(Socket.instances).toHaveLength(2)
    stream.stop()
  })

  it.each([true, false])('retries on unlocked telemetry even if the error arrives first: %s', (errorFirst) => {
    const {device, stream, onStatusChange} = fixture()
    device.ios = {locked: null} as NonNullable<Device['ios']>
    const socket = Socket.instances[0]!
    socket.open()
    if (errorFirst) {
      socket.message('hevc unavailable')
      stream.checkEnabled()
      expect(socket.sent).toEqual(['hevc', 'on', 'off'])
    }

    device.ios.locked = false
    stream.checkEnabled()
    if (!errorFirst) {
      socket.message('hevc unavailable')
    }
    const replacement = Socket.instances[1]!
    replacement.open()
    expect(replacement.sent).toEqual(['hevc', 'on'])
    replacement.message('hevc unavailable')
    stream.checkEnabled()
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    expect(socket.sent).toEqual(['hevc', 'on', 'off'])
    expect(replacement.sent).toEqual(['hevc', 'on', 'off'])
    expect(Socket.instances).toHaveLength(2)
    stream.stop()
  })

  it('drops stalled decode work, requests a keyframe and discards stale output', async() => {
    const {stream, context} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    socket.message(hevcHeader)
    socket.message(accessUnit(0))
    await vi.advanceTimersByTimeAsync(0)
    const decoder = Decoder.instances[0]!
    for (let i = 0; i < 10; i += 1) {
      socket.message(accessUnit(1))
    }
    expect(decoder.decode).toHaveBeenCalledTimes(6)
    expect(decoder.reset).toHaveBeenCalledOnce()
    expect(socket.sent.filter(message => message === 'hevc keyframe')).toHaveLength(1)
    const stale = decoder.output(decoder.decode.mock.calls[0]![0].options.timestamp)
    expect(stale.close).toHaveBeenCalledOnce()
    expect(context.drawImage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1100)
    expect(socket.sent.filter(message => message === 'hevc keyframe')).toHaveLength(2)
    socket.message(accessUnit(0))
    decoder.output(decoder.decode.mock.calls[6]![0].options.timestamp)
    expect(context.drawImage).toHaveBeenCalledOnce()
    stream.stop()
  })

  it('rebuilds an errored decoder from a fresh keyframe on the same socket', async() => {
    const {stream, context, onDisplayError, onInputReady} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    await showHevcFrame(socket)
    socket.message(hevcInputReady)
    const first = Decoder.instances[0]!
    first.fail()

    expect(socket.sent.filter(message => message === 'hevc keyframe')).toHaveLength(1)
    const replacement = Decoder.instances[1]!
    socket.message(accessUnit(1))
    expect(replacement.decode).not.toHaveBeenCalled()
    const stale = first.output(first.decode.mock.calls[0]![0].options.timestamp)
    expect(stale.close).toHaveBeenCalledOnce()
    expect(context.drawImage).toHaveBeenCalledOnce()
    first.fail()
    expect(Decoder.instances).toHaveLength(2)

    socket.message(accessUnit(0))
    const recovered = replacement.output(replacement.decode.mock.calls[0]![0].options.timestamp)
    expect(context.drawImage).toHaveBeenLastCalledWith(recovered, 0, 0, 1170, 2532)
    expect(socket.readyState).toBe(Socket.OPEN)
    expect(onInputReady.mock.calls).toEqual([['screen-session']])
    expect(onDisplayError).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1100)
    expect(socket.sent.filter(message => message === 'hevc keyframe')).toHaveLength(1)
    stream.stop()
  })

  it('requests one more recovery keyframe when the first request gets no response', async() => {
    const {stream, onStatusChange} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    await showHevcFrame(socket)
    Decoder.instances[0]!.fail()

    await vi.advanceTimersByTimeAsync(1100)
    expect(socket.sent.filter(message => message === 'hevc keyframe')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(4900)
    expect(socket.sent.filter(message => message === 'hevc keyframe')).toHaveLength(2)
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    stream.stop()
  })

  it('stops decoder recovery after repeated errors', async() => {
    const {stream, onStatusChange, onInputReady} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    await showHevcFrame(socket)
    socket.message(hevcInputReady)

    for (let index = 0; index < 3; index += 1) {
      Decoder.instances[index]!.fail()
      socket.message(accessUnit(0))
    }
    expect(Decoder.instances).toHaveLength(3)
    expect(socket.sent.filter(message => message === 'hevc keyframe')).toHaveLength(2)
    expect(socket.sent.at(-1)).toBe('off')
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    expect(onInputReady).toHaveBeenLastCalledWith(null)
    stream.stop()
  })

  it('reports a stalled decoder when native video never produces a frame', async() => {
    const {stream, onStatusChange} = fixture()
    const socket = Socket.instances[0]!
    socket.open()
    socket.message(hevcHeader)
    await vi.advanceTimersByTimeAsync(6000)
    expect(socket.sent.at(-1)).toBe('off')
    expect(onStatusChange).toHaveBeenLastCalledWith('reconnecting')
    expect(Decoder.instances[0]!.close).toHaveBeenCalledOnce()
    stream.stop()
  })
})

describe('iPhone screen recovery', () => {
  it('retries a failed handshake and resumes screen interest on the new socket', async() => {
    const {stream} = fixture()
    Socket.instances[0]!.close()
    await vi.advanceTimersByTimeAsync(500)
    expect(Socket.instances).toHaveLength(2)
    Socket.instances[1]!.open()
    expect(Socket.instances[1]!.sent).toContain('on')
    Socket.instances[1]!.close()
    await vi.advanceTimersByTimeAsync(1000)
    Socket.instances[2]!.open()
    expect(Socket.instances[2]!.sent).toContain('on')
    stream.stop()
  })

  it.each([false, true])('shows the server automation guard before ownership metadata (WDA: %s)',
    async(wdaScreen) => {
      const {stream, onDisplayError, onInputReady, onWdaInputReady} = fixture('iOS', !wdaScreen, {}, wdaScreen)
      const socket = Socket.instances[0]!
      socket.open()
      socket.message('hevc automation')
      expect(onDisplayError).toHaveBeenLastCalledWith('hevc-automation')
      expect(socket.readyState).toBe(3)
      stream.retry()
      await vi.advanceTimersByTimeAsync(10000)
      expect(Socket.instances).toHaveLength(1)
      expect(onInputReady).not.toHaveBeenCalled()
      expect(onWdaInputReady).not.toHaveBeenCalled()
      stream.stop()
    })

  it('stops retrying after release or unmount and preserves Android behaviour', async() => {
    const {device, stream} = fixture()
    Socket.instances[0]!.close()
    device.using = false
    await vi.advanceTimersByTimeAsync(10000)
    expect(Socket.instances).toHaveLength(1)
    stream.stop()
    const next = fixture()
    Socket.instances[0]!.close()
    next.stream.stop()
    await vi.advanceTimersByTimeAsync(10000)
    expect(Socket.instances).toHaveLength(1)
    const android = fixture('Android')
    Socket.instances[0]!.close()
    await vi.advanceTimersByTimeAsync(10000)
    expect(Socket.instances).toHaveLength(1)
    android.stream.stop()
  })
})

describe('Android H.264 video', () => {
  const main = {id: 0, width: 1080, height: 2400, rotation: 0, revision: 'main-display'}
  const h264Header = (size = {width: 432, height: 960}) =>
    'h264 ' + JSON.stringify({codec: 'avc1.640028', ...size})

  async function h264Fixture(supported = true) {
    enableHevc()
    // A distinct decoder implementation, so the cached support answer is not reused.
    vi.stubGlobal('VideoDecoder', class extends Decoder {})
    Decoder.isConfigSupported.mockResolvedValue({supported})
    const view = fixture('Android')
    const socket = Socket.instances[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.message('displays ' + JSON.stringify({selected: main, singleTouch: false}))
    socket.message('start ' + JSON.stringify({display: main, quirks: {alwaysUpright: true}}))
    return {...view, socket}
  }

  async function showH264Frame(socket: Socket, header = h264Header(), size = {width: 432, height: 960}) {
    socket.message(header)
    socket.message(accessUnit(0))
    await vi.advanceTimersByTimeAsync(0)
    const decoder = Decoder.instances.at(-1)!
    return decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, size.width, size.height)
  }

  it('holds a frame turned before the device reports its rotation, on a device that does not fold'
  , async() => {
    enableHevc()
    vi.stubGlobal('VideoDecoder', class extends Decoder {})
    const {stream, device, context, screen} = fixture('Android', true
      , {display: {width: 1080, height: 2400, rotation: 0}})
    const socket = Socket.instances[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.message('start ' + JSON.stringify({quirks: {alwaysUpright: true}}))
    const portrait = {width: 432, height: 960}
    const landscape = {width: 960, height: 432}
    const decoder = async(size: typeof portrait) => {
      // the mock never drains its queue by itself
      Decoder.instances.at(-1)!.decodeQueueSize = 0
      socket.message(accessUnit(1))
      await vi.advanceTimersByTimeAsync(0)
      const active = Decoder.instances.at(-1)!
      return active.output(active.decode.mock.calls.at(-1)![0].options.timestamp, size.width, size.height)
    }
    await showH264Frame(socket)
    expect(context.drawImage).toHaveBeenCalledOnce()

    // Rotated to landscape: scrcpy's new frame comes before STF reports the rotation.
    socket.message(h264Header(landscape))
    socket.message(accessUnit(0))
    await vi.advanceTimersByTimeAsync(0)
    const first = Decoder.instances.at(-1)!
    first.output(first.decode.mock.calls.at(-1)![0].options.timestamp, landscape.width, landscape.height)
    expect(context.drawImage).toHaveBeenCalledOnce()
    device.display!.rotation = 90
    stream.checkEnabled()
    expect(context.drawImage).toHaveBeenCalledTimes(2)
    expect(context.drawImage).toHaveBeenLastCalledWith(expect.any(HTMLCanvasElement), 0, 0, 960, 432)
    expect(screen.rotation).toBe(90)

    // Back to portrait: STF reports the rotation first, and a landscape frame is still in flight.
    device.display!.rotation = 0
    stream.checkEnabled()
    await decoder(landscape)
    expect(context.drawImage).toHaveBeenCalledTimes(2)
    const upright = await decoder(portrait)
    expect(context.drawImage).toHaveBeenLastCalledWith(upright, 0, 0, 432, 960)
    expect(screen.rotation).toBe(0)

    // A rotation that is never reported holds a frame for 1.5 s at most, also on a still screen.
    await decoder(landscape)
    await vi.advanceTimersByTimeAsync(1000)
    expect(context.drawImage).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(500)
    expect(context.drawImage).toHaveBeenCalledTimes(4)
    expect(context.drawImage).toHaveBeenLastCalledWith(expect.any(HTMLCanvasElement), 0, 0, 960, 432)
    const late = await decoder(landscape)
    expect(context.drawImage).toHaveBeenLastCalledWith(late, 0, 0, 960, 432)

    // 90° to 270° keeps the frame's shape: ask for a frame, since a still screen sends none.
    // A turn that changes the shape restarts capture on the device by itself.
    socket.sent = []
    device.display!.rotation = 90
    stream.checkEnabled()
    await decoder(landscape)
    expect(socket.sent).toEqual([])
    device.display!.rotation = 270
    stream.checkEnabled()
    stream.checkEnabled()
    expect(socket.sent).toEqual(['h264 keyframe'])
    stream.stop()
  })

  async function turnedFixture() {
    enableHevc()
    vi.stubGlobal('VideoDecoder', class extends Decoder {})
    const view = fixture('Android', true, {display: {width: 1080, height: 2400, rotation: 0}})
    const socket = Socket.instances[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.message('start ' + JSON.stringify({quirks: {alwaysUpright: true}}))
    const frame = async(width: number, height: number) => {
      Decoder.instances.at(-1)!.decodeQueueSize = 0
      socket.message(accessUnit(1))
      await vi.advanceTimersByTimeAsync(0)
      const active = Decoder.instances.at(-1)!
      return active.output(active.decode.mock.calls.at(-1)![0].options.timestamp, width, height)
    }
    return {...view, socket, frame}
  }

  it('counts a held first frame as H.264 working once it is drawn', async() => {
    const {stream, socket, root, context} = await turnedFixture()
    // The device turned just before this viewer connected and never reports it.
    await showH264Frame(socket, h264Header({width: 960, height: 432}), {width: 960, height: 432})
    expect(context.drawImage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1500)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(root.getAttribute('data-screen-codec')).toBe('h264')
    await vi.advanceTimersByTimeAsync(10000)
    expect(socket.sent).not.toContain('jpeg')
    stream.stop()
  })

  it('does not paint a held frame over a newer one drawn when the wait ran out', async() => {
    const {stream, socket, context, frame} = await turnedFixture()
    await showH264Frame(socket, h264Header({width: 960, height: 432}), {width: 960, height: 432})
    expect(context.drawImage).not.toHaveBeenCalled()
    // A newer frame decodes at the bound, before the hold timer has run.
    const start = performance.now()
    const now = vi.spyOn(performance, 'now').mockReturnValue(start + 1500)
    const newer = await frame(960, 432)
    now.mockRestore()
    expect(context.drawImage).toHaveBeenLastCalledWith(newer, 0, 0, 960, 432)
    await vi.advanceTimersByTimeAsync(1500)
    expect(context.drawImage).toHaveBeenCalledOnce()
    stream.stop()
  })

  it('requests h264 when supported', async() => {
    enableHevc()
    vi.stubGlobal('VideoDecoder', class extends Decoder {})
    const {stream, root, context, onAndroidInputReady} = fixture('Android')
    const socket = Socket.instances[0]!
    socket.open()
    stream.checkEnabled()
    expect(socket.sent).not.toContain('on')
    await vi.advanceTimersByTimeAsync(0)
    expect(Decoder.isConfigSupported).toHaveBeenCalledWith({codec: 'avc1.640028', optimizeForLatency: true})
    expect(socket.binaryType).toBe('arraybuffer')
    expect(socket.sent.filter(message => !message.startsWith('size '))).toEqual(['h264', 'on'])

    socket.message('displays ' + JSON.stringify({selected: main, singleTouch: false}))
    socket.message('start ' + JSON.stringify({display: main, quirks: {alwaysUpright: true}}))
    const frame = await showH264Frame(socket)
    const decoder = Decoder.instances[0]!
    expect(decoder.configure).toHaveBeenCalledWith({codec: 'avc1.640028', optimizeForLatency: true})
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(frame, 0, 0, 432, 960)
    expect(root.getAttribute('data-screen-codec')).toBe('h264')
    expect(root.classList.contains('quirk-always-upright')).toBe(true)
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(main.revision)

    decoder.fail()
    expect(socket.sent.filter(message => message === 'h264 keyframe')).toHaveLength(1)
    stream.stop()
    expect(root.hasAttribute('data-screen-codec')).toBe(false)
  })

  it('does not request h264 when override is jpeg', async() => {
    localStorage.setItem('stf.screenCodec', 'jpeg')
    enableHevc()
    vi.stubGlobal('VideoDecoder', class extends Decoder {})
    const {stream} = fixture('Android')
    const socket = Socket.instances[0]!
    socket.open()
    expect(socket.sent).toContain('on')
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.sent).not.toContain('h264')
    expect(Decoder.isConfigSupported).not.toHaveBeenCalled()
    stream.stop()
  })

  it('does not request h264 when the browser cannot decode it', async() => {
    const {stream, socket} = await h264Fixture(false)
    expect(socket.sent).toContain('on')
    expect(socket.sent).not.toContain('h264')
    stream.stop()
  })

  function stubMediaSource() {
    const appended: Uint8Array[] = []
    const sources: EventTarget[] = []
    class Buffer extends EventTarget {
      updating = false
      mode = 'segments'
      appendBuffer = vi.fn((data: Uint8Array) => {
        appended.push(data)
      })
      remove = vi.fn()
      changeType = vi.fn()
      get buffered() {
        return {length: appended.length > 1 ? 1 : 0, start: () => 0, end: () => 0.017}
      }
    }
    class Source extends EventTarget {
      static isTypeSupported = vi.fn(() => true)
      readyState = 'open'
      buffer = new Buffer()
      addSourceBuffer = vi.fn(() => this.buffer)
      constructor() {
        super()
        sources.push(this)
      }
    }
    vi.stubGlobal('MediaSource', Source)
    vi.stubGlobal('URL', {createObjectURL: () => 'blob:screen', revokeObjectURL: vi.fn()})
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2)
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(432)
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(960)
    let drawNext: VideoFrameRequestCallback | undefined
    for (const [name, value] of [
      ['requestVideoFrameCallback', (callback: VideoFrameRequestCallback) => {
        drawNext = callback
        return 1
      }]
    , ['cancelVideoFrameCallback', vi.fn()]
    ] as const) {
      Object.defineProperty(HTMLVideoElement.prototype, name, {configurable: true, value})
      onTestFinished(() => {
        Reflect.deleteProperty(HTMLVideoElement.prototype, name)
      })
    }
    const draw = () => drawNext?.(0, {} as VideoFrameCallbackMetadata)
    return {sources, appended, draw}
  }

  // [kind][Annex B]: SPS, PPS and an IDR slice.
  const mseKeyframe = () => Uint8Array.of(0, 0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xac, 0, 0, 0, 1, 0x68, 0xee,
    0, 0, 0, 1, 0x65, 0x88).buffer

  it('plays h264 through Media Source Extensions where WebCodecs is missing', async() => {
    const {sources, appended, draw} = stubMediaSource()
    const {stream, root, context} = fixture('Android')
    const socket = Socket.instances[0]!
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.sent.filter(message => !message.startsWith('size '))).toEqual(['h264', 'on'])
    socket.message('displays ' + JSON.stringify({selected: main, singleTouch: false}))
    socket.message('start ' + JSON.stringify({display: main, quirks: {alwaysUpright: true}}))
    socket.message(h264Header())
    socket.message(mseKeyframe())
    expect(sources).toHaveLength(1)
    expect(appended).toHaveLength(1)
    const buffer = (sources[0] as unknown as {buffer: EventTarget}).buffer
    buffer.dispatchEvent(new Event('updateend'))
    buffer.dispatchEvent(new Event('updateend'))
    expect(appended).toHaveLength(2)
    draw()
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLVideoElement), 0, 0, 432, 960)
    expect(root.getAttribute('data-screen-codec')).toBe('h264')
    stream.stop()
  })

  it('prefers WebCodecs to Media Source Extensions', async() => {
    const {sources} = stubMediaSource()
    const {stream, socket} = await h264Fixture()
    await showH264Frame(socket)
    expect(Decoder.instances).toHaveLength(1)
    expect(sources).toHaveLength(0)
    stream.stop()
  })

  it('renders JPEG when provider ignores h264', async() => {
    const {stream, root, decode, context, onAndroidInputReady} = await h264Fixture()
    const socket = Socket.instances[0]!
    socket.message(jpegFrame())
    await vi.advanceTimersByTimeAsync(0)
    expect(decode).toHaveBeenCalledOnce()
    const blob = decode.mock.calls[0]![0] as Blob
    expect(blob.type).toBe('image/jpeg')
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(root.getAttribute('data-screen-codec')).toBe('jpeg')
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(main.revision)
    expect(Decoder.instances).toHaveLength(0)
    stream.stop()
  })

  it('falls back to jpeg on decoder error and stays on jpeg until reconnect', async() => {
    const {stream, root, screen, decode, context} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    const scaler = screen.inputScaler
    expect(scaler).toBeDefined()
    socket.sent = []
    for (let i = 0; i < 3; i++) {
      Decoder.instances.at(-1)!.fail()
    }
    expect(socket.sent.filter(message => message !== 'h264 keyframe')).toEqual(['jpeg', 'off', 'on'])
    expect(Decoder.instances.at(-1)!.state).toBe('closed')
    expect(screen.inputScaler).toBe(scaler)
    const decoders = Decoder.instances.length

    socket.message(h264Header())
    socket.message(accessUnit(0))
    await vi.advanceTimersByTimeAsync(0)
    expect(Decoder.instances).toHaveLength(decoders)

    socket.message('start ' + JSON.stringify({display: main, quirks: {alwaysUpright: false}}))
    socket.message(jpegFrame())
    await vi.advanceTimersByTimeAsync(0)
    expect(decode).toHaveBeenCalledOnce()
    expect(context.drawImage).toHaveBeenCalledTimes(2)
    expect(root.getAttribute('data-screen-codec')).toBe('jpeg')

    socket.close()
    stream.retry()
    const replacement = Socket.instances[1]!
    replacement.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(replacement.sent.filter(message => !message.startsWith('size '))).toEqual(['h264', 'on'])
    stream.stop()
  })

  it('reports sound while the connection that offered it is open', async() => {
    const {stream, onAndroidAudio} = await h264Fixture()
    const socket = Socket.instances[0]!
    expect(onAndroidAudio).not.toHaveBeenCalled()
    socket.message('audio available')
    expect(onAndroidAudio).toHaveBeenLastCalledWith(true)
    socket.onclose!()
    expect(onAndroidAudio).toHaveBeenLastCalledWith(false)
    stream.stop()
  })

  it('falls back to jpeg when the device reports h264 unavailable', async() => {
    const {stream, onDisplayError, onStatusChange} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    socket.sent = []
    socket.message('h264 unavailable')
    // the device already moved this viewer to minicap
    expect(socket.sent).toEqual(['jpeg'])
    expect(Decoder.instances[0]!.close).toHaveBeenCalled()
    expect(onDisplayError).not.toHaveBeenCalled()
    expect(onStatusChange).not.toHaveBeenCalledWith('disconnected')
    stream.stop()
  })

  it('drops the upright counter-rotation when a rotated device falls back to jpeg', async() => {
    const {stream, positioner, context} = await h264Fixture()
    const socket = Socket.instances[0]!
    const flipped = {...main, rotation: 180, revision: 'flipped'}
    socket.message('displays ' + JSON.stringify({selected: flipped, singleTouch: false}))
    socket.message('start ' + JSON.stringify({display: flipped, quirks: {alwaysUpright: true}}))
    await showH264Frame(socket, h264Header({width: 100, height: 200}), {width: 100, height: 200})
    expect(positioner.style.transform).toMatch(/rotate\(-?180deg\)/)

    socket.message('h264 unavailable')
    // minicap-bin frames are not upright; this one has the same size as the last
    socket.message('start ' + JSON.stringify({display: flipped, quirks: {alwaysUpright: false}}))
    context.drawImage.mockClear()
    socket.message(jpegFrame())
    await vi.advanceTimersByTimeAsync(0)
    expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(expect.anything(), 0, 0, 100, 200)
    expect(positioner.style.transform).toBe('')
    stream.stop()
  })

  it('answers a refusal during negotiation with jpeg only', async() => {
    const {stream, root, context} = await h264Fixture()
    const socket = Socket.instances[0]!
    socket.sent = []
    socket.message('h264 unavailable')
    expect(socket.sent).toEqual(['jpeg'])
    socket.message(jpegFrame())
    await vi.advanceTimersByTimeAsync(0)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(root.getAttribute('data-screen-codec')).toBe('jpeg')
    stream.stop()
  })

  it('falls back when a decoder stops producing frames after a drop', async() => {
    const {stream} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    socket.sent = []
    // the decoder never outputs again: every overflow resets it and asks for a key
    for (let second = 0; second < 14; second += 1) {
      for (let i = 0; i < 7; i += 1) {
        socket.message(accessUnit(i === 0 ? 0 : 1))
      }
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(socket.sent).not.toContain('jpeg')
    for (let second = 0; second < 2; second += 1) {
      for (let i = 0; i < 7; i += 1) {
        socket.message(accessUnit(i === 0 ? 0 : 1))
      }
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(socket.sent.filter(message => message !== 'h264 keyframe')).toEqual(['jpeg', 'off', 'on'])
    stream.stop()
  })

  it('keeps h264 when frames come back after a drop', async() => {
    const {stream} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    const decoder = Decoder.instances[0]!
    for (let i = 0; i < 7; i += 1) {
      socket.message(accessUnit(1))
    }
    expect(decoder.reset).toHaveBeenCalled()
    socket.message(accessUnit(0))
    decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, 432, 960)
    await vi.advanceTimersByTimeAsync(60000)
    expect(socket.sent).not.toContain('jpeg')
    stream.stop()
  })

  it('falls back to jpeg when no h264 frame is decoded within 10 s of subscribing', async() => {
    const {stream, root, context} = await h264Fixture()
    const socket = Socket.instances[0]!
    expect(socket.sent).toContain('on')
    socket.sent = []
    await vi.advanceTimersByTimeAsync(9999)
    expect(socket.sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    // the device still has this viewer on H.264: re-subscribe to reach minicap
    expect(socket.sent).toEqual(['jpeg', 'off', 'on'])
    socket.message('start ' + JSON.stringify({display: main, quirks: {alwaysUpright: false}}))
    socket.message(jpegFrame())
    await vi.advanceTimersByTimeAsync(0)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(root.getAttribute('data-screen-codec')).toBe('jpeg')
    stream.stop()
  })

  it('falls back after 10 s when decoded frames never match the display', async() => {
    const {stream, context} = await h264Fixture()
    const socket = Socket.instances[0]!
    socket.sent = []
    // landscape frames for a portrait display are decoded but never drawn
    await showH264Frame(socket, h264Header({width: 960, height: 432}), {width: 960, height: 432})
    expect(context.drawImage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10000)
    expect(socket.sent.filter(message => message !== 'h264 keyframe')).toEqual(['jpeg', 'off', 'on'])
    stream.stop()
  })

  it('keeps h264 when the first frame comes before the 10 s bound', async() => {
    const {stream, shown} = await h264Fixture()
    const socket = Socket.instances[0]!
    await vi.advanceTimersByTimeAsync(5000)
    await showH264Frame(socket)
    await vi.advanceTimersByTimeAsync(60000)
    expect(socket.sent).not.toContain('jpeg')

    // a new subscription gets its own bound, a hidden screen none
    shown.mockReturnValue(false)
    stream.checkEnabled()
    await vi.advanceTimersByTimeAsync(60000)
    expect(socket.sent).not.toContain('jpeg')
    shown.mockReturnValue(true)
    stream.checkEnabled()
    await vi.advanceTimersByTimeAsync(10000)
    expect(socket.sent).toContain('jpeg')
    stream.stop()
  })

  it('does not fall back while the screen is idle or hidden', async() => {
    const {stream, shown} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    await vi.advanceTimersByTimeAsync(30000)
    expect(socket.sent).not.toContain('jpeg')

    shown.mockReturnValue(false)
    stream.checkEnabled()
    expect(socket.sent.at(-1)).toBe('off')
    expect(Decoder.instances[0]!.close).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30000)
    shown.mockReturnValue(true)
    stream.checkEnabled()
    expect(socket.sent).toContain('on')
    expect(socket.sent).not.toContain('jpeg')

    await showH264Frame(socket)
    expect(Decoder.instances).toHaveLength(2)
    stream.stop()
  })

  it('reopens decoder on header change', async() => {
    const {stream} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    const first = Decoder.instances[0]!
    socket.message(h264Header({width: 960, height: 432}))
    await vi.advanceTimersByTimeAsync(0)
    expect(first.close).toHaveBeenCalled()
    expect(Decoder.instances).toHaveLength(2)
    stream.stop()
  })

  it('keeps decoder on identical header', async() => {
    const {stream, context} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    const decoder = Decoder.instances[0]!
    socket.message(h264Header())
    socket.message(accessUnit(2))
    await vi.advanceTimersByTimeAsync(0)
    expect(Decoder.instances).toHaveLength(1)
    expect(decoder.close).not.toHaveBeenCalled()
    expect(decoder.reset).toHaveBeenCalledOnce()
    const frame = decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, 432, 960)
    expect(context.drawImage).toHaveBeenLastCalledWith(frame, 0, 0, 432, 960)
    stream.stop()
  })

  it('holds decoded frames during a panel switch and asks for a keyframe once confirmed', async() => {
    enableHevc()
    vi.stubGlobal('VideoDecoder', class extends Decoder {})
    const view = foldFixture(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(view.socket.sent).toContain('h264')
    view.announce(view.unfolded, 'unfolded')
    view.start(view.unfolded)
    await showH264Frame(view.socket, h264Header({width: 453, height: 544}), {width: 453, height: 544})
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.unfolded.revision)

    expect(view.stream.prepareFoldSwitch('folded')).toBe(true)
    view.socket.sent = []
    view.announce(view.folded)
    // the panel switch asks for its keyframe once confirmed, not on `displays`
    expect(view.socket.sent).not.toContain('h264 keyframe')
    const decoder = Decoder.instances[0]!
    view.socket.message(accessUnit(1))
    decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, 226, 579)
    expect(view.context.drawImage).toHaveBeenCalledOnce()

    view.socket.sent = []
    view.stream.acceptFoldSwitch(view.folded.revision)
    expect(view.socket.sent).toEqual(['h264 keyframe'])
    view.socket.message(accessUnit(0))
    decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, 226, 579)
    expect(view.context.drawImage).toHaveBeenCalledTimes(2)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.folded.revision)
    view.stream.stop()
  })

  it('asks for a keyframe once per display change while on h264', async() => {
    const {stream, socket} = await h264Fixture()
    const keyframes = () => socket.sent.filter(message => message === 'h264 keyframe').length
    await showH264Frame(socket)
    const before = keyframes()
    const rotated = {...main, rotation: 180, revision: 'rotated'}
    socket.message('displays ' + JSON.stringify({selected: rotated, singleTouch: false}))
    expect(keyframes()).toBe(before + 1)
    // the same revision again is not a change
    socket.message('displays ' + JSON.stringify({selected: rotated, singleTouch: false}))
    expect(keyframes()).toBe(before + 1)
    stream.stop()
  })

  it('does not ask for a keyframe on a display change while on jpeg', async() => {
    const {stream, socket} = await h264Fixture(false)
    const rotated = {...main, rotation: 180, revision: 'rotated'}
    socket.message('displays ' + JSON.stringify({selected: rotated, singleTouch: false}))
    expect(socket.sent).not.toContain('h264 keyframe')
    stream.stop()
  })

  it('stale-size frame after 90° rotation is not presented and input not ready', async() => {
    const {stream, context, onAndroidInputReady} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    const landscape = {...main, rotation: 90, revision: 'landscape'}
    socket.message('displays ' + JSON.stringify({selected: landscape, singleTouch: false}))
    const decoder = Decoder.instances[0]!
    socket.message(accessUnit(1))
    decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, 432, 960)
    expect(context.drawImage).toHaveBeenCalledOnce()
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(null)

    // The restarted encoder sends the rotated geometry, aligned to 8 pixels.
    const frame = await showH264Frame(socket, h264Header({width: 960, height: 432}), {width: 960, height: 432})
    expect(context.drawImage).toHaveBeenLastCalledWith(frame, 0, 0, 960, 432)
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(landscape.revision)
    stream.stop()
  })

  it('stale frame during fold without pending switch is not presented', async() => {
    enableHevc()
    vi.stubGlobal('VideoDecoder', class extends Decoder {})
    const view = foldFixture(true)
    await vi.advanceTimersByTimeAsync(0)
    view.announce(view.unfolded, 'unfolded')
    view.start(view.unfolded)
    await showH264Frame(view.socket, h264Header({width: 453, height: 544}), {width: 453, height: 544})
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.unfolded.revision)

    view.announce(view.folded)
    const decoder = Decoder.instances[0]!
    view.socket.message(accessUnit(1))
    decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, 453, 544)
    expect(view.context.drawImage).toHaveBeenCalledOnce()
    expect(view.onAndroidInputReady).not.toHaveBeenLastCalledWith(view.folded.revision)

    await showH264Frame(view.socket, h264Header({width: 224, height: 576}), {width: 224, height: 576})
    expect(view.context.drawImage).toHaveBeenCalledTimes(2)
    expect(view.onAndroidInputReady).toHaveBeenLastCalledWith(view.folded.revision)
    view.stream.stop()
  })

  it('draws decoded frames despite a stale start banner revision', async() => {
    const {stream, root, context, onAndroidInputReady} = await h264Fixture()
    const socket = Socket.instances[0]!
    await showH264Frame(socket)
    const rotated = {...main, rotation: 180, revision: 'rotated'}
    socket.message('displays ' + JSON.stringify({selected: rotated, singleTouch: false}))
    socket.message('start ' + JSON.stringify({display: main, quirks: {alwaysUpright: false}}))
    expect(root.classList.contains('quirk-always-upright')).toBe(false)
    const decoder = Decoder.instances[0]!
    socket.message(accessUnit(1))
    decoder.output(decoder.decode.mock.calls.at(-1)![0].options.timestamp, 432, 960)
    expect(context.drawImage).toHaveBeenCalledTimes(2)
    expect(onAndroidInputReady).toHaveBeenLastCalledWith(rotated.revision)
    stream.stop()
  })

  describe('recording', () => {
    const keyframe = (sps = 0x1f) => Uint8Array.from([2
    , 0, 0, 0, 1, 0x67, 0x42, 0x80, sps, 0xda, 0, 0, 0, 1, 0x68, 0xce, 0, 0, 0, 1, 0x65, 0x88]).buffer

    async function recordingFixture() {
      const view = await h264Fixture()
      const callbacks = {onStart: vi.fn(), onPart: vi.fn(), onEnd: vi.fn()}
      expect(view.stream.startRecording(callbacks)).toBe(false)
      await showH264Frame(view.socket)
      expect(view.onAndroidCodec).toHaveBeenLastCalledWith('h264')
      view.socket.sent = []
      expect(view.stream.startRecording(callbacks)).toBe(true)
      expect(view.stream.startRecording(callbacks)).toBe(false)
      expect(view.socket.sent).toEqual(['h264 keyframe'])
      view.socket.message(keyframe())
      expect(callbacks.onStart).toHaveBeenCalledOnce()
      expect(callbacks.onPart).not.toHaveBeenCalled()
      return {...view, callbacks}
    }

    it('saves one file on stop, and can start again', async() => {
      const {stream, socket, callbacks} = await recordingFixture()
      // another viewer made the encoder restart
      socket.message(h264Header())
      socket.message(keyframe())
      stream.stopRecording()
      expect(callbacks.onPart).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 1)
      expect(callbacks.onEnd).toHaveBeenCalledExactlyOnceWith('user', 1)
      expect(stream.startRecording(callbacks)).toBe(true)
      stream.stop()
    })

    it('goes on in a second file after a new header', async() => {
      const {stream, socket, callbacks} = await recordingFixture()
      socket.message(h264Header({width: 960, height: 432}))
      expect(callbacks.onPart).not.toHaveBeenCalled()
      socket.message(keyframe(0x20))
      expect(callbacks.onPart).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 1)
      expect(callbacks.onEnd).not.toHaveBeenCalled()
      stream.stopRecording()
      expect(callbacks.onEnd).toHaveBeenCalledExactlyOnceWith('user', 2)
      stream.stop()
    })

    type Interruption = [string, (view: Awaited<ReturnType<typeof recordingFixture>>) => void]
    const interruptions: Interruption[] = [
      ['the tab is hidden', ({hidden, stream}) => {
        hidden.mockReturnValue(true)
        stream.checkEnabled()
      }]
    , ['the device is released', ({device, stream}) => {
        device.using = false
        stream.checkEnabled()
      }]
    , ['the connection is lost', ({socket}) => socket.close()]
    , ['the screen falls back to JPEG', ({socket}) => socket.message('h264 unavailable')]
    , ['the page is left', ({stream}) => stream.stop()]
    ]
    it.each(interruptions)('saves what was recorded when %s', async(_, interrupt) => {
      const view = await recordingFixture()
      interrupt(view)
      expect(view.callbacks.onPart).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 1)
      expect(view.callbacks.onEnd).toHaveBeenCalledExactlyOnceWith('interrupted', 1)
      expect(view.onAndroidCodec).toHaveBeenLastCalledWith(null)
      expect(view.stream.startRecording(view.callbacks)).toBe(false)
      view.stream.stop()
      expect(view.callbacks.onEnd).toHaveBeenCalledOnce()
    })

    it('is not offered on the JPEG screen', async() => {
      const {stream, socket, onAndroidCodec} = await h264Fixture(false)
      socket.message(jpegFrame())
      await vi.advanceTimersByTimeAsync(0)
      expect(onAndroidCodec).toHaveBeenLastCalledWith('jpeg')
      expect(stream.startRecording({onStart: vi.fn(), onPart: vi.fn(), onEnd: vi.fn()})).toBe(false)
      stream.stop()
    })
  })
})

describe('paused stream', () => {
  it.each(['Android', 'iOS'])('keeps the last frame of %s until the next one', async(platform) => {
    const {stream, root, context, shown, paused, onStatusChange} = fixture(platform, false, {}, platform === 'iOS')
    const frame = async() => {
      Socket.instances.at(-1)!.message(new Blob([jpegFrame()], {type: 'image/jpeg'}))
      await vi.advanceTimersByTimeAsync(0)
    }
    stream.checkEnabled()
    Socket.instances[0]!.open()
    await frame()
    expect(root.classList.contains('has-frame')).toBe(true)
    context.clearRect.mockClear()
    onStatusChange.mockClear()

    shown.mockReturnValue(false)
    paused.mockReturnValue(true)
    stream.checkEnabled()
    expect([...root.classList]).toEqual(expect.arrayContaining(['has-frame', 'stale']))
    expect(context.clearRect).not.toHaveBeenCalled()

    shown.mockReturnValue(true)
    paused.mockReturnValue(false)
    stream.checkEnabled()
    expect(root.classList.contains('stale')).toBe(true)
    if (Socket.instances.at(-1)!.readyState === 0) {
      Socket.instances.at(-1)!.open()
    }
    await frame()
    expect(root.classList.contains('has-frame')).toBe(true)
    expect(root.classList.contains('stale')).toBe(false)
    expect(onStatusChange).not.toHaveBeenCalledWith('reconnecting')
    stream.stop()
  })
})
