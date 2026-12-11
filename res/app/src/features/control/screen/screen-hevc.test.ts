import {afterEach, describe, expect, it, vi} from 'vitest'
import {startHevcScreen} from './screen-hevc'

class Decoder {
  static instances: Decoder[] = []
  static isConfigSupported = vi.fn(async(_config: VideoDecoderConfig) => ({supported: true}))
  state: CodecState = 'unconfigured'
  configure = vi.fn((_config: VideoDecoderConfig) => {
    this.state = 'configured'
  })
  close = vi.fn(() => {
    this.state = 'closed'
  })
  constructor(readonly init: VideoDecoderInit) {
    Decoder.instances.push(this)
  }
}

function start(header: object) {
  Decoder.instances = []
  vi.stubGlobal('VideoDecoder', Decoder)
  vi.stubGlobal('EncodedVideoChunk', class {})
  const callbacks = {onFrame: vi.fn(), onKeyframe: vi.fn(), onError: vi.fn()}
  const session = startHevcScreen(JSON.stringify(header), callbacks)
  return {session, callbacks}
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WebCodecs screen header', () => {
  it('avc1 header without description is accepted, hev1 without description is rejected', async() => {
    const avc = start({codec: 'avc1.640028', width: 1080, height: 2400})
    await vi.waitFor(() => expect(Decoder.instances).toHaveLength(1))
    expect(Decoder.instances[0]!.configure).toHaveBeenCalledWith({codec: 'avc1.640028', optimizeForLatency: true})
    expect(avc.callbacks.onKeyframe).toHaveBeenCalledOnce()
    expect(avc.callbacks.onError).not.toHaveBeenCalled()
    avc.session.close()

    const hevc = start({codec: 'hev1.1.6.L123.B0'})
    await vi.waitFor(() => expect(hevc.callbacks.onError).toHaveBeenCalledWith('unavailable'))
    expect(Decoder.instances).toHaveLength(0)
  })

  it('still configures hvc1 and avc1 from a description', async() => {
    const hevc = start({codec: 'hvc1.1.6.L123.B0', description: btoa('config')})
    await vi.waitFor(() => expect(Decoder.instances).toHaveLength(1))
    expect(Decoder.instances[0]!.configure).toHaveBeenCalledWith(expect.objectContaining({
      codec: 'hvc1.1.6.L123.B0', description: Uint8Array.from('config', c => c.charCodeAt(0))
    }))
    hevc.session.close()

    const avc = start({codec: 'avc1.640028', description: btoa('avcc')})
    await vi.waitFor(() => expect(Decoder.instances).toHaveLength(1))
    expect(Decoder.instances[0]!.configure).toHaveBeenCalledWith(expect.objectContaining({codec: 'avc1.640028'
      , description: Uint8Array.from('avcc', c => c.charCodeAt(0))}))
    avc.session.close()
  })
})
