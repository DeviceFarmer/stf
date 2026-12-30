import {act, renderHook} from '@testing-library/react'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

const handlers = new Map<string, Set<(...args: any[]) => void>>()
const requests: string[] = []
let failNextLoad = false
let failAllLoads = false

function respond(url: string) {
  if (url === '/api/v1/devices') {
    return {devices: [{serial: 'a'}, {serial: 'b'}]}
  }
  if (url === '/api/v1/user/devices') {
    return {devices: []}
  }
  return {device: {serial: url.split('/').pop()}}
}

vi.mock('../socket', () => ({
  onSocket: (event: string, handler: (...args: any[]) => void) => {
    if (!handlers.has(event)) {
      handlers.set(event, new Set())
    }
    handlers.get(event)?.add(handler)
    return () => {
      handlers.get(event)?.delete(handler)
    }
  }
  , emit: () => undefined
}))

vi.mock('../api', () => ({
  api: {
    get: async(url: string) => {
      requests.push(url)
      if (failNextLoad) {
        failNextLoad = false
        throw new Error('502 Bad Gateway')
      }
      if (failAllLoads) {
        throw new Error('500 Server Error')
      }
      return respond(url)
    }
  }
}))

const {appState} = await import('../app-state')
const {api} = await import('../api')
const {
  getTrackerConnectionId, onTrackersReloaded, reloadTrackers, releaseGracePeriod, useDevice, useDevices, useUserDevices
} = await import('./store')

function fire(event: string, payload: unknown) {
  handlers.get(event)?.forEach((handler) => handler(payload))
}

async function advance(ms: number) {
  await act(async() => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function serials(devices: Array<{serial: string}>) {
  return devices.map((device) => device.serial)
}

describe('shared device trackers', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame']})
    requests.length = 0
    failNextLoad = false
    failAllLoads = false
  })

  afterEach(async() => {
    await advance(releaseGracePeriod)
    vi.useRealTimers()
  })

  it('keeps track of who uses a device that is not online for a while', async() => {
    appState.user = {email: 'me@example.com', privilege: 'admin'} as typeof appState.user
    const {result, unmount} = renderHook(() => useDevice('a'))
    await advance(50)
    const change = async(data: object) => {
      fire('device.change', {important: true, data: {serial: 'a', ...data}})
      await advance(50)
      return result.current.device!
    }
    await change({present: true, ready: true, status: 4})
    await change({owner: {email: 'me@example.com'}, using: true, adminAccess: false})
    expect(result.current.device).toMatchObject({using: false, state: 'present'})
    expect(await change({status: 3})).toMatchObject({using: true, state: 'using'})
    await change({owner: {email: 'other@example.com'}, using: false, adminAccess: true})
    expect(await change({status: 4})).toMatchObject({adminAccess: false})
    expect(await change({status: 3})).toMatchObject({using: false, adminAccess: true, state: 'busy'})
    expect(await change({owner: null, using: false})).toMatchObject({adminAccess: false})
    unmount()
    appState.user = null as unknown as typeof appState.user
  })

  it.each([
    ['ungroup_request', undefined]
    , ['owner_change', undefined]
    , ['automatic_timeout', undefined]
    , ['device_absent', 'device_absent']
    , ['status_change', 'status_change']
  ])('only carries reboot signals across a new reservation after %s', async(reason, expected) => {
    const previousUser = appState.user
    appState.user = {email: 'me@example.com', privilege: 'user'} as typeof appState.user
    const {result, unmount} = renderHook(() => useDevice('a'))
    await advance(50)
    const change = (data: object) => fire('device.change', {important: true, data: {serial: 'a', ...data}})
    try {
      const owner = {email: appState.user.email, reservationId: 'first'}
      change({owner, using: true, present: true, ready: true, status: 3})
      change({owner: reason === 'owner_change' ? {email: 'other@example.com'} : null, likelyLeaveReason: reason})
      change({battery: {level: 90}})
      await advance(50)
      expect(result.current.device?.likelyLeaveReason).toBe(reason)

      change({owner: {...owner, reservationId: 'second'}, using: true})
      await advance(50)
      expect(result.current.device?.using).toBe(true)
      expect(result.current.device?.likelyLeaveReason).toBe(expected)
      change({owner: null, ready: false})
      await advance(50)
      expect(result.current.device?.likelyLeaveReason).toBe(expected)
    }
    finally {
      unmount()
      appState.user = previousUser
    }
  })

  it('keeps an explicit leave reason until the same user gets a different reservation', async() => {
    const previousUser = appState.user
    appState.user = {email: 'me@example.com', privilege: 'user'} as typeof appState.user
    const {result, unmount} = renderHook(() => useDevice('a'))
    try {
      await advance(50)
      const join = async(reservationId: string, reason?: string) => {
        fire('device.change', {important: true, data: {
          serial: 'a', owner: {email: appState.user.email, reservationId}
          , ...(reason ? {likelyLeaveReason: reason} : {})
        }})
        await advance(50)
        return result.current.device?.likelyLeaveReason
      }
      expect(await join('first', 'ungroup_request')).toBe('ungroup_request')
      expect(await join('first')).toBe('ungroup_request')
      expect(await join('second')).toBeUndefined()
    }
    finally {
      unmount()
      appState.user = previousUser
    }
  })

  it('reuses a released tracker within the grace period and drops it afterwards', async() => {
    const first = renderHook(() => useDevices())
    await advance(50)
    expect(serials(first.result.current.devices)).toEqual(['a', 'b'])
    first.unmount()

    await advance(releaseGracePeriod - 1000)
    const second = renderHook(() => useDevices())
    expect(second.result.current.loading).toBe(false)
    expect(serials(second.result.current.devices)).toEqual(['a', 'b'])
    second.unmount()

    await advance(releaseGracePeriod)
    const third = renderHook(() => useDevices())
    await advance(50)
    expect(serials(third.result.current.devices)).toEqual(['a', 'b'])
    third.unmount()

    expect(requests).toEqual(['/api/v1/devices', '/api/v1/devices'])
  })

  it('reloads the devices in use on every mount instead of keeping them alive', async() => {
    const first = renderHook(() => useUserDevices())
    await advance(50)
    first.unmount()

    const second = renderHook(() => useUserDevices())
    await advance(50)
    second.unmount()

    expect(requests).toEqual(['/api/v1/user/devices', '/api/v1/user/devices'])
  })

  it('loads each group device once for every tracker', async() => {
    const all = renderHook(() => useDevices())
    const user = renderHook(() => useUserDevices())
    await advance(50)
    requests.length = 0

    act(() => fire('device.addGroupDevices', {important: true, devices: ['c', 'd']}))
    await advance(50)

    expect(requests.sort()).toEqual(['/api/v1/devices/c', '/api/v1/devices/d'])
    expect(serials(all.result.current.devices)).toEqual(['a', 'b', 'c', 'd'])
    expect(serials(user.result.current.devices)).toEqual(['c', 'd'])
    all.unmount()
    user.unmount()
  })

  it('keeps a serial tracker to its own device', async() => {
    const single = renderHook(() => useDevice('a'))
    await advance(50)
    requests.length = 0

    act(() => fire('device.addGroupDevices', {important: true, devices: ['c']}))
    await advance(50)

    expect(requests).toEqual([])
    expect(single.result.current.device?.serial).toBe('a')
    single.unmount()
  })

  it('reloads active trackers when socket reconnects', async() => {
    const all = renderHook(() => useDevices())
    await advance(50)
    expect(serials(all.result.current.devices)).toEqual(['a', 'b'])
    requests.length = 0

    // Simulate socket disconnect then reconnect
    act(() => fire('disconnect', undefined))
    act(() => fire('connect', undefined))
    await advance(50)

    expect(requests).toContain('/api/v1/devices')
    all.unmount()
  })

  it('retries tracker reload without surfacing a fatal error when API is briefly unavailable during restart', async() => {
    const reloaded = vi.fn()
    const unsubscribe = onTrackersReloaded(reloaded)
    const single = renderHook(() => useDevice('a'))
    await advance(50)
    expect(single.result.current.device?.serial).toBe('a')
    expect(single.result.current.error).toBeNull()
    requests.length = 0

    const previous = getTrackerConnectionId()
    failNextLoad = true
    act(() => fire('disconnect', undefined))
    act(() => fire('connect', undefined))
    const connection = getTrackerConnectionId()
    expect(connection).not.toBe(previous)
    await advance(50)

    expect(single.result.current.error).toBeNull()
    expect(reloaded).not.toHaveBeenCalled()

    await advance(1300)
    expect(getTrackerConnectionId()).toBe(connection)
    expect(requests).toEqual(['/api/v1/devices/a', '/api/v1/devices/a'])
    expect(reloaded).toHaveBeenCalledTimes(1)
    unsubscribe()
    single.unmount()
  })

  it.each(['success', 'failure'])('ignores an initial %s while the reconnect load is pending', async(outcome) => {
    failNextLoad = outcome === 'failure'
    const single = renderHook(() => useDevice('a'))
    let finish!: () => void
    const get = vi.spyOn(api, 'get').mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({device: {serial: 'a', channel: 'new'}})
    }))
    try {
      act(() => {
        fire('disconnect', undefined)
        fire('connect', undefined)
      })
      await advance(50)
      expect(single.result.current).toEqual({device: undefined, loading: true, error: null})
      finish()
      await advance(50)
      expect(single.result.current.device?.channel).toBe('new')
      expect(single.result.current.loading).toBe(false)
    }
    finally {
      get.mockRestore()
      single.unmount()
    }
  })

  it('keeps loading if the initial request fails before the socket reconnects', async() => {
    failNextLoad = true
    const single = renderHook(() => useDevice('a'))
    act(() => fire('disconnect', undefined))
    await advance(50)
    expect(single.result.current).toEqual({device: undefined, loading: true, error: null})
    act(() => fire('connect', undefined))
    await advance(50)
    expect(single.result.current.device?.serial).toBe('a')
    expect(single.result.current.loading).toBe(false)
    single.unmount()
  })

  it.each(['success', 'failure'])('ignores a late initial %s after the tracker reloads', async(outcome) => {
    let finish!: () => void
    const get = vi.spyOn(api, 'get').mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === 'success' ? resolve({device: {serial: 'a', channel: 'previous'}}) :
        reject(new Error('Previous connection failed'))
    }))
    const single = renderHook(() => useDevice('a'))
    try {
      act(() => {
        fire('disconnect', undefined)
        fire('connect', undefined)
      })
      await advance(50)
      expect(single.result.current.device?.serial).toBe('a')
      expect(single.result.current.loading).toBe(false)
      finish()
      await advance(50)
      expect(single.result.current.error).toBeNull()
      expect(single.result.current.device?.channel).not.toBe('previous')
    }
    finally {
      get.mockRestore()
      single.unmount()
    }
  })

  it.each(['success', 'failure'])('ignores a stale tracker %s across two rapid reconnects', async(outcome) => {
    const reloaded = vi.fn()
    const unsubscribe = onTrackersReloaded(reloaded)
    const single = renderHook(() => useDevice('a'))
    await advance(50)
    requests.length = 0

    // Both reconnects start before the first HTTP request has settled.
    failNextLoad = outcome === 'failure'
    act(() => {
      fire('disconnect', undefined)
      fire('connect', undefined)
      fire('disconnect', undefined)
      fire('connect', undefined)
    })
    await advance(1300)
    expect(reloaded).toHaveBeenCalledTimes(1)
    expect(requests).toEqual(['/api/v1/devices/a', '/api/v1/devices/a'])
    expect(single.result.current.error).toBeNull()
    unsubscribe()
    single.unmount()
  })

  it('does not break tracker reload if a listener throws', async() => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const badListener = vi.fn(() => {
      throw new Error('Listener failure')
    })
    const goodListener = vi.fn()
    const unsub1 = onTrackersReloaded(badListener)
    const unsub2 = onTrackersReloaded(goodListener)

    const ok = await reloadTrackers()
    expect(ok).toBe(true)
    expect(badListener).toHaveBeenCalled()
    expect(goodListener).toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalled()

    unsub1()
    unsub2()
    consoleError.mockRestore()
  })

  it('surfaces the error when tracker reload attempts are exhausted', async() => {
    const single = renderHook(() => useDevice('a'))
    await advance(50)
    expect(single.result.current.device?.serial).toBe('a')
    expect(single.result.current.error).toBeNull()

    failAllLoads = true
    const ok = await reloadTrackers(true)
    expect(ok).toBe(false)
    expect(single.result.current.error).toBeInstanceOf(Error)
    single.unmount()
  })

  it('waits for the final error when a tracker opens during a disconnect and all retries fail', async() => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    act(() => fire('disconnect', undefined))
    const single = renderHook(() => useDevice('a'))
    failAllLoads = true
    act(() => fire('connect', undefined))
    await advance(50)
    expect(single.result.current).toEqual({device: undefined, loading: true, error: null})

    // 10 attempts, each up to 1200ms
    for (let i = 0; i < 11; i++) {
      await advance(1300)
    }

    expect(single.result.current.loading).toBe(false)
    expect(single.result.current.error).toEqual(new Error('500 Server Error'))
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('Exhausted all retries attempting to reload device trackers')
    )
    consoleWarn.mockRestore()
    single.unmount()
  })
})

describe('devices kept for someone else', () => {
  beforeEach(() => {
    // Date too, since the claim expiry is compared with the wall clock
    vi.useFakeTimers()
    requests.length = 0
    failNextLoad = false
    failAllLoads = false
  })

  afterEach(async() => {
    await advance(releaseGracePeriod)
    vi.useRealTimers()
  })

  it('turns available on its own when the claim expires', async() => {
    const view = renderHook(() => useDevices())
    await advance(50)
    act(() => fire('device.change', {important: true, data: {serial: 'a', present: true
      , ready: true, status: 3, claimed: true, claimExpiresAt: Date.now() + 2000
      , claimedByYou: false}}))
    await advance(20)
    const kept = view.result.current.devices.find((device) => device.serial === 'a')!
    expect(kept.state).toBe('busy')
    expect(kept.usable).toBe(false)

    await advance(2100)
    const freed = view.result.current.devices.find((device) => device.serial === 'a')!
    expect(freed.state).toBe('available')
    expect(freed.usable).toBe(true)
    view.unmount()
  })

  it('reports the end of a claim for this user', async() => {
    const view = renderHook(() => useDevices())
    await advance(50)
    act(() => fire('device.change', {important: true, data: {serial: 'a', present: true, ready: false
      , status: 4, owner: null, claimed: true, claimExpiresAt: Date.now() + 2000, claimedByYou: true}}))
    await advance(20)
    const kept = view.result.current.devices
    await advance(2100)
    expect(view.result.current.devices).not.toBe(kept)
    view.unmount()
  })
})
