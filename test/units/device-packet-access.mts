import assert from 'node:assert/strict'
import sinon from 'sinon'
import {CLAIMED_FOR_OTHER, UNDER_MAINTENANCE, createDevicePacketGuard}
  from '../../lib/units/websocket/ios-access.js'
import type {AuthorizedInput} from '../../lib/units/websocket/ios-access.js'
import {DevicePacketAccess, isDeviceCommand, requiresOwner}
  from '../../lib/units/websocket/device-access.js'
import {isValidSerial} from '../../lib/units/websocket/access.js'
import type {DeviceAccess} from '../../lib/units/websocket/access.js'

function fixture(platform = 'Android', delay: number | (() => Promise<void>) = 0, options = {}
, lookupChannel?: () => Promise<DeviceAccess | null>) {
  let device: DeviceAccess = {serial: 'PHONE', platform
    , channel: platform === 'iOS' ? 'ios:PHONE' : 'private-channel'
    , present: true, ready: true, group: {id: 'shared'}
    , owner: {email: 'owner@example.test', reservationId: 'first'}, usage: null}
  let lookups = 0; let channelLookups = 0; let resets = 0; let fail = false
  const cancelled: unknown[][] = []
  const load = async() => {
    lookups++
    const snapshot = structuredClone(device)
    if (typeof delay === 'function') {
      await delay()
    }
    else if (delay) {
      await new Promise(resolve => setTimeout(resolve, delay))
    }
    if (fail) {
      throw new Error('database unavailable')
    }
    return snapshot
  }
  const access = new DevicePacketAccess(async channel => {
    channelLookups++
    if (lookupChannel) {
      return lookupChannel()
    }
    return device.channel === channel ? device : null
  }, load)
  const user = {email: 'owner@example.test', groups: {subscribed: ['shared']}}
  const guard = createDevicePacketGuard(user, load, (...args) => cancelled.push(args), {
    matches: isDeviceCommand
    , requiresOwner
    , allows: access.allows.bind(access)
    , source: channel => access.source(channel)
    , snapshot: row => access.snapshot(row)
    , session: channel => access.session(channel)
    , checkpoint: () => access.checkpoint()
    , current: (channel, checkpoint) => access.current(channel, checkpoint)
    , awaitingJoin: (channel, email, groups) => access.awaitingJoin(channel, email, groups)
  }, {...options, resetGesture: () => resets++})
  const channel = device.channel!
  const dispatch = (event: string, response?: string) =>
    new Promise<Error | undefined>(resolve => guard([event, channel, response], resolve))
  return {guard, dispatch, access, user, cancelled, channel, load
    , lookups: () => lookups, channelLookups: () => channelLookups, resets: () => resets
    , device: () => device, update: (change: Partial<DeviceAccess>) => {
      device = {...device, ...change}
    }, fail: (value: boolean) => {
      fail = value
    }}
}

const tick = async(ms: number, operation: Promise<unknown>
  , clock: ReturnType<typeof sinon.useFakeTimers>) => {
  await clock.tickAsync(ms)
  return operation
}

describe('packet cleanup during access checks', function() {
  beforeEach(function() {
    sinon.useFakeTimers()
  })
  afterEach(function() {
    sinon.restore()
  })

  for (const end of ['cleanup', 'timeout']) {
    it(`retries an Android channel lookup after ${end} and ignores late hits`, async function() {
      let release!: (row: DeviceAccess) => void
      const slow = new Promise<DeviceAccess>(resolve => {
        release = resolve
      })
      const row = {serial: 'PHONE', channel: 'private-channel'}
      const results = [slow, row]
      const f = fixture('Android', 0, {lookupTimeoutMs: 20}, async() => results.shift()!)
      const old = f.dispatch('group.invite', 'tx.old')
      await sinon.clock.tickAsync(end === 'cleanup' ? 5 : 20)
      if (end === 'cleanup') {
        f.guard(['tx.cleanup', 'tx.old'], assert.ifError)
      }
      assert.equal((await old)?.message, end === 'cleanup' ?
        'Transaction closed' : 'Device access lookup timed out')
      const fresh = f.dispatch('group.invite', 'tx.fresh')
      await sinon.clock.tickAsync(0)
      assert.equal(f.channelLookups(), 2)
      assert.ifError(await fresh)
      release({...row, serial: 'STALE'})
      await sinon.clock.tickAsync(0)
      assert.equal(f.access.source(f.channel), 'PHONE')
      assert.equal(f.lookups(), 1)
      assert.equal(sinon.clock.countTimers(), 0)
    })
  }

  it('does not cache a late Android miss from a cancelled lookup', async function() {
    let release!: () => void
    const f = fixture('Android', 0, {}, () => new Promise(resolve => {
      release = () => resolve(null)
    }))
    const old = f.dispatch('group.invite', 'tx.old')
    await sinon.clock.tickAsync(0)
    f.guard(['tx.cleanup', 'tx.old'], assert.ifError)
    release()
    await sinon.clock.tickAsync(0)
    assert.equal((await old)?.message, 'Transaction closed')
    const fresh = f.dispatch('group.invite', 'tx.fresh')
    await sinon.clock.tickAsync(0)
    assert.equal(f.channelLookups(), 2)
    release()
    await sinon.clock.tickAsync(0)
    assert.equal((await fresh)?.message, 'Device access denied')
  })

  async function cancelInvite(f: ReturnType<typeof fixture>, channel: string, index: number) {
    const tx = 'tx.' + index
    const command = new Promise<Error | undefined>(resolve =>
      f.guard(['group.invite', channel, tx], resolve))
    await sinon.clock.tickAsync(10)
    f.guard(['tx.cleanup', tx], assert.ifError)
    return (await command)?.message
  }

  it('bounds unfinished reads across channels on one socket after cleanup', async function() {
    const f = fixture('iOS', () => new Promise(() => {}), {maxTotalPendingPackets: 2})
    assert.equal(await cancelInvite(f, 'ios:A', 1), 'Transaction closed')
    assert.equal(await cancelInvite(f, 'ios:B', 2), 'Transaction closed')
    assert.equal(await cancelInvite(f, 'ios:C', 3), 'Device access queue limit exceeded')
    assert.equal(f.lookups(), 2)
  })

  it('bounds stalled Android channel lookups without blocking another device', async function() {
    const f = fixture('iOS', 0, {}, () => new Promise(() => {}))
    assert.equal(await cancelInvite(f, 'slow', 1), 'Transaction closed')
    assert.equal(await cancelInvite(f, 'slow', 2), 'Transaction closed')
    assert.equal(await cancelInvite(f, 'slow', 3), 'Device access queue limit exceeded')
    assert.equal(f.channelLookups(), 2)
    assert.ifError(await f.dispatch('group.invite', 'tx.other'))
    assert.equal(f.lookups(), 1)
  })

  for (const platform of ['Android', 'iOS']) {
    it(`bounds cancelled ${platform} reads until the database settles`, async function() {
      const reads: Array<{resolve: () => void, reject: (error: Error) => void}> = []
      const f = fixture(platform, () => new Promise((resolve, reject) => {
        reads.push({resolve, reject})
      }), {maxPendingPackets: 2})
      for (let i = 0; i < 5; i++) {
        assert.equal(await cancelInvite(f, f.channel, i), i < 2 ?
          'Transaction closed' : 'Device access queue limit exceeded')
      }
      assert.equal(reads.length, 2)
      reads[0]!.reject(new Error('late failure'))
      await sinon.clock.tickAsync(0)
      const next = f.dispatch('group.invite', 'tx.next')
      await sinon.clock.tickAsync(0)
      assert.equal(reads.length, 3)
      reads[2]!.resolve()
      reads[1]!.resolve()
      await sinon.clock.tickAsync(0)
      assert.ifError(await next)
      assert.equal(sinon.clock.countTimers(), 0)
    })
  }
})

describe('manual device packet authorization', function() {
  for (const platform of ['Android', 'iOS']) {
    it(`removes only the closed ${platform} transaction from a busy queue`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 20, {maxPendingPackets: 2})
        const first = f.dispatch('device.identify', 'tx.first')
        const expired = f.dispatch('group.kick', 'tx.expired')
        await clock.tickAsync(10)
        f.guard(['tx.cleanup', 'tx.expired'], assert.ifError)
        const last = f.dispatch('group.invite', 'tx.last')
        await clock.tickAsync(60)
        assert.ifError(await first)
        assert.equal((await expired)?.message, 'Transaction closed')
        assert.ifError(await last)
        assert.equal(f.lookups(), 2)
        assert.equal(f.resets(), 0)
        assert.deepEqual(f.cancelled, [])
      }
      finally {
        clock.restore()
      }
    })

    it(`starts a new ${platform} invite as soon as a stuck lookup is cancelled`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        let reads = 0
        const f = fixture(platform, () => new Promise(resolve => {
          if (++reads > 1) {
            setTimeout(resolve, 50)
          }
        }))
        const first = f.dispatch('group.invite', 'tx.closed')
        await clock.tickAsync(10)
        f.guard(['tx.cleanup', 'tx.closed'], assert.ifError)
        const next = f.dispatch('group.invite', 'tx.next')
        await clock.tickAsync(50)
        assert.equal((await first)?.message, 'Transaction closed')
        assert.equal(f.lookups(), 2)
        assert.equal(clock.countTimers(), 0)
        assert.ifError(await next)
        assert.deepEqual(f.cancelled, [])
      }
      finally {
        clock.restore()
      }
    })

    for (const event of ['group.kick', 'input.type']) {
      it(`keeps the new ${platform} reservation on ${event} after tx.cleanup`, async function() {
        const clock = sinon.useFakeTimers()
        try {
          const reads: Array<() => void> = []
          const inputs: AuthorizedInput[] = []
          const f = fixture(platform, () => new Promise(resolve => reads.push(resolve)), {
            onAuthorizedInput: (_packet: unknown, scope: AuthorizedInput) => inputs.push(scope)
          })
          f.update({owner: null})
          const first = f.dispatch('group.invite', 'tx.closed')
          await clock.tickAsync(1000)
          f.guard(['tx.cleanup', 'tx.closed'], assert.ifError)
          assert.equal((await first)?.message, 'Transaction closed')

          f.update({owner: {email: f.user.email, reservationId: 'second'}})
          f.access.joined('PHONE', null, f.device().owner)
          const current = event === 'input.type' ? f.dispatch(event) :
            new Promise<Error | undefined>(resolve =>
              f.guard([event, f.channel, 'tx.second', {reservationId: 'second'}], resolve))
          await clock.tickAsync(0)
          assert.equal(reads.length, 2)
          reads[1]!() // The join has persisted, invalidating the snapshot.
          await clock.tickAsync(0)
          reads[2]!()
          reads[0]!() // The closed lookup returns a stale, unowned row.
          assert.ifError(await current)
          assert.deepEqual(inputs.map(scope => scope.reservationId),
            event === 'input.type' ? ['second'] : [])
          assert.deepEqual(f.cancelled, [])
        }
        finally {
          clock.restore()
        }
      })
    }

    it(`keeps the original ${platform} queue deadline after tx.cleanup`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 30, {lookupTimeoutMs: 20})
        const first = f.dispatch('group.invite', 'tx.closed')
        await clock.tickAsync(5)
        const next = f.dispatch('group.kick', 'tx.next')
        await clock.tickAsync(5)
        f.guard(['tx.cleanup', 'tx.closed'], assert.ifError)
        assert.equal((await first)?.message, 'Transaction closed')
        await clock.tickAsync(14)
        assert.deepEqual(f.cancelled, [])
        await clock.tickAsync(1)
        assert.equal((await next)?.message, 'Device access lookup timed out')
      }
      finally {
        clock.restore()
      }
    })

    it(`checks the original ${platform} reservation on group.kick`, async function() {
      const f = fixture(platform)
      const release = (data: object) => new Promise<Error | undefined>(resolve =>
        f.guard(['group.kick', f.channel, 'tx.release', data], resolve))
      assert.ifError(await release({reservationId: 'first'}))
      f.update({owner: {...f.device().owner!, reservationId: 'second'}})
      for (const reservationId of ['first', '', null, 1, {}]) {
        assert.equal((await release({reservationId}))?.message, 'Device access denied')
        assert.equal(f.cancelled.at(-1)?.[0], 'tx.release')
      }
      const stale = release({reservationId: 'first'})
      const current = release({reservationId: 'second'})
      assert.equal((await stale)?.message, 'Device access denied')
      assert.ifError(await current)
      assert.equal(f.resets(), 0)
      assert.ifError(await release({})) // Older clients omit the ID.
    })

    it(`blocks ${platform} automation input including administrator requests`, async function() {
      const f = fixture(platform)
      Object.assign(f.user, {privilege: 'admin'})
      f.update({usage: 'automation'})
      for (const event of ['input.keyPress', 'device.lock', 'group.invite', 'group.kick']) {
        const error = await f.dispatch(event, 'tx.denied')
        assert.equal(error?.message, 'Device access denied')
      }
      assert.equal(f.cancelled.length, 4)
      assert.deepEqual(f.cancelled[0], ['tx.denied', {
        source: 'PHONE', seq: 0, success: false, data: 'Device access denied'
      }])
    })

    it(`blocks ${platform} commands when a coordinator lease is present before usage updates`,
      async function() {
        const f = fixture(platform)
        Object.assign(f.user, {privilege: 'admin'})
        f.update({automationLeaseId: 'leased-device'})
        for (const event of ['input.keyPress', 'device.lock', 'group.kick']) {
          assert.equal((await f.dispatch(event, 'tx.fenced'))?.message, 'Device access denied')
        }
        f.update({automationLeaseId: null})
        f.access.released(f.device().serial)
        f.update({owner: null})
        assert.equal(await f.dispatch('group.invite'), undefined)
      })

    it(`bounds ${platform} input caching and reauthorizes other commands`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform)
        for (let index = 0; index < 60; index++) {
          assert.equal(await tick(0, f.dispatch('input.keyPress'), clock), undefined)
        }
        assert.equal(f.lookups(), 1)
        assert.equal(await tick(0, f.dispatch('device.lock'), clock), undefined)
        assert.equal(f.lookups(), 2, 'A cached input allow cannot authorize a command')
        await clock.tickAsync(101)
        f.update({group: {id: 'other'}})
        const denied = await tick(0, f.dispatch('input.keyPress'), clock) as Error
        assert.equal(denied.message, 'Device access denied')
        assert.equal(f.lookups(), 3)
      }
      finally {
        clock.restore()
      }
    })

    for (const delay of [0, 20, 100]) {
      it(`preserves a 60 Hz ${platform} gesture with ${delay} ms lookups`, async function() {
        const clock = sinon.useFakeTimers()
        try {
          const f = fixture(platform, delay)
          const sent: string[] = []; const delivered: string[] = []
          const send = (event: string) => {
            const id = `${sent.length}:${event}`
            sent.push(id)
            f.guard([event, f.channel], error => {
              assert.ifError(error)
              delivered.push(id)
            })
          }
          send('input.gestureStart')
          send('input.touchDown')
          send('input.touchCommit')
          for (let frame = 0; frame < 60; frame++) {
            setTimeout(() => {
              send('input.touchMove')
              send('input.touchCommit')
            }, frame * 1000 / 60)
          }
          setTimeout(() => {
            send('input.touchUp')
            send('input.touchCommit')
            send('input.gestureStop')
          }, 1000)
          await clock.tickAsync(1000 + 2 * delay)
          assert.deepEqual(delivered, sent)
          assert.equal(sent.length, 126)
          assert.ok(f.lookups() <= 11, `Observed ${f.lookups()} database reads`)
        }
        finally {
          clock.restore()
        }
      })
    }

    it(`reauthorizes the ${platform} tail after benign invalidation`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 20)
        const delivered: string[] = []
        const packets = ['input.gestureStart', 'input.touchDown', 'input.touchUp']
        for (const event of packets) {
          f.guard([event, f.channel], error => {
            assert.ifError(error)
            delivered.push(event)
            if (event === 'input.touchDown') {
              f.access.invalidate('PHONE')
            }
          })
        }
        await clock.tickAsync(40)
        assert.deepEqual(delivered, packets)
        assert.equal(f.lookups(), 2)
        assert.equal(f.resets(), 0)
      }
      finally {
        clock.restore()
      }
    })

    it(`fences old ${platform} tails from the same user in a new reservation`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 20)
        const results: Array<Error | undefined> = []
        for (const event of ['input.gestureStart', 'input.touchDown', 'input.touchUp']) {
          f.guard([event, f.channel], error => {
            results.push(error)
            if (event === 'input.touchDown') {
              f.update({owner: {email: 'owner@example.test', reservationId: 'second'}})
              f.access.released('PHONE')
              f.access.joined('PHONE', null, f.device().owner)
            }
          })
        }
        await clock.tickAsync(80)
        assert.equal(results.length, 3)
        assert.equal(results[0], undefined)
        assert.equal(results[1], undefined)
        assert.equal(results[2]?.message, 'Device access denied')
        assert.equal(f.resets(), 1)
        assert.equal(await tick(20, f.dispatch('input.gestureStart'), clock), undefined)
        assert.equal(await tick(0, f.dispatch('input.touchDown'), clock), undefined)
      }
      finally {
        clock.restore()
      }
    })

    it(`waits for ${platform} ownership persistence`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 20)
        const pending = f.dispatch('input.keyPress')
        await clock.tickAsync(10)
        f.access.joined('PHONE', 'automation', {email: 'runner@example.test'
          , reservationId: 'runner'})
        await clock.tickAsync(40)
        assert.equal((await pending)?.message, 'Device access denied')
        f.update({owner: {email: 'runner@example.test', reservationId: 'runner'}
          , usage: 'automation'})
        assert.equal((await tick(40, f.dispatch('input.keyPress'), clock) as Error).message,
          'Device access denied')
        f.access.released('PHONE')
        assert.equal((await tick(20, f.dispatch('input.keyPress'), clock) as Error).message,
          'Device access denied', 'A release notification cannot override a stale automated row')
        f.update({owner: null, usage: null})
        assert.equal(await tick(40, f.dispatch('group.invite'), clock), undefined)
      }
      finally {
        clock.restore()
      }
    })

    it(`retains the ${platform} reservation after its database snapshot catches up`, async() => {
      const f = fixture(platform)
      const previous = f.device().owner
      f.access.joined('PHONE', null, previous)
      const replacement = {email: 'runner@example.test', reservationId: 'new-reservation'}
      f.update({owner: replacement, usage: 'automation', automationLeaseId: 'new-lease'})
      f.access.joined('PHONE', 'automation', replacement, 'new-lease')
      assert.equal(f.access.snapshot(f.device()).ready, true)
      const session = f.access.session(f.channel)
      const checkpoint = f.access.checkpoint()

      assert.equal(f.access.released('PHONE', previous), false)
      assert.equal(f.access.session(f.channel), session)
      assert.equal(f.access.checkpoint(), checkpoint)
      assert.equal((await f.dispatch('group.kick'))?.message, 'Device access denied')
      assert.equal(f.access.snapshot(f.device()).automationLeaseId, 'new-lease')

      assert.equal(f.access.released('PHONE', replacement), true)
      f.update({owner: null, usage: null, automationLeaseId: null})
      assert.equal(await f.dispatch('group.invite'), undefined)
    })

    it(`rejects ${platform} revoked groups before persistence`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform)
        assert.equal(await tick(0, f.dispatch('input.keyPress'), clock), undefined)
        f.access.update('PHONE', {group: {id: 'foreign'}})
        assert.equal((await tick(0, f.dispatch('input.keyPress'), clock) as Error).message,
          'Device access denied')
        f.update({group: {id: 'foreign'}})
        f.user.groups.subscribed = ['foreign']
        f.access.invalidate()
        assert.equal(await tick(0, f.dispatch('input.keyPress'), clock), undefined)
        f.user.groups.subscribed = []
        f.access.invalidate()
        assert.equal((await tick(0, f.dispatch('input.keyPress'), clock) as Error).message,
          'Device access denied')
      }
      finally {
        clock.restore()
      }
    })
  }

  for (const platform of ['Android', 'iOS']) {
    for (const transition of ['channel', 'absence', 'readiness']) {
      it(`denies queued ${platform} input after ${transition} changes`, async function() {
        const clock = sinon.useFakeTimers()
        try {
          const f = fixture(platform, 20)
          const pending = f.dispatch('input.keyPress', 'tx.changed')
          await clock.tickAsync(10)
          const changes: Record<string, Partial<DeviceAccess>> = {
            channel: {channel: 'replacement'}, absence: {present: false}, readiness: {ready: false}
          }
          const change = changes[transition]!
          f.update(change)
          f.access.update('PHONE', change)
          await clock.tickAsync(50)
          assert.equal((await pending)?.message, 'Device access denied')
          assert.equal(f.cancelled.length, 1)
        }
        finally {
          clock.restore()
        }
      })
    }

    it(`preserves ${platform} input when another device changes owner`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 20)
        const pending = f.dispatch('input.keyPress')
        await clock.tickAsync(10)
        f.access.joined('OTHER', 'automation')
        await clock.tickAsync(10)
        assert.equal(await pending, undefined)
      }
      finally {
        clock.restore()
      }
    })

    it(`cancels all ${platform} transactions in an unavailable batch`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 20)
        f.fail(true)
        const pending = ['tx.first', 'tx.second'].map(response =>
          f.dispatch('device.lock', response))
        await clock.tickAsync(20)
        assert.ok((await Promise.all(pending)).every(error =>
          error?.message === 'Device access unavailable'))
        assert.equal(f.cancelled.length, 2)
        assert.equal(f.lookups(), 1)
        f.fail(false)
        assert.equal(await tick(20, f.dispatch('device.lock'), clock), undefined)
      }
      finally {
        clock.restore()
      }
    })
  }

  it('bounds unresolved channel lookups and rejects malformed targets', async function() {
    const clock = sinon.useFakeTimers()
    try {
      const access = new DevicePacketAccess(async() => new Promise(() => {}), async() => null)
      const cancelled: unknown[][] = []
      const guard = createDevicePacketGuard({email: 'owner@example.test'
        , groups: {subscribed: ['shared']}}, async() => null
        , (...args) => cancelled.push(args), {matches: isDeviceCommand
          , allows: access.allows.bind(access)
          , source: channel => access.source(channel)}, {lookupTimeoutMs: 20})
      const pending = new Promise<Error | undefined>(resolve =>
        guard(['device.lock', 'unknown', 'tx.unresolved'], resolve))
      await clock.tickAsync(20)
      assert.equal((await pending)?.message, 'Device access lookup timed out')
      const malformed = await new Promise<Error | undefined>(resolve =>
        guard(['device.lock', null, 'tx.invalid'], resolve))
      assert.equal(malformed?.message, 'Device access denied')
      assert.equal(cancelled.length, 2)
    }
    finally {
      clock.restore()
    }
  })

  it('rejects old gesture tails after many other channel failures', async function() {
    const f = fixture('iOS')
    assert.equal(await f.dispatch('input.gestureStart'), undefined)
    f.update({owner: {email: 'owner@example.test', reservationId: 'second'}})
    f.access.joined('PHONE', null, f.device().owner)
    assert.equal((await f.dispatch('input.touchDown'))?.message, 'Device access denied')
    for (let index = 0; index < 130; index++) {
      const denied = await new Promise<Error | undefined>(resolve =>
        f.guard(['input.touchUp', `ios:OTHER-${index}`], resolve))
      assert.equal(denied?.message, 'Device access denied')
    }
    assert.equal((await f.dispatch('input.touchDown'))?.message, 'Device access denied')
    assert.equal(await f.dispatch('input.gestureStart'), undefined)
    assert.equal(await f.dispatch('input.touchDown'), undefined)
  })

  it('does not emit cancellations to unvalidated response channels', async function() {
    const f = fixture('iOS')
    f.update({owner: null})
    assert.equal((await f.dispatch('device.lock', 'user.notifications'))?.message
      , 'Device access denied')
    assert.deepEqual(f.cancelled, [])
  })

  it('renews expired snapshots while an existing queue still has pending input', async function() {
    const clock = sinon.useFakeTimers()
    try {
      const f = fixture('Android', 20)
      let delivered = 0
      const pending = Array.from({length: 20}, () => new Promise<void>(resolve => {
        f.guard(['input.keyPress', f.channel], error => {
          assert.ifError(error)
          delivered++
          if (delivered === 1) {
            clock.setSystemTime(Date.now() + 101)
          }
          resolve()
        })
      }))
      await clock.tickAsync(200)
      await Promise.all(pending)
      assert.equal(delivered, 20)
      assert.equal(f.lookups(), 2, 'The queue must not retain its first snapshot past the TTL')
    }
    finally {
      clock.restore()
    }
  })

  for (const failure of ['timeout', 'overflow']) {
    it(`isolates a channel ${failure} and safely resets its incomplete gesture`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture('Android', 100, {lookupTimeoutMs: 20
          , maxPendingPackets: failure === 'overflow' ? 2 : 256})
        const pending = ['input.gestureStart', 'input.touchDown', 'input.touchUp']
          .map((event, index) => f.dispatch(event, `tx.${index}`))
        await clock.tickAsync(20)
        const reason = failure === 'timeout' ? 'Device access lookup timed out' :
          'Device access queue limit exceeded'
        assert.deepEqual((await Promise.all(pending)).map(error => error?.message),
          [reason, reason, reason])
        assert.equal(f.resets(), 1)
        assert.equal(f.cancelled.length, 3)
        assert.equal((await f.dispatch('input.touchUp'))?.message, 'Device access denied')
        await clock.tickAsync(100)
      }
      finally {
        clock.restore()
      }
    })
  }

  it('isolates an overflow from other device queues', async function() {
    const clock = sinon.useFakeTimers()
    try {
      let resets = 0
      const devices: DeviceAccess[] = ['SLOW', 'FAST'].map(serial => ({serial, channel: serial
        , platform: 'Android', present: true, ready: true, group: {id: 'shared'}
        , owner: {email: 'owner@example.test', reservationId: serial}}))
      const load = async(serial: string) => {
        if (serial === 'SLOW') {
          await new Promise(resolve => setTimeout(resolve, 100))
        }
        return devices.find(device => device.serial === serial)
      }
      const access = new DevicePacketAccess(
        async channel => devices.find(row => row.channel === channel), load)
      const guard = createDevicePacketGuard({email: 'owner@example.test'
        , groups: {subscribed: ['shared']}}
        , load, () => {}, {matches: isDeviceCommand
          , allows: access.allows.bind(access)
          , source: channel => access.source(channel)}
        , {maxPendingPackets: 2, maxChannels: 2, resetGesture: () => resets++})
      const slow = [0, 1, 2].map(index => new Promise<Error | undefined>(resolve =>
        guard(['input.keyPress', 'SLOW', `tx.${index}`], resolve)))
      const fast = new Promise<Error | undefined>(resolve =>
        guard(['input.keyPress', 'FAST'], resolve))
      await clock.tickAsync(0)
      assert.equal(await fast, undefined)
      assert.ok((await Promise.all(slow)).every(error =>
        error?.message === 'Device access queue limit exceeded'))
      assert.equal(resets, 1)
      await clock.tickAsync(100)
    }
    finally {
      clock.restore()
    }
  })

  it('bounds channel queues without cancelling already queued devices', async function() {
    const clock = sinon.useFakeTimers()
    try {
      const f = fixture('Android', 100, {maxChannels: 1})
      const allowed = f.dispatch('input.keyPress')
      const denied = new Promise<Error | undefined>(resolve =>
        f.guard(['input.keyPress', 'unknown'], resolve))
      assert.equal((await denied)?.message, 'Device access queue limit exceeded')
      await clock.tickAsync(100)
      assert.equal(await allowed, undefined)
      assert.equal(f.resets(), 0)
    }
    finally {
      clock.restore()
    }
  })

  it('recovers command authorization after a failed lookup', async function() {
    const f = fixture()
    f.fail(true)
    assert.equal((await f.dispatch('device.lock'))?.message, 'Device access unavailable')
    f.fail(false)
    assert.equal(await f.dispatch('device.lock'), undefined)
  })

  for (const serial of ['host.docker.internal:15555', '192.168.1.12:5555', '[::1]:5555'
    , 'adb-PHONE-key._adb-tls-connect._tcp']) {
    it(`authorizes Android TCP serial ${serial} without bypassing access checks`, async function() {
      const f = fixture()
      f.update({serial, owner: null})
      assert.ifError(await f.dispatch('group.invite', 'tx.acquire'))
      f.update({owner: {email: f.user.email, reservationId: 'tcp-session'}})
      f.access.joined(serial, null, f.device().owner)
      assert.ifError(await f.dispatch('input.keyPress'))
      assert.ifError(await f.dispatch('shell.command', 'tx.shell'))
      assert.deepEqual(f.cancelled, [])

      f.update({usage: 'automation'})
      f.access.joined(serial, 'automation', f.device().owner)
      for (const event of ['group.invite', 'input.keyPress', 'shell.command']) {
        assert.equal((await f.dispatch(event, 'tx.automation'))?.message, 'Device access denied')
      }

      f.update({usage: null, group: {id: 'private'}})
      f.access.update(serial, {usage: null, group: {id: 'private'}})
      for (const event of ['group.invite', 'input.keyPress', 'shell.command']) {
        assert.equal((await f.dispatch(event, 'tx.private'))?.message, 'Device access denied')
      }
    })
  }

  for (const platform of ['Android', 'iOS']) {
    // A device coming back from a reboot is unowned and ready before the processor's restore lands,
    // and the device itself accepts any invite, so only this check keeps it for its previous user
    it(`keeps a claimed ${platform} device from everyone but the claimant`, async function() {
      const f = fixture(platform)
      f.update({owner: null
        , restoreOwner: {email: 'previous@example.test', expiresAt: Date.now() + 60000}})
      f.access.released('PHONE')
      assert.equal((await f.dispatch('group.invite', 'tx.claimed'))?.message, CLAIMED_FOR_OTHER)
      assert.deepEqual(f.cancelled.at(-1), ['tx.claimed', {
        source: 'PHONE', seq: 0, success: false, data: CLAIMED_FOR_OTHER
      }])

      Object.assign(f.user, {privilege: 'admin'})
      assert.equal((await f.dispatch('group.invite', 'tx.admin'))?.message, CLAIMED_FOR_OTHER
        , 'Not even an administrator takes a claimed device')

      Object.assign(f.user, {email: 'previous@example.test', privilege: 'user'})
      assert.equal(await f.dispatch('group.invite', 'tx.claimant'), undefined)
    })

    // The device accepts any invite, so this check is what keeps a flagged device from users who
    // craft the invite themselves, past the web UI that hides the Use button
    it(`keeps a ${platform} device in maintenance from everyone but an administrator`
    , async function() {
      const f = fixture(platform)
      f.update({owner: null, maintenance: {email: 'admin@example.test', name: 'Admin'
        , reason: 'Stuck dialog', since: Date.now()}})
      f.access.released('PHONE')
      assert.equal((await f.dispatch('group.invite', 'tx.user'))?.message, UNDER_MAINTENANCE)
      assert.deepEqual(f.cancelled.at(-1), ['tx.user', {
        source: 'PHONE', seq: 0, success: false, data: UNDER_MAINTENANCE
      }])

      Object.assign(f.user, {privilege: 'admin'})
      assert.equal(await f.dispatch('group.invite', 'tx.admin'), undefined)

      // Whoever holds it keeps it: their control page re-invites on load and on reconnect
      Object.assign(f.user, {privilege: 'user'})
      f.update({owner: {email: 'owner@example.test', reservationId: 'held'}})
      f.access.joined('PHONE', null, {email: 'owner@example.test', reservationId: 'held'})
      assert.equal(await f.dispatch('group.invite', 'tx.holder'), undefined)

      f.update({owner: null, maintenance: null})
      f.access.released('PHONE')
      assert.equal(await f.dispatch('group.invite', 'tx.cleared'), undefined)
    })

    // A flag comes with no join or leave of the device, so nothing else marks its row as changed
    it(`refuses an invite right after a ${platform} device is flagged`, async function() {
      const f = fixture(platform)
      f.update({owner: null})
      f.access.released('PHONE')
      assert.equal(await f.dispatch('group.invite', 'tx.before'), undefined)

      f.update({maintenance: {email: 'admin@example.test', name: 'Admin', reason: 'x', since: 1}})
      f.access.invalidate('PHONE')
      assert.equal((await f.dispatch('group.invite', 'tx.after'))?.message, UNDER_MAINTENANCE)

      f.update({maintenance: null})
      f.access.invalidate('PHONE')
      assert.equal(await f.dispatch('group.invite', 'tx.cleared'), undefined)
    })

    it(`lets anyone invite a ${platform} device once its claim expires`, async function() {
      const f = fixture(platform)
      f.update({owner: null
        , restoreOwner: {email: 'previous@example.test', expiresAt: Date.now() - 1}})
      f.access.released('PHONE')
      assert.equal(await f.dispatch('group.invite', 'tx.expired'), undefined)
    })
  }

  // Commands a user who can only see the device must not send: the device obeys any of them.
  // Reads such as screenshots and logcat count too: they expose the owner's session.
  const commands = ['shell.command', 'clipboard.paste', 'clipboard.copy', 'device.install'
    , 'device.reboot', 'forward.create', 'connect.start', 'wifi.get', 'group.kick'
    , 'logcat.start', 'screen.capture', 'display.rotate', 'store.open']

  for (const platform of ['Android', 'iOS']) {
    it(`denies input and commands to foreign or unowned ${platform} devices`, async function() {
      const authorized: unknown[] = []
      const f = fixture(platform, 0, {onAuthorizedInput: (...args: unknown[]) => {
        authorized.push(args)
      }})
      f.update({owner: {email: 'someone@example.test', reservationId: 'victim'}})
      for (const event of ['input.gestureStart', 'input.keyPress', 'input.type', ...commands]) {
        assert.equal((await f.dispatch(event, 'tx.foreign'))?.message, 'Device access denied'
          , event)
      }
      f.update({owner: null})
      f.access.released('PHONE')
      for (const event of ['input.gestureStart', ...commands]) {
        assert.equal((await f.dispatch(event, 'tx.free'))?.message, 'Device access denied'
          , event)
      }
      assert.deepEqual(authorized, [])
      assert.equal(await f.dispatch('group.invite', 'tx.free'), undefined)
    })

    it(`lets the ${platform} owner and an admin send commands`, async function() {
      const f = fixture(platform)
      for (const event of commands) {
        assert.equal(await f.dispatch(event, 'tx.owner'), undefined, event)
      }
      Object.assign(f.user, {privilege: 'admin'})
      f.update({owner: {email: 'someone@example.test', reservationId: 'manual'}})
      for (const event of commands) {
        assert.equal(await f.dispatch(event, 'tx.admin'), undefined, event)
      }
      f.update({owner: null})
      f.access.released('PHONE')
      for (const event of commands) {
        assert.equal(await f.dispatch(event, 'tx.admin-free'), undefined, event)
      }
      assert.deepEqual(f.cancelled, [])
      assert.equal((await f.dispatch('input.keyPress'))?.message, 'Device access denied'
        , 'Admin input still needs a manual owner')
    })
  }

  it('retains visibility and automation checks for stamped admin input', async function() {
    const authorized: {gestureId: string, reservationId: string}[] = []
    const f = fixture('Android', 0, {onAuthorizedInput: (_packet: unknown, metadata: any) => {
      authorized.push(metadata)
    }})
    Object.assign(f.user, {privilege: 'admin'})
    f.update({owner: {email: 'someone@example.test', reservationId: 'manual-reservation'}})
    assert.equal(await f.dispatch('input.gestureStart'), undefined)
    assert.match(authorized[0]!.gestureId, /^[a-f0-9-]{36}:1:[0-9]+$/)
    assert.equal(authorized[0]!.reservationId, 'manual-reservation')
    assert.equal(f.lookups(), 1, 'Stamping reuses the authorization snapshot')
    f.update({usage: 'automation'})
    f.access.joined('PHONE', 'automation', f.device().owner)
    assert.equal((await f.dispatch('input.gestureStart'))?.message, 'Device access denied')
    f.update({usage: null, group: {id: 'hidden'}})
    f.access.update('PHONE', {usage: null, group: {id: 'hidden'}})
    assert.equal((await f.dispatch('input.keyPress'))?.message, 'Device access denied')
    assert.equal(authorized.length, 1)
  })

  it('stamps iOS administrator input with the current manual owner reservation', async function() {
    const authorized: {gestureId: string, reservationId: string}[] = []
    const f = fixture('iOS', 0, {onAuthorizedInput: (_packet: unknown, metadata: any) => {
      authorized.push(metadata)
    }})
    Object.assign(f.user, {privilege: 'admin'})
    f.update({owner: {email: 'someone@example.test', reservationId: 'manual-reservation'}})
    assert.equal(await f.dispatch('input.gestureStart'), undefined)
    assert.equal(authorized[0]!.reservationId, 'manual-reservation')
    f.update({usage: 'automation'})
    f.access.joined('PHONE', 'automation', f.device().owner)
    assert.equal((await f.dispatch('input.gestureStart'))?.message, 'Device access denied')
    f.update({usage: null, group: {id: 'hidden'}})
    f.access.update('PHONE', {usage: null, group: {id: 'hidden'}})
    assert.equal((await f.dispatch('input.keyPress'))?.message, 'Device access denied')
    assert.equal(authorized.length, 1)
  })

  for (const platform of ['iOS', 'Android']) {
    it(`scopes ${platform} gesture packets consistently`, async function() {
      const authorized: {screenSessionId?: string}[] = []
      const f = fixture(platform, 0, {onAuthorizedInput: (_packet: unknown, scope: any) => {
        authorized.push(scope)
      }})
      const dispatch = (event: string, screenSessionId: string) =>
        new Promise<Error | undefined>(resolve =>
          f.guard([event, f.channel, {screenSessionId}], resolve))
      assert.ifError(await dispatch('input.gestureStart', 'screen-a'))
      assert.ifError(await dispatch('input.touchDown', 'screen-b'))
      assert.ifError(await dispatch('input.gestureStop', 'screen-b'))
      assert.ifError(await dispatch('input.gestureStart', 'screen-b'))
      assert.equal(authorized.length, 4)
      const screenIds = authorized.map(scope => scope.screenSessionId).filter(Boolean)
      assert.deepEqual(screenIds, platform === 'iOS' ?
        ['screen-a', 'screen-a', 'screen-a', 'screen-b'] : [])
    })
  }

  it('validates serials and distinguishes controls from metadata', function() {
    for (const value of ['A', 'a'.repeat(128), '00008110-000625A02146201E', 'usb_serial.1'
      , 'host.docker.internal:15555', '[2001:db8::1]:5555']) {
      assert.equal(isValidSerial(value), true)
    }
    for (const value of ['', 'a'.repeat(129), 'a/b', 'a\\b', 'a b', 'a\n', 'a\0b'
      , 'a?b', 'a#b', null, 123]) {
      assert.equal(isValidSerial(value), false)
    }
    for (const event of ['input.touchDown', 'clipboard.paste', 'device.reboot', 'group.invite'
      , 'group.kick', 'shell.command', 'forward.create', 'screen.capture', 'fs.list'
      , 'display.rotate', 'account.add', 'sd.status', 'ringer.set', 'wifi.set', 'bluetooth.set'
      , 'logcat.start', 'connect.start', 'browser.open', 'store.open']) {
      assert.equal(isDeviceCommand(event), true)
    }
    for (const event of [null, 42, 'tx.cleanup', 'device.note', 'user.settings.update']) {
      assert.equal(isDeviceCommand(event), false)
    }
  })
})

describe('bounded indexed channel resolution', function() {
  it('deduplicates misses and invalidates them on targeted notifications', async function() {
    const clock = sinon.useFakeTimers()
    try {
      let calls = 0
      let row: DeviceAccess | null = null
      const access = new DevicePacketAccess(async() => {
        calls++
        await new Promise(resolve => setTimeout(resolve, 10))
        return row
      }, async() => row)
      const first = access.allows('private', ['shared'])
      const second = access.allows('private', ['shared'])
      await clock.tickAsync(10)
      assert.deepEqual(await Promise.all([first, second]), [false, false])
      for (let i = 0; i < 8; i++) {
        assert.equal(await access.allows('private', ['shared']), false)
      }
      assert.equal(calls, 1)
      row = {serial: 'PHONE', channel: 'private', group: {id: 'shared'}, present: true, ready: true}
      access.invalidate('PHONE')
      assert.equal(await tick(10, access.allows('private', ['shared']), clock), true)
      assert.equal(calls, 2)
      row = {...row, channel: 'replacement'}
      assert.equal(await access.allows('private', ['shared']), false)
    }
    finally {
      clock.restore()
    }
  })

  it('invalidates in-flight misses and expires negative results', async function() {
    const clock = sinon.useFakeTimers()
    try {
      let calls = 0; let release!: () => void
      const waiting = new Promise<void>(resolve => {
        release = resolve
      })
      const row = {serial: 'PHONE', channel: 'new', group: {id: 'shared'}
        , present: true, ready: true}
      const access = new DevicePacketAccess(async() => {
        if (++calls === 1) {
          await waiting
          return null
        }
        return row
      }, async() => row)
      const pending = access.allows('new', ['shared'])
      await clock.tickAsync(0)
      access.invalidate('PHONE')
      release()
      assert.equal(await pending, false)
      assert.equal(await access.allows('new', ['shared']), true)
      assert.equal(calls, 2)
      assert.equal(await access.allows('missing', []), false)
      await clock.tickAsync(251)
      assert.equal(await access.allows('missing', []), false)
      assert.equal(calls, 4)
    }
    finally {
      clock.restore()
    }
  })
})


describe('authorization cache eviction boundaries', function() {
  it('fails closed instead of forgetting an unpersisted wire observation', async function() {
    const row = {serial: 'PHONE', channel: 'private', present: true, ready: true
      , group: {id: 'shared'}, owner: {email: 'owner@example.test'}, usage: null}
    const access = new DevicePacketAccess(async() => row, async() => row, 2)
    access.joined('PHONE', 'automation')
    assert.equal(await access.allows('private', ['shared']), false)
    access.update('OTHER-1', {present: true})
    access.update('OTHER-2', {present: true})
    assert.equal(await access.allows('private', ['shared']), false)
    assert.equal(await access.allows('ios:PHONE', ['shared']), false)
  })

  it('invalidates allows when channel resolution evicts a mapping', async function() {
    const rows = Array.from({length: 130}, (_, index) => ({serial: `PHONE-${index}`
      , channel: `private-${index}`, present: true, ready: true, group: {id: 'shared'}}))
    const access = new DevicePacketAccess(async channel => rows.find(row => row.channel === channel)
      , async serial => rows.find(row => row.serial === serial))
    assert.equal(await access.allows('private-0', ['shared']), true)
    const checkpoint = access.checkpoint()
    for (const row of rows.slice(1)) {
      assert.equal(await access.allows(row.channel, ['shared']), true)
    }
    access.joined('PHONE-0', 'automation')
    assert.equal(access.current('private-0', checkpoint), false)
    assert.equal(await access.allows('private-0', ['shared']), false)
  })

  it('bounds negative channel entries even for distinct invented channels', async function() {
    let lookups = 0
    const access = new DevicePacketAccess(async() => {
      lookups++
      return null
    }, async() => null)
    for (let index = 0; index < 130; index++) {
      assert.equal(await access.allows(`invented-${index}`, ['shared']), false)
    }
    assert.equal(await access.allows('invented-129', ['shared']), false)
    assert.equal(lookups, 130)
    assert.equal(await access.allows('invented-0', ['shared']), false)
    assert.equal(lookups, 131)
  })
})

describe('join notifications ahead of persistence', function() {
  // The processor forwards JoinGroupMessage before its owner write commits, and
  // the device sends the join before its group.invite reply, so a client can
  // act on tx.done while the database row still shows the device as free.
  function joining(platform = 'Android') {
    const f = fixture(platform, 5)
    f.update({owner: null})
    const owner = {email: f.user.email, reservationId: 'fresh'}
    f.access.joined('PHONE', null, owner)
    return {f, owner}
  }

  for (const platform of ['Android', 'iOS']) {
    it(`cancels the ${platform} join backoff without delaying queued commands`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = joining(platform)
        const closed = f.dispatch('group.kick', 'tx.closed')
        const order: string[] = []
        f.guard(['clipboard.paste', f.channel, 'tx.first'], error => {
          assert.ifError(error)
          order.push('first')
        })
        f.guard(['clipboard.paste', f.channel, 'tx.second'], error => {
          assert.ifError(error)
          order.push('second')
        })
        await clock.tickAsync(10) // Five ms for the read, then a twenty ms retry delay.
        assert.equal(f.lookups(), 1)
        f.update({owner})
        f.guard(['tx.cleanup', 'tx.closed'], assert.ifError)
        await clock.tickAsync(10) // The now persisted owner is read and revalidated.
        assert.equal((await closed)?.message, 'Transaction closed')
        assert.deepEqual(order, ['first', 'second'])
        assert.equal(clock.countTimers(), 0)
        assert.deepEqual(f.cancelled, [])
      }
      finally {
        clock.restore()
      }
    })

    for (const event of ['clipboard.paste', 'input.keyPress']) {
      it(`lets the joining ${platform} owner send ${event} once the join persists`
        , async function() {
        const clock = sinon.useFakeTimers()
        try {
          const {f, owner} = joining(platform)
          const pending = f.dispatch(event, 'tx.join')
          setTimeout(() => f.update({owner}), 30)
          await clock.tickAsync(100)
          assert.equal(await pending, undefined)
          assert.deepEqual(f.cancelled, [])
        }
        finally {
          clock.restore()
        }
      })
    }

    it(`denies a ${platform} user kicked before the join persists`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = joining(platform)
        const pending = f.dispatch('clipboard.paste', 'tx.kicked')
        setTimeout(() => {
          // The join commits, but the kick that followed it has not.
          f.update({owner})
          f.access.released('PHONE')
        }, 10)
        await clock.tickAsync(40)
        assert.equal((await pending)?.message, 'Device access denied')
        assert.equal(f.cancelled.length, 1)
      }
      finally {
        clock.restore()
      }
    })

    it(`denies a ${platform} device transferred before the join persists`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f} = joining(platform)
        const pending = f.dispatch('input.keyPress', 'tx.transferred')
        setTimeout(() => {
          f.access.joined('PHONE', null, {email: 'other@example.test', reservationId: 'other'})
        }, 10)
        await clock.tickAsync(40)
        assert.equal((await pending)?.message, 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })

    it(`gives up within the persistence wait when a ${platform} join never persists`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f} = joining(platform)
        let settled: Error | undefined | null = null
        f.dispatch('clipboard.paste', 'tx.stale').then(error => {
          settled = error
        })
        await clock.tickAsync(900)
        assert.equal(settled, null, 'Still waiting for persistence')
        await clock.tickAsync(300)
        assert.ok(settled! instanceof Error, 'An old row never becomes an allow')
        assert.equal(f.cancelled.length, 1)
        // 5 ms lookups with 20 ms doubling to 250 ms is about a dozen reads, not one per 20 ms.
        assert.ok(f.lookups() <= 12, `Observed ${f.lookups()} database reads`)
      }
      finally {
        clock.restore()
      }
    })

    it(`denies a ${platform} join at once when the row has a different owner`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f} = joining(platform)
        f.update({owner: {email: 'other@example.test', reservationId: 'other'}})
        const pending = f.dispatch('clipboard.paste', 'tx.other')
        await clock.tickAsync(10)
        assert.equal((await pending)?.message, 'Device access denied')
        assert.equal(f.lookups(), 1, 'No retry for a row that cannot catch up')
      }
      finally {
        clock.restore()
      }
    })

    for (const [label, change] of [['revoked group', {group: {id: 'foreign'}}]
      , ['channel mismatch', {channel: 'replacement'}]
    ] as const) {
      it(`denies a ${platform} join at once on a ${label}`, async function() {
        const clock = sinon.useFakeTimers()
        try {
          const {f} = joining(platform)
          f.update(change)
          const pending = f.dispatch('clipboard.paste', 'tx.unrelated')
          await clock.tickAsync(10)
          assert.equal((await pending)?.message, 'Device access denied')
          assert.ok(f.lookups() <= 1, 'Unrelated denials are not delayed')
        }
        finally {
          clock.restore()
        }
      })
    }

    it(`stops waiting once a ${platform} row moves to another owner`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f} = joining(platform)
        const pending = f.dispatch('clipboard.paste', 'tx.moved')
        setTimeout(() => f.update({owner: {email: 'other@example.test', reservationId: 'o'}}), 30)
        await clock.tickAsync(100)
        assert.equal((await pending)?.message, 'Device access denied')
        assert.ok(f.lookups() < 5)
      }
      finally {
        clock.restore()
      }
    })

    it(`keeps ${platform} packets in order behind a waiting packet`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = joining(platform)
        const order: string[] = []
        f.guard(['clipboard.paste', f.channel, 'tx.first'], () => order.push('first'))
        f.guard(['clipboard.paste', f.channel, 'tx.second'], () => order.push('second'))
        await clock.tickAsync(30)
        assert.deepEqual(order, [])
        f.update({owner})
        await clock.tickAsync(300)
        assert.deepEqual(order, ['first', 'second'])
      }
      finally {
        clock.restore()
      }
    })

    it(`stops retrying a ${platform} join once the channel fails`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f} = joining(platform)
        const pending = f.dispatch('input.touchMove', 'tx.reset')
        await clock.tickAsync(10)
        assert.ok((await pending) instanceof Error, 'Touch without a gesture fails at once')
        assert.equal(f.lookups(), 0)
      }
      finally {
        clock.restore()
      }
    })

    it(`reads ${platform} awaitingJoin without consuming the observation`, async function() {
      const {f} = joining(platform)
      await f.access.allows(f.channel, f.user.groups.subscribed)
      const groups = f.user.groups.subscribed
      assert.equal(f.access.awaitingJoin(f.channel, f.user.email, groups), true)
      assert.equal(f.access.awaitingJoin(f.channel, f.user.email, groups), true)
      assert.equal(f.access.awaitingJoin(f.channel, 'other@example.test', groups), false)
      assert.equal(f.access.awaitingJoin(f.channel, f.user.email, []), false)
      f.access.snapshot({...f.device(), owner: {email: f.user.email, reservationId: 'fresh'}})
      assert.equal(f.access.awaitingJoin(f.channel, f.user.email, groups), false
        , 'A caught-up row ends the wait')
    })

    it(`honours a tight ${platform} persistRetryMs`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 0, {persistRetryMs: 1, persistWaitMs: 40})
        f.update({owner: null})
        f.access.joined('PHONE', null, {email: f.user.email, reservationId: 'fresh'})
        let settled: Error | undefined | null = null
        f.dispatch('clipboard.paste', 'tx.tight').then(error => {
          settled = error
        })
        await clock.tickAsync(60)
        assert.ok(settled! instanceof Error)
        assert.ok(f.lookups() > 4 && f.lookups() < 12, `Observed ${f.lookups()} reads`)
      }
      finally {
        clock.restore()
      }
    })

    it(`does not wait for the user's own ${platform} automation join`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 5)
        f.update({owner: null})
        f.access.joined('PHONE', 'automation', {email: f.user.email, reservationId: 'auto'})
        const pending = f.dispatch('clipboard.paste', 'tx.automation')
        await clock.tickAsync(10)
        assert.equal((await pending)?.message, 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })
  }
})

describe('invite replies ahead of the join notification', function() {
  const reply = (owner: unknown) => JSON.stringify({owner})

  // The reply to group.invite and the device's JoinGroupMessage can reach the
  // websocket through different processors, so the reply may arrive first.
  async function invited(platform: string, clock: ReturnType<typeof sinon.useFakeTimers>) {
    const f = fixture(platform, 5)
    f.update({owner: null})
    assert.equal(await tick(10, f.dispatch('group.invite', 'tx.take'), clock), undefined)
    f.access.invited('tx.take', f.channel)
    return {f, owner: {email: f.user.email, reservationId: 'fresh'}}
  }

  // The user held the device as `kicked` and its row caught up; then, unless `kick` is
  // false, a kick freed the row. Either way the user invites again.
  async function reinvited(platform: string, clock: ReturnType<typeof sinon.useFakeTimers>
  , kick = true) {
    const f = fixture(platform, 5)
    const kicked = {email: f.user.email, reservationId: 'kicked'}
    f.access.joined('PHONE', null, kicked)
    f.update({owner: kicked})
    assert.equal(await tick(10, f.dispatch('wifi.get', 'tx.held'), clock), undefined)
    if (kick) {
      f.update({owner: null})
    }
    assert.equal(await tick(10, f.dispatch('group.invite', 'tx.take'), clock), undefined)
    f.access.invited('tx.take', f.channel)
    return {f, kicked, owner: {email: f.user.email, reservationId: 'fresh'}}
  }

  // Why a command failed within 10 ms; a guard still waiting for the row has no answer yet.
  async function deniedAtOnce(f: ReturnType<typeof fixture>
  , clock: ReturnType<typeof sinon.useFakeTimers>) {
    let reason = 'still waiting'
    f.dispatch('shell.command', 'tx.shell').then(error => {
      reason = error ? error.message : 'allowed'
    })
    await clock.tickAsync(10)
    return reason
  }

  for (const platform of ['Android', 'iOS']) {
    it(`waits for the ${platform} row when the invite reply comes first`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = await invited(platform, clock)
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(owner))
        const pending = f.dispatch('wifi.get', 'tx.read')
        setTimeout(() => f.update({owner}), 30)
        await clock.tickAsync(100)
        assert.equal(await pending, undefined)
        assert.deepEqual(f.cancelled, [])
      }
      finally {
        clock.restore()
      }
    })

    it(`keeps the ${platform} row usage when the owner invites again`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 5)
        f.update({usage: 'debugging'})
        f.access.invited('tx.again', f.channel)
        // The device answers with the current owner and sends no join notification.
        f.access.inviteReplied('tx.again', 'PHONE', f.user.email, true, reply(f.device().owner))
        assert.equal(await tick(10, f.dispatch('wifi.get', 'tx.read'), clock), undefined)
      }
      finally {
        clock.restore()
      }
    })

    it(`denies a ${platform} read at once without an invite reply`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f} = await invited(platform, clock)
        const pending = f.dispatch('wifi.get', 'tx.read')
        await clock.tickAsync(10)
        assert.equal((await pending)?.message, 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })

    it(`ignores a ${platform} invite reply seen after a newer leave`, async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = await invited(platform, clock)
        f.access.released('PHONE')
        f.access.snapshot(f.device())
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(owner))
        const pending = f.dispatch('wifi.get', 'tx.read')
        await clock.tickAsync(10)
        assert.equal((await pending)?.message, 'Device access denied')
        assert.equal(f.access.awaitingJoin(f.channel, f.user.email, ['shared']), false)
      }
      finally {
        clock.restore()
      }
    })

    // Kick, then invite again: the leave for the kicked reservation can be delivered
    // after the new invite went out but before its reply.
    for (const persist of [0, 30]) {
      it(`takes a ${platform} invite reply seen after a late leave of an older reservation` +
        (persist ? ` (row written ${persist} ms later)` : ' (row already written)')
      , async function() {
        const clock = sinon.useFakeTimers()
        try {
          const {f, kicked, owner} = await reinvited(platform, clock)
          assert.equal(f.access.released('PHONE', kicked), true)
          f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(owner))
          if (persist) {
            setTimeout(() => f.update({owner}), persist)
          }
          else {
            f.update({owner})
          }
          const pending = f.dispatch('shell.command', 'tx.shell')
          await clock.tickAsync(100)
          assert.equal(await pending, undefined)
          assert.equal(await tick(10, f.dispatch('group.kick', 'tx.kick'), clock), undefined)
          assert.deepEqual(f.cancelled, [])
        }
        finally {
          clock.restore()
        }
      })
    }

    it(`ignores a ${platform} invite reply naming the reservation that left since`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        // Inviting again while holding the device is answered with the same reservation.
        const {f, kicked} = await reinvited(platform, clock, false)
        assert.equal(f.access.released('PHONE', kicked), true)
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(kicked))
        // Even a row read from before the leave is not taken as current.
        assert.equal(await deniedAtOnce(f, clock), 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })

    it(`ignores a ${platform} invite reply after a leave of a reservation it never saw join`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = await invited(platform, clock)
        // Nothing says how old this leave is, so it still outdates the reply.
        assert.equal(f.access.released('PHONE', {email: f.user.email, reservationId: 'unseen'})
          , true)
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(owner))
        assert.equal(await deniedAtOnce(f, clock), 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })

    it(`ignores a ${platform} invite reply when a join came between the invite and a leave`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = await reinvited(platform, clock)
        const other = {email: 'someone@example.test', reservationId: 'theirs'}
        f.access.joined('PHONE', null, other)
        assert.equal(f.access.released('PHONE', other), true)
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(owner))
        assert.equal(await deniedAtOnce(f, clock), 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })

    it(`ignores a ${platform} invite reply after a late leave and then an unseen leave`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, kicked} = await reinvited(platform, clock)
        assert.equal(f.access.released('PHONE', kicked), true)
        // The invite was granted as `taken` and kicked again before its join was seen.
        const taken = {email: f.user.email, reservationId: 'taken'}
        assert.equal(f.access.released('PHONE', taken), false)
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(taken))
        // A row read from before the second leave is not taken as current, nor waited for.
        f.update({owner: taken})
        assert.equal(await deniedAtOnce(f, clock), 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })

    it(`ignores a ${platform} invite reply when the device's session was evicted after a join`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = await reinvited(platform, clock)
        // Enough other devices changing to evict this one's session.
        const crowd = (prefix: string) => {
          for (let index = 0; index <= 128; index++) {
            f.access.joined(`${prefix}${index}`, null, {email: 'x@example.test'})
          }
        }
        crowd('BEFORE')
        f.access.invited('tx.evicted', f.channel)
        const other = {email: 'someone@example.test', reservationId: 'theirs'}
        f.access.joined('PHONE', null, other)
        crowd('AFTER')
        assert.equal(f.access.released('PHONE', other), true)
        f.access.inviteReplied('tx.evicted', 'PHONE', f.user.email, true, reply(owner))
        f.update({owner})
        assert.equal(await deniedAtOnce(f, clock), 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })

    it(`keeps a ${platform} invite pending while other devices fill the session cache`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        const f = fixture(platform, 5)
        f.update({owner: null})
        // The first device seen is the oldest entry, but the newest one to change.
        f.access.joined('PHONE', null, {email: 'someone@example.test', reservationId: 'theirs'})
        for (let index = 0; index < 127; index++) {
          f.access.joined(`OTHER${index}`, null, {email: 'x@example.test', reservationId: 'x'})
        }
        f.access.released('PHONE')
        assert.equal(await tick(10, f.dispatch('group.invite', 'tx.take'), clock), undefined)
        f.access.invited('tx.take', f.channel)
        f.access.joined('OTHER127', null, {email: 'x@example.test', reservationId: 'x'})
        const owner = {email: f.user.email, reservationId: 'fresh'}
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true, reply(owner))
        setTimeout(() => f.update({owner}), 30)
        const pending = f.dispatch('shell.command', 'tx.shell')
        await clock.tickAsync(100)
        assert.equal(await pending, undefined)
      }
      finally {
        clock.restore()
      }
    })

    it(`ignores ${platform} invite replies naming someone else or another device`
      , async function() {
      const clock = sinon.useFakeTimers()
      try {
        const {f, owner} = await invited(platform, clock)
        f.access.inviteReplied('tx.take', 'PHONE', f.user.email, true
          , reply({email: 'someone@example.test', reservationId: 'theirs'}))
        f.access.invited('tx.wrong', f.channel)
        f.access.inviteReplied('tx.wrong', 'OTHER', f.user.email, true, reply(owner))
        f.access.inviteReplied('tx.never', 'PHONE', f.user.email, true, reply(owner))
        f.access.invited('tx.failed', f.channel)
        f.access.inviteReplied('tx.failed', 'PHONE', f.user.email, false, reply(owner))
        f.access.invited('tx.garbled', f.channel)
        f.access.inviteReplied('tx.garbled', 'PHONE', f.user.email, true, '{not json')
        f.access.invited('tx.cleaned', f.channel)
        f.access.forgetInvite('tx.cleaned')
        f.access.inviteReplied('tx.cleaned', 'PHONE', f.user.email, true, reply(owner))
        // None of them left an observation that would hold back a row.
        assert.equal(f.access.snapshot(f.device()).ready, true)
        assert.equal(f.access.snapshot({...f.device(), serial: 'OTHER'}).ready, true)
        f.update({owner})
        assert.equal(await tick(10, f.dispatch('wifi.get', 'tx.read'), clock), undefined)
        f.update({owner: null})
        const denied = await tick(10, f.dispatch('wifi.get', 'tx.free'), clock) as Error
        assert.equal(denied?.message, 'Device access denied')
      }
      finally {
        clock.restore()
      }
    })
  }
})
