import {act, useImperativeHandle} from 'react'
import {createRoot} from 'react-dom/client'
import {MantineProvider} from '@mantine/core'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {RecordingCallbacks} from '../screen/screen-recorder'
import type {AndroidScreenCodec} from '../screen/screen-stream'
import {RecordButton} from './RecordButton'
import {useScreenRecording} from './use-screen-recording'

const {saveAs, show} = vi.hoisted(() => ({saveAs: vi.fn(), show: vi.fn()}))
vi.mock('file-saver', () => ({saveAs}))
vi.mock('@mantine/notifications', () => ({notifications: {show}}))

describe('Record button', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let setCodec: (codec: AndroidScreenCodec) => void
  let callbacks: RecordingCallbacks | null
  const stopRecording = vi.fn()
  const file = new Blob(['video'])

  function Harness() {
    const recording = useScreenRecording('10.0.0.5:5555')
    setCodec = recording.setCodec
    useImperativeHandle(recording.screenRef, () => ({
      startRecording: (value) => {
        callbacks = value
        return true
      }
      , stopRecording
    }), [])
    return <RecordButton recording={recording} />
  }

  beforeEach(async() => {
    vi.useFakeTimers({now: new Date(2026, 11, 23, 9, 5, 7)})
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
      matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
    }))
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    callbacks = null
    saveAs.mockReset()
    show.mockReset()
    stopRecording.mockReset()
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async() => root.render(<MantineProvider><Harness /></MantineProvider>))
  })

  afterEach(async() => {
    await act(async() => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const button = () => host.querySelector('button')!
  const click = () => act(async() => button().click())

  async function record() {
    await act(async() => setCodec('h264'))
    await click()
    await act(async() => callbacks!.onStart())
  }

  it.each<[AndroidScreenCodec, string]>([
    ['jpeg', 'Recording needs the H.264 screen. This screen is streamed as JPEG.']
    , [null, 'Recording is available once the screen is shown.']
  ])('is off with the reason while the codec is %s', async(codec, reason) => {
    await act(async() => setCodec(codec))
    expect(button().getAttribute('aria-disabled')).toBe('true')
    await click()
    expect(callbacks).toBeNull()
    await act(async() => {
      button().focus()
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(reason)
  })

  it('shows how long it has been recording, then saves the file', async() => {
    await act(async() => setCodec('h264'))
    expect(button().hasAttribute('data-disabled')).toBe(false)
    await click()
    expect(button().textContent).toBe('…')
    // The time counts from the first recorded frame.
    await act(async() => vi.advanceTimersByTimeAsync(3000))
    await act(async() => callbacks!.onStart())
    expect(button().textContent).toBe('0:00')
    await act(async() => vi.advanceTimersByTimeAsync(65_000))
    expect(button().textContent).toBe('1:05')
    expect(button().getAttribute('aria-label')).toBe('Stop recording (1:05)')

    await click()
    expect(stopRecording).toHaveBeenCalledOnce()
    await act(async() => {
      callbacks!.onPart(file, 1)
      callbacks!.onEnd('user', 1)
    })
    expect(saveAs).toHaveBeenCalledExactlyOnceWith(file, '10.0.0.5_5555_2026-12-23_09-05-07.mp4')
    expect(show).not.toHaveBeenCalled()
    expect(button().getAttribute('aria-label')).toBe('Record screen')
  })

  it('reserves the timer width before the first frame and across minute changes', async() => {
    await act(async() => setCodec('h264'))
    const width = button().style.width
    expect(['', 'auto']).not.toContain(width)
    expect(button().textContent).toBe('0:00')
    await click()
    expect(button().style.width).toBe(width)
    await act(async() => callbacks!.onStart())
    await act(async() => vi.advanceTimersByTimeAsync(599_000))
    expect(button().textContent).toBe('9:59')
    expect(button().style.width).toBe(width)
    await act(async() => vi.advanceTimersByTimeAsync(1000))
    expect(button().textContent).toBe('10:00')
    expect(button().style.width).toBe(width)
    await act(async() => callbacks!.onEnd('user', 1))
    expect(button().style.width).toBe(width)
    expect(button().textContent).toBe('0:00')
  })

  it('numbers the further files', async() => {
    await record()
    await act(async() => {
      callbacks!.onPart(file, 1)
      callbacks!.onPart(file, 2)
    })
    expect(saveAs).toHaveBeenLastCalledWith(file, '10.0.0.5_5555_2026-12-23_09-05-07_part2.mp4')
    expect(button().getAttribute('aria-label')).toMatch(/^Stop recording/)
  })

  it.each([
    ['interrupted' as const, 1, /The recording up to then was saved/]
    , ['interrupted' as const, 0, /Nothing was recorded/]
    , ['limit' as const, 1, /size limit.*300 MB/]
  ])('says why it stopped: %s, %i files', async(reason, parts, message) => {
    await record()
    await act(async() => callbacks!.onEnd(reason, parts))
    // It stays until the user is back in this tab.
    expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: 'Recording stopped', message: expect.stringMatching(message), autoClose: false
    }))
    expect(button().getAttribute('aria-label')).toBe('Record screen')
  })
})
