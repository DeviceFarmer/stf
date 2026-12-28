import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'

import sinon from 'sinon'

import displayChangesPlugin from '../../lib/units/device/plugins/display-changes.js'
import {AndroidDisplayRegistry} from '../../lib/units/device/plugins/util/display.js'
import BroadcastSet from '../../lib/units/device/plugins/screen/util/broadcastset.js'
import lifecycle from '../../lib/util/lifecycle.js'

const open = {id: 0, width: 2208, height: 1840, xdpi: 420, ydpi: 420, fps: 60, density: 2.625
  , rotation: 0, secure: true, size: 6.8}
const folded = {...open, width: 1080, height: 2092, size: 5.6}
type Reading = Omit<typeof open, 'size'> & {size?: number}

describe('Device display changes', function() {
  let clock: sinon.SinonFakeTimers
  beforeEach(function() {
    clock = sinon.useFakeTimers()
    sinon.stub(lifecycle, 'observe')
  })
  afterEach(function() {
    sinon.restore()
  })

  async function connect(foldable = true, real: Reading = open) {
    const state = {real, readings: [] as Reading[], reads: 0, refreshes: 0, fails: false
      , wait: null as Promise<void> | null, onRefresh: null as (() => void) | null}
    const display = new AndroidDisplayRegistry({...open, url: 'ws://phone'}, async() => {
      state.refreshes++
      state.onRefresh?.()
      const {id, width, height, rotation} = state.real
      return {id, width, height, rotation}
    })
    let beforeJoin: () => PromiseLike<void>
    const group = Object.assign(new EventEmitter(), {
      beforeJoin: (handler: typeof beforeJoin) => {
        beforeJoin = handler
      }
    })
    const published: Reading[] = []
    const viewers = new BroadcastSet<object>()
    const posture = Object.assign(new EventEmitter(), {supported: foldable})
    await displayChangesPlugin.invoke({serial: 'phone'}, display, posture, group, {
      getDisplay: async() => {
        state.reads++
        if (state.fails) {
          throw new Error('No service')
        }
        const reading = {...(state.readings.shift() ?? state.real)}
        await state.wait
        return reading
      }
    }, {publishIdentity: () => published.push({...display.properties})}
    , {broadcastSet: viewers, h264: {set: new BroadcastSet()}})
    return {state, display, published, group, viewers, posture
    , async join() {
        const ready = beforeJoin()
        await clock.tickAsync(2000)
        await ready
        group.emit('join', {})
      }
    }
  }

  it('publishes the size when the posture is put back without a session', async function() {
    const f = await connect(true, folded)
    await clock.tickAsync(2000)
    assert.equal(f.published.at(-1)!.width, 1080)
    f.state.real = open
    f.posture.emit('change', 'sensor')
    await clock.tickAsync(2000)
    assert.equal(f.published.at(-1)!.width, 2208)
  })

  it('publishes another size once', async function() {
    const f = await connect()
    await f.join()
    await clock.tickAsync(10_000)
    assert.deepEqual(f.published, [])
    f.state.real = {...folded, density: 2}
    await clock.tickAsync(10_000)
    assert.deepEqual(f.published, [{...folded, density: 2, url: 'ws://phone'}])
    assert.deepEqual([f.display.target.width, f.state.refreshes], [1080, 1])
    f.state.real = open
    await clock.tickAsync(10_000)
    assert.equal(f.published.length, 2)
  })

  describe('of a device that does not fold', function() {
    it('are only looked for around a session if nobody watches', async function() {
      const f = await connect(false)
      f.state.real = folded
      await f.join()
      assert.deepEqual([f.published.length, f.display.target.width], [1, 1080])
      const {reads} = f.state
      f.state.real = open
      await clock.tickAsync(20_000)
      assert.equal(f.state.reads, reads)
      f.group.emit('leave', {})
      await clock.tickAsync(3000)
      assert.deepEqual([f.published.length, f.display.target.width], [2, 2208])
    })

    it('are found while somebody watches', async function() {
      const f = await connect(false)
      await f.join()
      f.viewers.insert('viewer', {})
      f.state.real = folded
      await clock.tickAsync(3000)
      assert.deepEqual([f.published.length, f.display.target.width], [1, 1080])
      // It takes the size of the service. The shell command for foldables is not used
      assert.equal(f.state.refreshes, 0)
      f.viewers.remove('viewer')
      const {reads} = f.state
      await clock.tickAsync(20_000)
      assert.equal(f.state.reads, reads)
    })
  })

  it('leaves the rotation and the refresh rate alone', async function() {
    const f = await connect()
    await f.join()
    f.state.real = {...open, rotation: 90, fps: 120}
    await clock.tickAsync(10_000)
    assert.deepEqual(f.published, [])
    assert.equal(f.display.properties.rotation, 0)
  })

  it('ignores a size that was read during a rotation', async function() {
    const f = await connect()
    await f.join()
    f.state.readings = [{...open, width: open.height, height: open.width}]
    await clock.tickAsync(10_000)
    assert.deepEqual([f.published, f.state.refreshes], [[], 0])
  })

  it('only asks at the start and before, during and right after a session', async function() {
    const f = await connect()
    f.state.real = folded
    await clock.tickAsync(10_000)
    assert.equal(f.state.reads, 1)
    await f.join()
    assert.equal(f.published.length, 1)
    f.group.emit('leave', {})
    f.state.real = open
    await clock.tickAsync(3000)
    assert.equal(f.published.length, 2)
    const {reads} = f.state
    await clock.tickAsync(10_000)
    assert.equal(f.state.reads, reads)
  })

  it('publishes a fold that the screen stream noticed', async function() {
    const f = await connect()
    f.state.real = folded
    await f.display.refresh()
    await clock.tickAsync(200)
    assert.equal(f.published.length, 1)
  })

  it('publishes a posture that was put back during the start', async function() {
    const f = await connect(true, folded)
    await clock.tickAsync(200)
    assert.deepEqual(f.published.map(({width}) => width), [1080])
  })

  it('checks again when the screen changes during a check', async function() {
    const f = await connect()
    await clock.tickAsync(200)
    f.group.emit('leave', {})
    let answer!: () => void
    f.state.wait = new Promise(resolve => {
      answer = resolve
    })
    await clock.tickAsync(2000)
    // The check has read the old size already
    f.state.wait = null
    f.state.real = folded
    await f.display.refresh()
    answer()
    await clock.tickAsync(1000)
    assert.deepEqual(f.published.map(({width}) => width), [1080])
  })

  it('does not publish a size that is gone after the refresh', async function() {
    const f = await connect()
    await clock.tickAsync(200)
    f.state.real = folded
    f.state.onRefresh = () => {
      f.state.real = open
    }
    f.group.emit('leave', {})
    await clock.tickAsync(5000)
    assert.deepEqual([f.published, f.display.target.width], [[], 2208])
  })

  it('forgets the physical size if the other screen does not tell it', async function() {
    const f = await connect()
    const {size: _size, ...unknown} = folded
    f.state.real = {...unknown, xdpi: 0, ydpi: 0}
    await f.join()
    assert.deepEqual(f.published.map(({width, size}) => [width, size]), [[1080, undefined]])
  })

  it('does not ask anymore when the worker stops', async function() {
    const f = await connect()
    await clock.tickAsync(200)
    const {reads} = f.state
    sinon.stub(lifecycle, 'ending').value(true)
    f.group.emit('leave', {})
    await clock.tickAsync(5000)
    assert.equal(f.state.reads, reads)
  })

  it('lets a session start when the service does not answer', async function() {
    const f = await connect()
    f.state.wait = new Promise(() => {})
    let joined = false
    f.join().then(() => {
      joined = true
    })
    await clock.tickAsync(1900)
    assert.equal(joined, false)
    await clock.tickAsync(200)
    assert.equal(joined, true)
  })

  it('checks once more after a session when an older check still waits', async function() {
    const f = await connect()
    await f.join()
    let answer!: () => void
    f.state.wait = new Promise(resolve => {
      answer = resolve
    })
    await clock.tickAsync(2000)
    f.group.emit('leave', {})
    f.state.wait = null
    f.state.real = folded
    await clock.tickAsync(3000)
    answer()
    await clock.tickAsync(1000)
    assert.deepEqual(f.published.map(({width}) => width), [1080])
  })

  it('does not publish when the worker stops during a check', async function() {
    const f = await connect()
    await clock.tickAsync(200)
    f.state.real = folded
    f.group.emit('leave', {})
    await clock.tickAsync(2100)
    sinon.stub(lifecycle, 'ending').value(true)
    await clock.tickAsync(1000)
    assert.deepEqual([f.published, f.state.refreshes], [[], 0])
  })

  it('does not keep a session waiting without the service', async function() {
    const f = await connect()
    f.state.fails = true
    await f.join()
    f.state.fails = false
    f.state.real = folded
    await clock.tickAsync(3000)
    assert.equal(f.published.length, 1)
  })
})
