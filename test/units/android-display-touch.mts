import assert from 'node:assert/strict'
import {nativeTouchPoint} from '../../lib/units/device/plugins/touch/display-geometry.js'
import {AndroidDisplayTouch} from '../../lib/units/device/plugins/touch/display-input.js'
import type {AndroidDisplayTarget} from '../../lib/types/android-display.js'

const reservationId = 'owner'
const primary: AndroidDisplayTarget = {
  id: 0, revision: 'open-geometry', width: 100, height: 200, rotation: 0
}
const folded = {...primary, revision: 'folded-geometry', width: 50}

type SendInput = (args: string[], signal: AbortSignal) => Promise<string>

const completed: SendInput = async() => ''

function fixture(initial: AndroidDisplayTarget, run = completed, foldable = true) {
  const primaryEvents: string[] = []
  const calls: string[][] = []
  const errors: Error[] = []
  let now = 10
  let target = initial
  let seq = 0
  let identity = {gestureId: '', reservationId}
  let order = 0
  const touch = new AndroidDisplayTouch({
    touchDown: () => primaryEvents.push('down')
    , touchMove: () => primaryEvents.push('move')
    , touchUp: () => primaryEvents.push('up')
    , touchCommit: () => primaryEvents.push('commit')
    , touchReset: () => primaryEvents.push('reset')
    , touchFinish: held => primaryEvents.push('finish ' + [...held].join(','))
  }, foldable ? primary : null, () => target, async(args, signal) => {
    calls.push(args)
    return run(args, signal)
  }, error => errors.push(error), () => now)

  touch.setOwner(reservationId)
  primaryEvents.length = 0
  const message = () => ({seq: seq++, ...identity})
  return {
    touch, primaryEvents, calls, errors
    , switchTo(next: AndroidDisplayTarget) {
      target = next
      touch.displayChanged()
    }
    , startSized(displayWidth: number, displayHeight: number) {
      seq = 0
      identity = {gestureId: `146e0ddb-f602-4dd6-8e88-a2b34f4ccf3c:${++order}:${Date.now()}`
        , reservationId}
      touch.start({...message(), displayWidth, displayHeight})
    }
    , start(displayRevision?: string | null, owner = reservationId) {
      seq = 0
      identity = {gestureId: `146e0ddb-f602-4dd6-8e88-a2b34f4ccf3c:${++order}:${Date.now()}`
        , reservationId: owner}
      touch.start(displayRevision ? {...message(), displayRevision} : message())
    }
    , down(x = 0.2, y = 0.3, contact = 0) {
      touch.down({...message(), contact, x, y})
      touch.commit(message())
    }
    , move(x: number, y: number, contact = 0) {
      touch.move({...message(), contact, x, y})
      touch.commit(message())
    }
    , stop() {
      touch.stop(message())
    }
    , up(contact = 0) {
      touch.up({...message(), contact})
      touch.commit(message())
    }
    , cancel(cancelThrough = false) {
      touch.reset({...message(), cancelThrough})
    }
    , advance(milliseconds: number) {
      now += milliseconds
    }
  }
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve))

describe('Android primary display input', function() {
  it('passes the idle timeout of a gesture on', async function() {
    const f = fixture(primary)
    f.touch.start({seq: 0, reservationId, idleTimeoutMs: 20
      , gestureId: `146e0ddb-f602-4dd6-8e88-a2b34f4ccf3c:1:${Date.now()}`})
    await new Promise(resolve => setTimeout(resolve, 60))
    assert.deepEqual(f.primaryEvents, ['reset'])
  })

  it('keeps unversioned primary gestures on native touch', function() {
    const f = fixture(primary)
    f.start()
    f.down()
    f.move(0.4, 0.4)
    f.up()
    f.stop()
    assert.deepEqual(f.primaryEvents,
      ['down', 'commit', 'move', 'commit', 'up', 'commit', 'finish '])
    assert.deepEqual(f.calls, [])
  })

  const tap = async(f: ReturnType<typeof fixture>, width: number, height: number) => {
    f.startSized(width, height)
    f.down()
    f.up()
    f.stop()
    await settle()
  }

  it('takes a gesture made for the current size', async function() {
    const f = fixture(primary)
    await tap(f, 100, 200)
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.primaryEvents, ['down', 'commit', 'up', 'commit', 'finish '])

    f.primaryEvents.length = 0
    f.switchTo({...folded, rotation: 90})
    await tap(f, 50, 200)
    assert.deepEqual(f.calls, [['tap', '60', '40']])
    assert.deepEqual(f.primaryEvents, [])
  })

  it('ignores a gesture made for another size', async function() {
    const f = fixture(folded)
    await tap(f, 100, 200)
    f.switchTo(primary)
    await tap(f, 50, 200)
    assert.deepEqual([f.calls, f.primaryEvents], [[], []])
  })

  it('uses the rotated fold geometry for a completed primary tap', async function() {
    const f = fixture({...folded, rotation: 90})
    f.start(folded.revision)
    f.down()
    f.up()
    assert.deepEqual(f.calls, [], 'must wait for ordered Stop')
    f.stop()
    await settle()
    assert.deepEqual(f.calls, [['tap', '60', '40']])
    assert.deepEqual(f.primaryEvents, [])
  })

  it('bounds swipe duration and pixel endpoints on a rotated display', async function() {
    const f = fixture({...folded, rotation: 270})
    f.start(folded.revision)
    f.down(0, 0)
    f.advance(2000)
    f.move(1, 1)
    f.up()
    f.stop()
    await settle()
    assert.deepEqual(f.calls, [['swipe', '199', '0', '0', '49', '1000']])
  })

  it('runs completed shell gestures in order after each ADB command settles', async function() {
    const finish: Array<(output: string) => void> = []
    const f = fixture(folded, () => new Promise(resolve => finish.push(resolve)))
    for (const x of [0.2, 0.4, 0.6]) {
      f.start(folded.revision)
      f.down(x)
      f.up()
      f.stop()
    }

    assert.deepEqual(f.calls, [['tap', '10', '60']])
    finish[0]!('input rejected')
    await settle()
    assert.deepEqual(f.calls, [['tap', '10', '60'], ['tap', '20', '60']])
    finish[1]!('')
    await settle()
    assert.deepEqual(f.calls, [['tap', '10', '60'], ['tap', '20', '60'], ['tap', '30', '60']])
    finish[2]!('')
    await settle()
    assert.deepEqual(f.errors.map(error => error.message),
      ['Foldable input failed: input rejected'])
  })

  it('keeps the ADB command queue bounded when input arrives faster than commands finish',
    async function() {
      let finishFirst!: (output: string) => void
      const first = new Promise<string>(resolve => {
        finishFirst = resolve
      })
      let running = 0
      const f = fixture(folded, async() => ++running === 1 ? first : '')
      for (let index = 0; index < 10; index++) {
        f.start(folded.revision)
        f.down(index / 10)
        f.up()
        f.stop()
      }

      assert.deepEqual(f.calls, [['tap', '0', '60']])
      assert.deepEqual(f.errors.map(error => error.message),
        ['Foldable input buffer is full; retry the gesture'])
      finishFirst('')
      await settle()
      assert.deepEqual(f.calls.map(args => args[1]),
        ['0', '5', '10', '15', '20', '25', '30', '35', '40'])
    })

  it('drops only the matching queued shell gesture on precise cancellation', async function() {
    let finishFirst!: (output: string) => void
    const first = new Promise<string>(resolve => {
      finishFirst = resolve
    })
    let running = 0
    const f = fixture(folded, async() => ++running === 1 ? first : '')
    for (const x of [0.2, 0.4, 0.6]) {
      f.start(folded.revision)
      f.down(x)
      f.up()
      f.stop()
      if (x === 0.4) {
        f.cancel()
      }
    }
    assert.deepEqual(f.calls, [['tap', '10', '60']])
    finishFirst('')
    await settle()
    assert.deepEqual(f.calls, [['tap', '10', '60'], ['tap', '30', '60']])
  })

  it('rejects invalid display revisions and the wrong reservation', async function() {
    const f = fixture(folded)
    for (const revision of [null, primary.revision]) {
      f.start(revision)
      f.down()
      f.up()
      f.stop()
    }
    f.start(folded.revision, 'previous-owner')
    f.down()
    f.up()
    f.stop()
    await settle()
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.primaryEvents, [])
  })

  it('cancels pressed primary input on a geometry change and never retargets its tail', function() {
    const f = fixture(primary)
    f.start(primary.revision)
    f.down()
    f.switchTo({...primary, revision: 'new-geometry', width: 200})
    f.move(0.3, 0.3)
    f.up()
    f.stop()
    assert.deepEqual(f.primaryEvents, ['down', 'commit', 'reset'])
    assert.deepEqual(f.calls, [])
  })

  it('uses current primary dimensions after folding and restores native touch when unfolded',
    async function() {
      const f = fixture(primary)
      f.switchTo(folded)
      f.start()
      f.down()
      f.up()
      f.stop()
      assert.deepEqual(f.calls, [], 'legacy clients did not confirm the new geometry')
      f.start(folded.revision)
      f.down()
      f.up()
      f.stop()
      await settle()
      assert.deepEqual(f.calls, [['tap', '10', '60']])
      assert.deepEqual(f.primaryEvents, [])

      const unfolded = {...primary, revision: 'unfolded', rotation: 90}
      f.switchTo(unfolded)
      f.start(unfolded.revision)
      f.down()
      f.up()
      f.stop()
      assert.deepEqual(f.calls, [['tap', '10', '60']])
      assert.deepEqual(f.primaryEvents, ['down', 'commit', 'up', 'commit', 'finish '])
    })

  it('drops malformed, multi-touch, cancelled and incomplete shell gestures', async function() {
    const f = fixture(folded)
    f.start(folded.revision)
    f.down()
    f.down(0.6, 0.7, 1)
    f.up()
    f.up(1)
    f.stop()
    f.start(folded.revision)
    f.down(Infinity, 0)
    f.up()
    f.stop()
    f.start(folded.revision)
    f.down()
    f.up()
    f.cancel()
    f.stop()
    f.start(folded.revision)
    f.down()
    f.stop()
    await settle()
    assert.deepEqual(f.calls, [])
    assert.deepEqual(f.primaryEvents, [])
  })

  it('requires a matching disconnect fence to cancel a Fold4 shell command', async function() {
    const sent: AbortSignal[] = []
    const f = fixture(folded, async(_args, signal) => {
      sent.push(signal)
      return new Promise<string>(resolve => signal.addEventListener('abort', () => resolve('')))
    })
    f.start(folded.revision)
    f.stop()
    f.start(folded.revision)
    f.down()
    f.up()
    f.stop()
    const cancelled = {seq: 0, cancelThrough: true, reservationId}
    const source = '146e0ddb-f602-4dd6-8e88-a2b34f4ccf3c'
    const time = Date.now()
    f.touch.reset({...cancelled, gestureId: `${source}:1:${time}`})
    f.touch.reset({...cancelled, gestureId: `267defcc-5155-4e4d-b099-5e51d507a49c:2:${time}`})
    f.touch.reset({...cancelled, gestureId: `${source}:2:${time}`, reservationId: 'old-owner'})
    assert.equal(sent[0]?.aborted, false)

    f.start(folded.revision)
    f.down(0.4)
    f.up()
    f.stop()
    f.cancel(true)
    assert.equal(sent[0]?.aborted, true)
    await settle()
    assert.deepEqual(f.calls, [['tap', '10', '60']])
    assert.deepEqual(f.errors, [])
  })

  it('does not bind a later same-source Start before the current gesture finishes', function() {
    const f = fixture(primary)
    const source = '146e0ddb-f602-4dd6-8e88-a2b34f4ccf3c'
    const time = Date.now()
    const first = {gestureId: `${source}:1:${time}`, reservationId}
    const second = {gestureId: `${source}:2:${time}`, reservationId}
    f.touch.start({seq: 0, ...first, displayRevision: primary.revision})
    f.touch.down({seq: 1, ...first, contact: 0, x: 0.5, y: 0.5})
    f.touch.commit({seq: 2, ...first})

    f.touch.start({seq: 3, ...second, displayRevision: 'stale'})
    f.touch.down({seq: 4, ...second, contact: 0, x: 0.1, y: 0.9})
    f.touch.up({seq: 3, ...first, contact: 0})
    f.touch.commit({seq: 4, ...first})
    f.touch.stop({seq: 5, ...first})
    f.touch.stop({seq: 5, ...second})
    assert.deepEqual(f.primaryEvents, ['down', 'commit', 'up', 'commit', 'finish '])
    assert.deepEqual(f.calls, [])
  })

  for (const change of ['geometry', 'owner']) {
    it(`clears active and queued Fold4 ADB commands after changing ${change}`, async function() {
      const sent: AbortSignal[] = []
      const f = fixture(folded, async(_args, signal) => {
        sent.push(signal)
        return sent.length === 1 ?
          new Promise<string>(resolve => signal.addEventListener('abort', () => resolve(''))) : ''
      })
      for (const x of [0.2, 0.4]) {
        f.start(folded.revision)
        f.down(x)
        f.up()
        f.stop()
      }
      await settle()
      assert.deepEqual(f.calls, [['tap', '10', '60']])
      const revision = change === 'geometry' ? 'new-geometry' : folded.revision
      const owner = change === 'owner' ? 'new-owner' : reservationId
      if (change === 'geometry') {
        f.switchTo({...folded, revision})
      }
      else {
        f.touch.setOwner(owner)
      }
      f.start(revision, owner)
      f.down(0.6)
      f.up()
      f.stop()
      await settle()
      assert.equal(sent[0]?.aborted, true)
      assert.deepEqual(f.calls, [['tap', '10', '60'], ['tap', '30', '60']])
      assert.deepEqual(f.errors, [])
    })
  }
})

describe('Touch after "wm size"', function() {
  it('stays with the native backend on a device that does not fold', function() {
    const f = fixture(primary, completed, false)
    f.switchTo(folded)
    f.primaryEvents.length = 0
    f.start()
    f.down()
    f.up()
    f.stop()
    assert.deepEqual(f.primaryEvents.slice(0, 4), ['down', 'commit', 'up', 'commit'])
    assert.deepEqual([f.calls, f.errors], [[], []])
  })

  const range = {width: 1080, height: 2340}
  const wide = {width: 972, height: 1404}

  it('changes nothing while the size is the one from the start', function() {
    const point = {x: 0.123, y: 0.987}
    assert.equal(nativeTouchPoint(point, {...range, rotation: 90}, range, 'agent'), point)
  })

  // MinitouchAgent.calculateCoordsForScreen, with the size STFService started with
  const turn = (x: number, y: number, rotation: number) => ({
    '0': [x, y], '90': [y, range.width - x], '180': [range.width - x, range.height - y]
  , '270': [range.height - y, x]
  })[rotation]!

  for (const [rotation, expected] of [
    [0, [0.2 * 972, 0.8 * 1404]]
  , [90, [0.8 * 1404, 0.8 * 972]]
  , [180, [0.8 * 972, 0.2 * 1404]]
  , [270, [0.2 * 1404, 0.2 * 972]]
  ] as const) {
    it(`lands where STFService turns it to at ${rotation} degrees`, function() {
      const {x, y} = nativeTouchPoint({x: 0.2, y: 0.8}, {...wide, rotation}, range, 'agent')
      const landed = turn(x * range.width, y * range.height, rotation)
      expected.forEach((value, axis) => assert.ok(Math.abs(landed[axis]! - value) < 0.001))
    })
  }

  it('leaves out the bars around the screen on a touch panel', function() {
    // 1080x1560 of the panel are used, with 390 above and below
    const top = nativeTouchPoint({x: 0, y: 0}, {...wide, rotation: 0}, range, 'panel')
    assert.ok(Math.abs(top.x) < 1e-9 && Math.abs(top.y * range.height - 390) < 0.001)
    const same = nativeTouchPoint({x: 0.2, y: 0.8}, {width: 720, height: 1560, rotation: 0}
      , range, 'panel')
    assert.ok(Math.abs(same.x - 0.2) < 1e-9 && Math.abs(same.y - 0.8) < 1e-9)
  })
})
