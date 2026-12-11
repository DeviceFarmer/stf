import assert from 'node:assert/strict'
import sinon from 'sinon'
import {createH264Viewer} from '../../lib/units/device/plugins/screen/h264/viewer.js'

type Sent = string | Buffer

function fakeIo(buffered = 0) {
  const sent: Sent[] = []
  const pending: {resolve: () => void; reject: (e: Error) => void}[] = []
  const state = {buffered, keyframes: 0, auto: true}
  const io = {
    send(data: Sent) {
      sent.push(data)
      if (state.auto) {
        return Promise.resolve()
      }
      return new Promise<void>((resolve, reject) => pending.push({resolve, reject}))
    }
    , bufferedAmount: () => state.buffered
    , requestKeyframe() {
      state.keyframes++
    }
  }
  return {io, sent, pending, state}
}

const kinds = (sent: Sent[]) => sent.filter(Buffer.isBuffer).map(b => b[0])
const frame = (b: number) => Buffer.from([b])

describe('createH264Viewer', () => {
  let clock: sinon.SinonFakeTimers

  beforeEach(() => {
    clock = sinon.useFakeTimers()
  })

  afterEach(() => {
    clock.restore()
  })

  it('drops deltas before first key and requests one', () => {
    const f = fakeIo()
    const v = createH264Viewer(f.io)
    assert.equal(f.state.keyframes, 1)
    v.frame(1, frame(9))
    assert.equal(f.sent.length, 0)
  })

  it('sends key as kind 2 after header', () => {
    const f = fakeIo()
    const v = createH264Viewer(f.io)
    v.header('{"w":1}')
    v.frame(1, frame(9))
    v.frame(0, frame(7))
    v.frame(1, frame(8))
    assert.equal(f.sent[0], 'h264 {"w":1}')
    assert.deepEqual(f.sent[1], Buffer.from([2, 7]))
    assert.deepEqual(f.sent[2], Buffer.from([1, 8]))
    assert.equal(f.sent.length, 3)
  })

  it('slow viewer does not stall others', () => {
    const fast = fakeIo()
    const slow = fakeIo()
    const viewers = [createH264Viewer(fast.io), createH264Viewer(slow.io)]
    const fan = (kind: 0 | 1 | 2, b: number) => viewers.forEach(v => v.frame(kind, frame(b)))
    slow.state.auto = false
    fan(0, 1)
    assert.deepEqual(kinds(fast.sent), [2])
    assert.deepEqual(kinds(slow.sent), [2])
    slow.state.buffered = 2 * 1024 * 1024
    fan(1, 2)
    fan(1, 3)
    fan(0, 4)
    assert.deepEqual(kinds(fast.sent), [2, 1, 1, 0])
    assert.deepEqual(kinds(slow.sent), [2])
    slow.pending.forEach(p => p.resolve())
    return Promise.resolve().then(() => {
      slow.state.buffered = 0
      fan(1, 5)
      assert.deepEqual(kinds(slow.sent), [2])
      fan(0, 6)
      assert.deepEqual(kinds(slow.sent), [2, 2])
      assert.equal(slow.state.keyframes, 1)
      assert.equal(fast.state.keyframes, 1)
    })
  })

  it('drops when more than 3 sends are in flight', () => {
    const f = fakeIo()
    f.state.auto = false
    const v = createH264Viewer(f.io)
    v.frame(0, frame(1))
    v.frame(1, frame(2))
    v.frame(1, frame(3))
    v.frame(1, frame(4))
    v.frame(1, frame(5))
    assert.equal(f.sent.length, 4)
  })

  it('header resets sync', () => {
    const f = fakeIo()
    const v = createH264Viewer(f.io)
    v.frame(0, frame(1))
    v.header('{}')
    v.frame(1, frame(2))
    v.frame(0, frame(3))
    assert.deepEqual(kinds(f.sent), [2, 2])
  })

  it('identical header is resent', () => {
    const f = fakeIo()
    const v = createH264Viewer(f.io)
    v.header('{"a":1}')
    v.header('{"a":1}')
    assert.deepEqual(f.sent, ['h264 {"a":1}', 'h264 {"a":1}'])
  })

  it('reset waits for key without requesting one; send failures are swallowed', async() => {
    const f = fakeIo()
    f.io.send = () => Promise.reject(new Error('boom'))
    const v = createH264Viewer(f.io)
    v.frame(0, frame(1))
    await Promise.resolve()
    v.reset()
    f.io.send = (d: Sent) => {
      f.sent.push(d)
      return Promise.resolve()
    }
    v.frame(1, frame(2))
    v.frame(0, frame(3))
    assert.deepEqual(kinds(f.sent), [2])
    assert.equal(f.state.keyframes, 1)
  })

  describe('keyframe after a backpressure drop', () => {
    // a key goes out, then the link congests and a delta is dropped
    function congestedDrop() {
      const f = fakeIo()
      f.state.auto = false
      const v = createH264Viewer(f.io)
      v.frame(0, frame(1))
      f.state.buffered = 2 * 1024 * 1024
      v.frame(1, frame(2))
      assert.deepEqual(kinds(f.sent), [2])
      assert.equal(f.state.keyframes, 1, 'not requested at drop time')
      return {f, v}
    }

    async function drain(f: ReturnType<typeof fakeIo>) {
      f.state.buffered = 0
      f.pending.splice(0).forEach(p => p.resolve())
      await Promise.resolve()
    }

    it('requests one keyframe 2.5 s later when the screen stays static', async() => {
      const {f} = congestedDrop()
      await drain(f)
      await clock.tickAsync(2499)
      assert.equal(f.state.keyframes, 1)
      await clock.tickAsync(1)
      assert.equal(f.state.keyframes, 2)
      await clock.tickAsync(60000)
      assert.equal(f.state.keyframes, 2)
    })

    it('does not request when a key gets through first', async() => {
      const {f, v} = congestedDrop()
      await drain(f)
      v.frame(0, frame(3))
      assert.deepEqual(kinds(f.sent), [2, 2])
      await clock.tickAsync(60000)
      assert.equal(f.state.keyframes, 1)
    })

    it('a key dropped while still congested keeps the check', async() => {
      const {f, v} = congestedDrop()
      v.frame(0, frame(3))
      assert.deepEqual(kinds(f.sent), [2])
      await drain(f)
      await clock.tickAsync(2500)
      assert.equal(f.state.keyframes, 2)
    })

    it('waits while still congested and requests once the link drains', async() => {
      const {f} = congestedDrop()
      await clock.tickAsync(2500)
      assert.equal(f.state.keyframes, 1)
      await drain(f)
      await clock.tickAsync(2499)
      assert.equal(f.state.keyframes, 1)
      await clock.tickAsync(1)
      assert.equal(f.state.keyframes, 2)
      await clock.tickAsync(60000)
      assert.equal(f.state.keyframes, 2)
    })

    it('does not request after reset or dispose', async() => {
      for (const end of ['reset', 'dispose'] as const) {
        const {f, v} = congestedDrop()
        await drain(f)
        v[end]()
        await clock.tickAsync(60000)
        assert.equal(f.state.keyframes, 1, end)
      }
    })
  })
})
