import {PassThrough} from 'node:stream'
import {expect} from 'chai'
import sinon from 'sinon'
import {createDeviceAudio, type AudioCodec} from '../../lib/units/device/plugins/screen/audio.js'

// setImmediate stays real
const flush = async() => {
  for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setImmediate(resolve))
  }
}

function header(size: number, config = false) {
  const out = Buffer.alloc(12)
  out.writeBigUInt64BE(config ? 1n << 62n : 1000n, 0)
  out.writeUInt32BE(size, 8)
  return out
}
const packet = (data: string, config = false) =>
  Buffer.concat([header(data.length, config), Buffer.from(data)])
const OPUS = Buffer.from('\0opus')
const RAW = Buffer.from('\0\0raw')

describe('device sound', () => {
  let clock: sinon.SinonFakeTimers
    , commands: string[]
    , sockets: PassThrough[]
    , shells: PassThrough[]
    , killed: Array<() => void> | null
    , openShell: (() => Promise<void>) | null

  beforeEach(() => {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    commands = []
    sockets = []
    shells = []
    killed = null
    openShell = null
  })
  afterEach(() => clock.restore())

  const starts = () => commands.filter(command => command.includes('app_process'))
  const scidOf = (command: string) => /scid=\[?(\w)\]?(\w{7})/.exec(command)!.slice(1).join('')

  function create(overrides = {}) {
    const adb = {
      async shell(_serial: string, command: string | string[]) {
        commands.push(String(command))
        const out = new PassThrough()
        if (String(command).includes('pkill')) {
          if (killed) {
            killed.push(() => out.end())
          }
          else {
            out.end()
          }
          return out
        }
        await openShell?.()
        shells.push(out)
        return out
      }
    , async openLocal() {
        const socket = new PassThrough()
        sockets.push(socket)
        return socket
      }
    }
    const log = {debug() {}, info() {}, warn: sinon.spy(), error() {}}
    return createDeviceAudio({
      adb, serial: 'phone', log, sdk: 31, enabled: true
    , jar: {path: '/data/local/tmp/jar', available: true}, ...overrides
    })
  }

  function listener(codec: AudioCodec = 'opus') {
    const got: string[] = []
    return {
      got, codec
    , start: (started: AudioCodec) => got.push(`start ${started}`)
    , packet: (data: Buffer) => got.push(String(data))
    , unavailable: () => got.push('unavailable')
    }
  }

  it('is offered only with the option, the jar and Android 12', () => {
    expect(create().available()).to.equal(true)
    expect(create({enabled: false}).available()).to.equal(false)
    expect(create({sdk: 30}).available()).to.equal(false)
    expect(create({jar: {path: null, available: false}}).available()).to.equal(false)
    const refused = listener()
    create({enabled: false}).join('a', refused)
    expect(refused.got).to.eql(['unavailable'])
    expect(commands).to.eql([])
  })

  it('captures media sound once for all listeners, and ends with the last one', async() => {
    const audio = create()
    const first = listener()
    const second = listener()
    audio.join('a', first)
    await flush()
    expect(starts()).to.have.length(1)
    expect(starts()[0]).to.include('video=false control=false').and.include('audio_codec=opus')
    // the playback source would let VoIP calls through
    expect(starts()[0]).not.to.match(/audio_source|audio_dup/)
    sockets[0]!.write(Buffer.concat([OPUS, packet('OpusHead', true), packet('one')]))
    await flush()
    audio.join('b', second)
    sockets[0]!.write(packet('two'))
    await flush()
    expect(first.got).to.eql(['start opus', 'one', 'two'])
    expect(second.got).to.eql(['start opus', 'two'])

    audio.leave('a')
    await flush()
    expect(commands).to.have.length(1)
    audio.leave('b')
    await flush()
    expect(commands).to.have.length(2)
    expect(commands[1]).to.include('pkill')
    expect(scidOf(commands[1]!)).to.equal(scidOf(commands[0]!))
    expect(sockets[0]!.destroyed).to.equal(true)
    expect(shells[0]!.destroyed).to.equal(true)
  })

  it('changes to raw sound for a listener without Opus, one capture at a time', async() => {
    const audio = create()
    const first = listener()
    const second = listener('raw')
    audio.join('a', first)
    await flush()
    sockets[0]!.write(OPUS)
    await flush()
    killed = []
    audio.join('b', second)
    sockets[0]!.write(packet('late'))
    await flush()
    expect(starts()).to.have.length(1)
    killed.forEach(done => done())
    await flush()
    expect(starts()).to.have.length(2)
    expect(starts()[1]).to.include('audio_codec=raw')
    sockets[1]!.write(Buffer.concat([RAW, packet('pcm')]))
    await flush()
    expect(first.got).to.eql(['start opus', 'start raw', 'pcm'])
    expect(second.got).to.eql(['start raw', 'pcm'])
    // the first one is not interrupted again
    audio.leave('b')
    await flush()
    expect(starts()).to.have.length(2)
    sockets[1]!.write(packet('more'))
    await flush()
    expect(first.got.at(-1)).to.equal('more')
  })

  it('skips a listener that does not confirm, without holding up others', async() => {
    const audio = create()
    const slow = listener()
    const quick = listener()
    audio.join('slow', slow)
    audio.join('quick', quick)
    await flush()
    sockets[0]!.write(OPUS)
    for (let i = 1; i <= 100; i++) {
      sockets[0]!.write(packet(String(i)))
      if (i % 10 === 0) {
        await flush()
        audio.confirm('quick')
      }
    }
    await flush()
    expect(quick.got.at(-1)).to.equal('100')
    expect(slow.got.at(-1)).to.equal('50')
    audio.confirm('slow')
    sockets[0]!.write(packet('now'))
    await flush()
    expect(slow.got.at(-1)).to.equal('now')
  })

  it('drops a listener that confirms nothing any more, and ends the capture', async() => {
    const audio = create()
    const gone = listener()
    audio.join('gone', gone)
    await flush()
    sockets[0]!.write(OPUS)
    for (let i = 0; i < 60; i++) {
      sockets[0]!.write(packet('x'))
    }
    await flush()
    expect(commands).to.have.length(1)
    clock.tick(15001)
    sockets[0]!.write(packet('x'))
    await flush()
    expect(gone.got.at(-1)).to.equal('unavailable')
    expect(commands.at(-1)).to.include('pkill')
  })

  it('keeps a listener when many packets arrive at once after a pause', async() => {
    const audio = create()
    const patient = listener()
    audio.join('a', patient)
    await flush()
    sockets[0]!.write(OPUS)
    await flush()
    clock.tick(20000)
    sockets[0]!.write(Buffer.concat(Array.from({length: 60}, () => packet('x'))))
    await flush()
    expect(patient.got).not.to.include('unavailable')
    audio.confirm('a')
    sockets[0]!.write(packet('now'))
    await flush()
    expect(patient.got.at(-1)).to.equal('now')
  })

  it('tells the listeners when the capture fails, and lets them try again', async() => {
    const audio = create()
    const first = listener()
    audio.join('a', first)
    await flush()
    // what scrcpy sends when it cannot capture
    sockets[0]!.write(Buffer.alloc(5))
    await flush()
    expect(first.got).to.eql(['unavailable'])
    expect(commands.at(-1)).to.include('pkill')
    audio.join('a', first)
    await flush()
    expect(starts()).to.have.length(2)
    sockets[1]!.write(OPUS)
    await flush()
    sockets[1]!.end()
    await flush()
    expect(first.got).to.eql(['unavailable', 'start opus', 'unavailable'])
  })

  it('gives up on a capture that sends nothing', async() => {
    const audio = create()
    const first = listener()
    audio.join('a', first)
    await flush()
    clock.tick(10000)
    await flush()
    expect(first.got).to.eql(['unavailable'])
    expect(commands.at(-1)).to.include('pkill')
  })

  it('kills a server that started after its listener had left', async() => {
    let open!: () => void
    openShell = () => new Promise(resolve => {
      open = resolve
    })
    const audio = create()
    audio.join('a', listener())
    await flush()
    const stopped = audio.stop()
    await flush()
    expect(commands).to.have.length(2)
    open()
    await stopped
    expect(commands).to.have.length(3)
    expect(commands[2]).to.include('pkill')
    expect(shells[0]!.destroyed).to.equal(true)
    expect(sockets).to.eql([])
  })
})
