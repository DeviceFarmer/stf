import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes, useLocation, useNavigate} from 'react-router'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Device} from '@/core/devices/types'
import {AuthProviders} from '@/ui/AuthProviders'
import {appState} from '@/core/app-state'
import {enhanceDevice} from '@/core/devices/enhance'
import type {Control} from '@/core/control'

const state = vi.hoisted(() => ({
  device: undefined as Device | undefined, invite: vi.fn(), kick: vi.fn(), notify: vi.fn(), standalone: false
  , release: vi.fn(), confirm: vi.fn(), report: vi.fn()
  , user: {email: 'viewer@example.test', privilege: 'user'}
  , listeners: new Set<() => void>()
  , reloadListeners: new Set<() => void>()
  , connected: true, socketListeners: new Set<() => void>()
  , connectionId: 0, basicMode: true, mountCount: 0
  , lastJoined: undefined as Device | undefined
}))
vi.mock('@/core/devices/store', async() => {
  const {useSyncExternalStore} = await import('react')
  return {useDevice: () => ({device: useSyncExternalStore(
    listener => {
      state.listeners.add(listener)
      return () => {
        state.listeners.delete(listener)
      }
    }
    , () => state.device
  ), loading: false})
    , getTrackerConnectionId: () => state.connectionId
    , useUserDevices: () => ({devices: []})
    , onTrackersReloaded: (listener: () => void) => {
      state.reloadListeners.add(listener)
      return () => {
        state.reloadListeners.delete(listener)
      }
    }
  }
})
vi.mock('@/core/devices/adb-tunnels', () => ({canStopAdbTunnel: () => false
  , matchesAdbReservation: () => false, useActiveAdbTunnels: () => new Map()}))
vi.mock('@/core/socket', async() => {
  const {useSyncExternalStore} = await import('react')
  return {useSocketConnected: () => useSyncExternalStore(
    listener => {
      state.socketListeners.add(listener)
      return () => {
        state.socketListeners.delete(listener)
      }
    }
    , () => state.connected
  )}
})
vi.mock('@/core/group', () => ({inviteDevice: state.invite, kickDevice: state.kick, releaseDevice: state.release}))
vi.mock('@/core/user', () => ({currentUser: state.user}))
vi.mock('@/ui/modals', () => ({openConfirm: state.confirm}))
vi.mock('../device-list/standalone-session', () => ({reportStandaloneSession: state.report}))
vi.mock('@/core/settings', () => ({setSetting: vi.fn(), useSetting: () => ['dashboard', vi.fn()]}))
vi.mock('@/ui/modes', () => ({
  get basicMode() {
    return state.basicMode
  }
  , useStandalone: () => state.standalone
}))
vi.mock('@/ui/page-title', () => ({usePageTitle: vi.fn()}))
vi.mock('@/ui/notify', () => ({notifyFailure: state.notify}))
vi.mock('@/core/control', () => ({createControl: (joined: Device, _channel: string, readOnly: () => boolean) => {
  state.lastJoined = joined
  return {
    get readOnly() {
      return readOnly()
    }
  }
}}))
vi.mock('./panes/info/InfoPane', () => ({default: () => null}))
vi.mock('./device-control/DeviceControlPanel', async() => {
  const {useEffect} = await import('react')
  function MockDeviceControlPanel({control}: {control: Control}) {
    useEffect(() => {
      state.mountCount += 1
    }, [])
    return <button data-testid='home' disabled={control.readOnly}>Home</button>
  }
  return {default: MockDeviceControlPanel}
})
import ControlPage, {panesFor} from './ControlPage'

function phone(overrides: Partial<Device> = {}): Device {
  return enhanceDevice({serial: 'phone', channel: 'device-channel', present: true, status: 3
    , ready: true, platform: 'Android', usage: 'automation', owner: {email: 'runner@example.test'}
    , group: {id: 'shared', name: 'shared', owner: {email: 'admin@example.test'}}, ...overrides} as Device)
}

const appUser = appState.user

function Location() {
  const location = useLocation()
  const navigate = useNavigate()
  return <>
    <output data-testid='location'>{location.pathname}{location.search}</output>
    <button data-testid='watch-same-device' onClick={() => navigate('/control/phone?mode=watch')}>Watch again</button>
    <button data-testid='other-device' onClick={() => navigate('/control/other?mode=watch&standalone')}>
      Open another device
    </button>
  </>
}

describe.each(['Android', 'iOS'])('%s automation viewing session', (platform) => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
    })
    state.invite.mockReset().mockResolvedValue(undefined)
    state.kick.mockReset().mockResolvedValue(undefined)
    state.notify.mockReset()
    state.standalone = false
    state.basicMode = true
    state.connected = true
    appState.user = state.user as typeof appState.user
    state.user.privilege = 'user'
    state.release.mockReset().mockResolvedValue(undefined)
    state.confirm.mockReset().mockResolvedValue(true)
    state.report.mockReset()
    state.connectionId = 0
    state.mountCount = 0
    state.device = phone({platform})
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(async() => {
    appState.user = appUser
    vi.useRealTimers()
    await act(async() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
  async function render(path = '/control/phone') {
    await act(async() => {
      root.render(<AuthProviders><MemoryRouter initialEntries={[path]}>
        <Location />
        <Routes>
          <Route path='/' element={null} />
          <Route path='/control/:serial' element={<ControlPage />} />
          <Route path='/c/:serial' element={<ControlPage />} />
        </Routes>
      </MemoryRouter></AuthProviders>)
    })
  }
  function location() {
    return host.querySelector('[data-testid="location"]')!.textContent!
  }
  function home() {
    return host.querySelector<HTMLButtonElement>('[data-testid="home"]')!
  }
  function useButton() {
    return Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Use')!
  }
  async function reload() {
    const path = location()
    await act(async() => root.unmount())
    root = createRoot(host)
    await render(path)
  }
  async function setConnected(connected: boolean) {
    await act(async() => {
      state.connected = connected
      state.socketListeners.forEach(listener => listener())
    })
  }
  it('bounds a dragged split by the full toolbar and keeps the tabs reachable on narrow screens', async() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    state.basicMode = false
    await render()
    const divider = host.querySelector<HTMLElement>('[role="separator"]')!
    const screen = divider.previousElementSibling as HTMLElement
    const tabs = divider.nextElementSibling!
    expect(getComputedStyle(screen).minWidth).toBe('max-content')
    expect(getComputedStyle(screen).flexShrink).toBe('1')
    expect(getComputedStyle(tabs).flexShrink).toBe('0')
    expect(getComputedStyle(divider.parentElement!).overflowX).toBe('auto')

    // jsdom has no layout engine. Exercise the pointer coordinates independently of the CSS bounds.
    vi.spyOn(screen, 'getBoundingClientRect').mockReturnValue(new DOMRect(-80, 0, 620, 800))
    divider.setPointerCapture = vi.fn()
    divider.hasPointerCapture = vi.fn().mockReturnValue(true)
    const drag = (clientX: number) => act(() => {
      divider.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, pointerId: 1, clientX}))
    })
    await act(() => {
      divider.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, pointerId: 1, clientX: 540}))
    })
    expect(divider.setPointerCapture).toHaveBeenCalledWith(1)
    await drag(560)
    expect(screen.style.flexBasis).toBe('640px')
    await drag(10)
    expect(getComputedStyle(screen).minWidth).toBe('max-content')
    divider.hasPointerCapture = vi.fn().mockReturnValue(false)
    const released = screen.style.flexBasis
    await drag(700)
    expect(screen.style.flexBasis).toBe(released)
  })
  it('shows the Logs pane for iOS only when the iPhone streams logs', () => {
    const ids = (device: Device) => panesFor(device).map(pane => pane.id)
    expect(ids(phone({platform})).includes('logs')).toBe(platform === 'Android')
    expect(ids(phone({platform, ios: {logs: true} as NonNullable<Device['ios']>}))).toContain('logs')
  })
  it('shows the Inspector pane for iOS only when the backend can read the UI hierarchy', () => {
    const ids = (device: Device) => panesFor(device).map(pane => pane.id)
    expect(ids(phone({platform})).includes('inspector')).toBe(platform === 'Android')
    expect(ids(phone({platform, ios: {inspectable: true} as NonNullable<Device['ios']>})))
      .toContain('inspector')
  })
  it('opens automation without an invite and only leaves watch mode after a successful Use', async() => {
    await render()
    expect(location()).toBe('/control/phone?mode=watch')
    expect(host.textContent).toContain('Automated')
    expect(home().disabled).toBe(true)
    expect(state.invite).not.toHaveBeenCalled()
    state.device = phone({platform, owner: null})
    await render()
    expect(host.textContent).toContain('Automation finished')
    expect(state.invite).not.toHaveBeenCalled()
    let accept!: () => void
    state.invite.mockImplementationOnce(() => new Promise<void>(resolve => {
      accept = resolve
    }))
    await act(async() => useButton().click())
    expect(state.invite).toHaveBeenCalledTimes(1)
    expect(location()).toBe('/control/phone?mode=watch')
    expect(home().disabled).toBe(true)
    await act(async() => accept())
    expect(location()).toBe('/control/phone')
    state.device = phone({platform, owner: {email: 'viewer@example.test'}, usage: null, using: true})
    await render()
    expect(home().disabled).toBe(false)
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it.each(['before', 'after'])(
    'enables controls when ownership arrives %s the Use reply while navigation is delayed'
    , async(order) => {
      state.device = phone({platform, owner: null, usage: null})
      let accept!: () => void
      state.invite.mockImplementationOnce(() => new Promise<void>(resolve => {
        accept = resolve
      }))
      const router = createMemoryRouter([{path: '*', element: <>
        <Location />
        <Routes><Route path='/control/:serial' element={<ControlPage />} /></Routes>
      </>}], {initialEntries: ['/control/phone?mode=watch&standalone']})
      const blockUseNavigation = ({nextLocation}: {nextLocation: {search: string}}) =>
        !new URLSearchParams(nextLocation.search).has('mode')
      router.getBlocker('handover', blockUseNavigation)
      await act(async() => root.render(<AuthProviders><RouterProvider router={router} /></AuthProviders>))
      await act(async() => useButton().click())
      const publishOwnership = async() => act(async() => {
        state.device = phone({platform, owner: {email: 'viewer@example.test'}, usage: null, using: true})
        state.listeners.forEach(listener => listener())
      })
      if (order === 'before') {
        await publishOwnership()
      }
      await act(async() => accept())
      expect(location()).toBe('/control/phone?mode=watch&standalone')
      if (order === 'after') {
        await publishOwnership()
      }
      expect(home().disabled).toBe(true)
      const blocker = router.getBlocker('handover', blockUseNavigation)
      expect(blocker.state).toBe('blocked')
      await act(async() => blocker.proceed!())
      expect(location()).toBe('/control/phone?standalone=')
      expect(home().disabled).toBe(false)
      expect(host.textContent).not.toContain('Automation finished')
      expect(state.invite).toHaveBeenCalledTimes(1)
      router.deleteBlocker('handover')
      router.dispose()
    }
  )
  it('shows a neutral watch state without acquiring a device when no test was observed', async() => {
    state.device = phone({platform, owner: null, usage: null})
    await render('/control/phone?mode=watch')
    expect(host.textContent).toContain('View only')
    expect(host.textContent).toContain('Take control to view and interact with the device.')
    expect(host.textContent).not.toContain('Automation finished')
    expect(home().disabled).toBe(true)
    expect(useButton().disabled).toBe(false)
    expect(state.invite).not.toHaveBeenCalled()
  })
  it('reports completion only after this watch session observed an actual automation', async() => {
    state.device = phone({platform, owner: null, usage: null})
    await render('/control/phone?mode=watch')
    expect(host.textContent).toContain('View only')
    state.device = phone({platform})
    await render()
    expect(host.textContent).toContain('Automated')
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(host.textContent).toContain('Automation finished')
    expect(host.textContent).toContain('The test has finished. Take control to interact with the device.')
    expect(home().disabled).toBe(true)
    expect(state.invite).not.toHaveBeenCalled()
  })
  it('preserves watch intent when reloaded after automation ends', async() => {
    await render('/control/phone?mode=watch')
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(host.textContent).toContain('Automation finished')
    await reload()
    expect(location()).toBe('/control/phone?mode=watch')
    expect(host.textContent).toContain('View only')
    expect(host.textContent).not.toContain('Automation finished')
    expect(home().disabled).toBe(true)
    expect(state.invite).not.toHaveBeenCalled()
  })
  it('retains watch mode and allows retry when explicit Use is rejected by a new reservation', async() => {
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockRejectedValueOnce(new Error('Device is not usable'))
    await render('/control/phone?mode=watch&standalone')
    await act(async() => useButton().click())
    expect(location()).toBe('/control/phone?mode=watch&standalone')
    expect(state.notify).toHaveBeenCalledOnce()
    expect(host.textContent).toContain('View only')
    expect(host.textContent).not.toContain('Automation finished')
    expect(home().disabled).toBe(true)
    state.device = phone({platform, owner: {email: 'next-runner@example.test'}})
    await render()
    expect(host.textContent).toContain('Automated')
    expect(useButton()).toBeUndefined()
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it('keeps watching when a new automation arrives before a late Use acknowledgement', async() => {
    state.device = phone({platform, owner: null, usage: null})
    let accept!: () => void
    state.invite.mockImplementationOnce(() => new Promise<void>(resolve => {
      accept = resolve
    }))
    await render('/control/phone?mode=watch')
    await act(async() => useButton().click())
    state.device = phone({platform, owner: {email: 'next-runner@example.test'}})
    await render()
    await act(async() => accept())
    expect(location()).toBe('/control/phone?mode=watch')
    expect(host.textContent).toContain('Automated')
    expect(home().disabled).toBe(true)
    expect(state.invite).toHaveBeenCalledTimes(1)
    await reload()
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it('ignores a previous session Use acknowledgement after switching to another watch device', async() => {
    await render('/control/phone?mode=watch')
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(host.textContent).toContain('Automation finished')
    let accept!: () => void
    state.invite.mockImplementationOnce(() => new Promise<void>(resolve => {
      accept = resolve
    }))
    await render('/control/phone?mode=watch')
    await act(async() => useButton().click())
    state.device = phone({serial: 'other', platform, owner: null, usage: null})
    await act(async() => host.querySelector<HTMLButtonElement>('[data-testid="other-device"]')!.click())
    expect(location()).toBe('/control/other?mode=watch&standalone')
    await act(async() => accept())
    expect(location()).toBe('/control/other?mode=watch&standalone')
    expect(host.textContent).toContain('View only')
    expect(host.textContent).not.toContain('Automation finished')
    expect(home().disabled).toBe(true)
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it('preserves unrelated query parameters after explicit Use', async() => {
    state.device = phone({platform, owner: null, usage: null})
    await render('/control/phone?mode=watch&standalone')
    await act(async() => useButton().click())
    expect(location()).toBe('/control/phone?standalone=')
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it.each(['/control/phone', '/c/phone?standalone'])(
    'waits for the first socket connection and invites once on %s', async(path) => {
      vi.useFakeTimers()
      state.standalone = path.includes('standalone')
      state.connected = false
      state.device = phone({platform, owner: null, usage: null})
      let accept!: () => void
      state.invite.mockReturnValueOnce(new Promise<void>(resolve => {
        accept = resolve
      }))
      await render(path)
      await act(async() => {
        vi.advanceTimersByTime(19999)
      })
      expect(host.textContent).toContain('Preparing')
      expect(state.invite).not.toHaveBeenCalled()
      state.device = {...state.device, channel: 'current-channel'}
      await setConnected(true)
      expect(state.invite).toHaveBeenCalledExactlyOnceWith(state.device, expect.any(AbortSignal))
      await setConnected(false)
      await setConnected(true)
      await act(async() => accept())
      expect(state.invite).toHaveBeenCalledOnce()
      expect(location()).toBe(path)
      expect(home()).not.toBeNull()
    }
  )
  it.each(['watch-same-device', 'other-device'])('cancels the initial socket wait on %s', async(destination) => {
    vi.useFakeTimers()
    state.connected = false
    state.device = phone({platform, owner: null, usage: null})
    await render()
    await act(async() => host.querySelector<HTMLButtonElement>(`[data-testid="${destination}"]`)!.click())
    await setConnected(true)
    await act(async() => {
      vi.advanceTimersByTime(20000)
    })
    expect(host.textContent).toContain('View only')
    expect(state.invite).not.toHaveBeenCalled()
    expect(state.notify).not.toHaveBeenCalled()
  })
  it('cancels the initial invite if the page switches to Watch before the reply', async() => {
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockReturnValueOnce(new Promise(() => {}))
    await render()
    const signal = state.invite.mock.calls[0]![1] as AbortSignal
    expect(signal.aborted).toBe(false)
    await act(async() => host.querySelector<HTMLButtonElement>('[data-testid="watch-same-device"]')!.click())
    expect(signal.aborted).toBe(true)
    expect(host.textContent).toContain('View only')
  })
  it.each(['timer', 'late connect'])(
    'stops waiting if the first socket connection times out (%s)', async(event) => {
      vi.useFakeTimers()
      state.connected = false
      state.device = phone({platform, owner: null, usage: null})
      await render()
      if (event === 'timer') {
        await act(async() => {
          vi.advanceTimersByTime(20000)
        })
      }
      else {
        // A suspended page can receive connect before the overdue timer runs.
        vi.setSystemTime(Date.now() + 20000)
        await setConnected(true)
      }
      expect(location()).toBe('/')
      expect(state.notify).toHaveBeenCalledExactlyOnceWith(new Error('Device was disconnected'), 'Error')
      await setConnected(true)
      expect(state.invite).not.toHaveBeenCalled()
    }
  )
  it('keeps the legacy manual URL and one invite pending while ownership arrives before its reply', async() => {
    let accept!: () => void
    state.invite.mockImplementationOnce(() => new Promise<void>(resolve => {
      accept = resolve
    }))
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(state.invite).toHaveBeenCalledTimes(1)
    state.device = phone({platform, owner: {email: 'viewer@example.test'}, usage: null, using: true})
    await render()
    expect(state.invite).toHaveBeenCalledTimes(1)
    await act(async() => accept())
    expect(home().disabled).toBe(false)
    expect(location()).toBe('/control/phone')
  })
  it('does not steal the device when another automation starts immediately after release', async() => {
    await render('/control/phone?mode=watch')
    state.device = phone({platform, owner: null, usage: null})
    await render()
    state.device = phone({platform, owner: {email: 'next-runner@example.test'}})
    await render()
    await reload()
    expect(host.textContent).toContain('Automated')
    expect(state.invite).not.toHaveBeenCalled()
    expect(home().disabled).toBe(true)
  })
  it('reports only the popup acknowledged reservation to its opener', async() => {
    state.standalone = true
    await render('/control/phone?standalone&mode=watch')
    expect(state.report).toHaveBeenLastCalledWith(state.device, false)
    state.device = phone({platform, owner: null, usage: null})
    await render()
    const acquired = phone({platform, owner: {email: state.user.email, reservationId: 'this-popup'}
      , usage: null, using: true})
    state.invite.mockResolvedValueOnce(acquired)
    await act(async() => useButton().click())
    expect(state.report).toHaveBeenLastCalledWith(expect.objectContaining({
      owner: {email: state.user.email, reservationId: 'this-popup'}
    }), true)
    state.device = acquired
    await render()
    expect(state.report).toHaveBeenLastCalledWith(state.device, true)
    // Its worker restarts
    state.device = {...acquired, status: 4, using: false}
    await render()
    expect(state.report).toHaveBeenLastCalledWith(state.device, true)
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(state.report).toHaveBeenLastCalledWith(state.device, false)
    window.dispatchEvent(new Event('beforeunload'))
    expect(state.kick).not.toHaveBeenCalled()
    // The same user acquiring another reservation in another tab must not
    // become this popup's cleanup responsibility, even without a free update.
    state.device = phone({platform, owner: {email: state.user.email, reservationId: 'another-tab'}
      , usage: null, using: true})
    await render()
    expect(state.report).toHaveBeenLastCalledWith(state.device, false)
    state.device = phone({platform})
    await render()
    expect(state.report).toHaveBeenLastCalledWith(state.device, false)
  })
  it.each(['user', 'admin'])('leaves explicit watch mode for existing manual access without another invite (%s)', async(privilege) => {
    state.user.privilege = privilege
    state.device = phone({platform, owner: {email: privilege === 'admin' ? 'another@example.test' : state.user.email}
      , usage: null, using: privilege !== 'admin', adminAccess: privilege === 'admin'})
    await render('/control/phone?mode=watch')
    expect(host.textContent).toContain('View only')
    expect(home().disabled).toBe(true)
    expect(useButton().disabled).toBe(false)
    expect(state.invite).not.toHaveBeenCalled()
    await act(async() => useButton().click())
    expect(location()).toBe('/control/phone')
    expect(home().disabled).toBe(false)
    expect(state.invite).not.toHaveBeenCalled()
  })
  // Busy for an administrator, since someone else holds it, but still theirs to control
  it('lets an administrator control another user\'s device without taking it', async() => {
    state.user.privilege = 'admin'
    state.device = phone({platform, owner: {email: 'another@example.test', reservationId: 'r-other'}
      , usage: null, using: false, adminAccess: true})
    expect(state.device.state).toBe('busy')
    await render('/control/phone')
    expect(location()).toBe('/control/phone')
    expect(host.textContent).not.toContain('View only')
    expect(home().disabled).toBe(false)
    expect(state.invite).not.toHaveBeenCalled()
    expect(state.kick).not.toHaveBeenCalled()
  })
  it('loses an administrator\'s session when the owner releases the device', async() => {
    state.user.privilege = 'admin'
    state.device = phone({platform, owner: {email: 'another@example.test', reservationId: 'r-other'}
      , usage: null, using: false, adminAccess: true})
    await render('/control/phone')
    expect(home().disabled).toBe(false)
    state.device = phone({platform, owner: null, usage: null, likelyLeaveReason: 'ungroup_request'})
    await render()
    expect(home().disabled).toBe(true)
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(state.invite).not.toHaveBeenCalled()
  })
  function othersDevice(overrides: Partial<Device> = {}) {
    return phone({platform, owner: {email: 'another@example.test', reservationId: 'r-other'}
      , usage: null, using: false, adminAccess: true, ...overrides})
  }
  // The administrator never held the device, so recovering the session must not claim it
  it('rebinds an administrator\'s session after a websocket reconnect without an invite', async() => {
    state.user.privilege = 'admin'
    state.device = othersDevice()
    await render('/control/phone')
    const mounts = state.mountCount
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    state.device = othersDevice()
    await render()
    expect(state.mountCount).toBeGreaterThan(mounts)
    expect(home().disabled).toBe(false)
    expect(state.invite).not.toHaveBeenCalled()

    // The owner releases it afterwards: the session ends, and the free device is not claimed
    state.device = phone({platform, owner: null, usage: null, likelyLeaveReason: 'ungroup_request'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(state.invite).not.toHaveBeenCalled()
  })
  it('does not claim a device its owner released while the administrator was reconnecting', async() => {
    state.user.privilege = 'admin'
    state.device = othersDevice()
    await render('/control/phone')
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    state.device = phone({platform, owner: null, usage: null})
    await render()
    // Any later update of the free device, such as telemetry
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(state.invite).not.toHaveBeenCalled()
    expect(home().disabled).toBe(true)
  })
  function retryButton() {
    return Array.from(document.body.querySelectorAll('button'))
      .find(button => button.textContent === 'Try to reconnect')!
  }
  // A lost admin session ends; only a click continues it, here once the device is back
  it('keeps an administrator\'s session lost after a reboot until Try to reconnect', async() => {
    state.user.privilege = 'admin'
    state.device = othersDevice()
    await render('/control/phone')
    state.device = othersDevice({present: false, ready: false, owner: null
      , likelyLeaveReason: 'device_absent'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    state.device = othersDevice({channel: 'new-device-channel'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(home().disabled).toBe(true)
    expect(state.lastJoined?.channel).toBe('device-channel')
    const mounts = state.mountCount
    expect(retryButton().disabled).toBe(false)
    await act(async() => retryButton().click())
    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(state.mountCount).toBeGreaterThan(mounts)
    expect(state.lastJoined?.channel).toBe('new-device-channel')
    expect(home().disabled).toBe(false)
    expect(state.invite).not.toHaveBeenCalled()
  })
  // Finding: an ended admin session must not come back to life on Bob's device
  it.each(['new-device-channel', 'device-channel'])(
    'keeps an ended admin session lost when someone else takes the device (channel %s)', async(channel) => {
      state.user.privilege = 'admin'
      state.device = othersDevice()
      await render('/control/phone')
      state.device = phone({platform, owner: null, usage: null, likelyLeaveReason: 'ungroup_request'})
      await render()
      expect(document.body.textContent).toContain('Device was disconnected')
      state.device = othersDevice({channel, owner: {email: 'bob@example.test', reservationId: 'r-bob'}})
      await render()
      await act(async() => {
        state.reloadListeners.forEach((listener) => listener())
      })
      await render()
      expect(document.body.textContent).toContain('Device was disconnected')
      expect(home().disabled).toBe(true)
      expect(state.lastJoined?.channel).toBe('device-channel')
      expect(state.invite).not.toHaveBeenCalled()
    })
  // A worker restart coalesced in a background tab shows no Disconnected state in between
  it('rebinds an administrator\'s session to a new worker channel without a disconnect', async() => {
    state.user.privilege = 'admin'
    state.device = othersDevice()
    await render('/control/phone')
    const mounts = state.mountCount
    state.device = othersDevice({channel: 'new-device-channel'})
    await render()
    expect(state.mountCount).toBeGreaterThan(mounts)
    expect(state.lastJoined?.channel).toBe('new-device-channel')
    expect(home().disabled).toBe(false)
    expect(state.invite).not.toHaveBeenCalled()
  })
  async function holdOwnDevice() {
    state.user.privilege = 'admin'
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null
      , using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()
    expect(home().disabled).toBe(false)
    expect(state.invite).toHaveBeenCalledTimes(1)
  }
  // The administrator's own reservation ends while the websocket is down and Bob takes the device
  it('treats an administrator\'s own device taken over during a reconnect as lost', async() => {
    await holdOwnDevice()
    // What the trackers load once the websocket is back
    state.device = othersDevice({owner: {email: 'bob@example.test', reservationId: 'r-bob'}
      , likelyLeaveReason: 'owner_change'})
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(home().disabled).toBe(true)
    const invites = state.invite.mock.calls.length
    expect(invites).toBe(1)
    // Bob lets go of it later: nobody asked for it back
    state.device = phone({platform, owner: null, usage: null})
    await render()
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(state.invite).toHaveBeenCalledTimes(invites)
  })
  it('lets an administrator who lost their own device control it as an administrator on request', async() => {
    await holdOwnDevice()
    state.device = othersDevice({owner: {email: 'bob@example.test', reservationId: 'r-bob'}
      , likelyLeaveReason: 'owner_change'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(home().disabled).toBe(true)
    const retry = Array.from(document.body.querySelectorAll('button'))
      .find(button => button.textContent === 'Try to reconnect')!
    expect(retry.disabled).toBe(false)
    await act(async() => retry.click())
    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(home().disabled).toBe(false)
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  // An ended admin session goes on only on a click, even when a reboot ended it
  it('does not claim a free device after a lost admin session and a websocket reconnect', async() => {
    state.user.privilege = 'admin'
    state.device = othersDevice()
    await render('/control/phone')
    state.device = othersDevice({present: false, ready: false, owner: null
      , likelyLeaveReason: 'device_absent'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    state.device = phone({platform, channel: 'new-device-channel', owner: null, usage: null})
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    await render()
    state.device = phone({platform, channel: 'new-device-channel', owner: null, usage: null})
    await render()
    expect(state.invite).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(home().disabled).toBe(true)
  })
  // The owner changing under an admin session ends it: no write access to the new owner's session
  it('makes an admin session read-only as soon as the owner changes', async() => {
    state.user.privilege = 'admin'
    state.device = othersDevice()
    await render('/control/phone')
    expect(home().disabled).toBe(false)
    state.device = othersDevice({owner: {email: 'bob@example.test', reservationId: 'r-bob'}})
    await render()
    expect(home().disabled).toBe(true)
    expect(document.body.textContent).toContain('Device was disconnected')
  })
  // Dismissing the dialog does not forget that the device went to someone else
  it('does not take back a device lost to someone else after the lost dialog is dismissed', async() => {
    await holdAsUser()
    // Lost because the device went away, which alone would still allow taking it back
    state.device = phone({platform, present: false, ready: false, owner: null, usage: null
      , likelyLeaveReason: 'device_absent'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    const close = document.body.querySelector<HTMLButtonElement>('.mantine-Modal-close')!
    await act(async() => close.click())
    expect(document.body.textContent).not.toContain('Device was disconnected')
    state.device = phone({platform, owner: {email: 'carol@example.test', reservationId: 'r-carol'}
      , usage: null})
    await render()
    state.device = phone({platform, owner: null, usage: null})
    await render()
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    await render()
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  // Opened as admin control, then taken by the administrator from another tab or the API
  it('recovers a device the administrator took themselves on Try to reconnect', async() => {
    state.user.privilege = 'admin'
    state.device = othersDevice()
    await render('/control/phone')
    state.device = phone({platform, owner: null, usage: null, likelyLeaveReason: 'ungroup_request'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    state.device = phone({platform, owner: {email: state.user.email, reservationId: 'r-mine'}
      , usage: null, using: true})
    await render()
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    await render()
    // Lost stays lost until a click, even for a device the administrator now holds
    expect(state.invite).not.toHaveBeenCalled()
    const mounts = state.mountCount
    await act(async() => retryButton().click())
    // An invite of a device one already holds only confirms it
    expect(state.invite).toHaveBeenCalledTimes(1)
    expect(state.mountCount).toBeGreaterThan(mounts)
    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(home().disabled).toBe(false)
  })
  async function holdAsUser() {
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null
      , using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()
    expect(home().disabled).toBe(false)
    expect(state.invite).toHaveBeenCalledTimes(1)
    return owned
  }
  function reconnectSocket() {
    state.connectionId++
    state.reloadListeners.forEach(listener => listener())
  }
  function delayInvite() {
    let accept!: (device: Device) => void
    let refuse!: () => void
    state.invite.mockReturnValueOnce(new Promise<Device>((resolve, reject) => {
      accept = resolve
      refuse = () => reject(new Error('Device is not responding'))
    }))
    return {accept, refuse}
  }
  it('sends one recovery invite when a reboot and a socket reload coincide', async() => {
    const restored = {...await holdAsUser(), channel: 'next-channel'}
    state.invite.mockRejectedValueOnce(new Error('Device is not responding'))
    await act(async() => {
      state.device = restored
      state.listeners.forEach(listener => listener())
      reconnectSocket()
    })
    expect(state.invite).toHaveBeenCalledTimes(2)
    state.device = {...restored}
    await render()
    expect(state.invite).toHaveBeenCalledTimes(2)
    state.invite.mockResolvedValueOnce(restored)
    await act(async() => reconnectSocket())
    expect(state.invite).toHaveBeenCalledTimes(3)
    expect(state.lastJoined?.channel).toBe(restored.channel)
  })
  it.each(['success', 'failure', 'still pending'])(
    'shares recovery when the phone reloads before the list (%s)', async(result) => {
      await lose(owned({present: false, ready: false, owner: null}))
      const attempt = delayInvite()
      state.connectionId++
      state.device = owned({owner: {email: state.user.email, reservationId: 'r2'}})
      await render()
      expect(state.invite).toHaveBeenCalledTimes(2)
      if (result === 'success') {
        await act(async() => attempt.accept(state.device!))
      }
      else if (result === 'failure') {
        await act(async() => attempt.refuse())
      }
      await act(async() => state.reloadListeners.forEach(listener => listener()))
      if (result === 'still pending') {
        await act(async() => attempt.refuse())
      }
      expect(state.invite).toHaveBeenCalledTimes(2)
    }
  )
  it('offers a manual retry for a failed recovery while the original reservation remains live', async() => {
    const original = await holdAsUser()
    state.invite.mockRejectedValueOnce(new Error('Device is not responding'))
    await act(async() => reconnectSocket())
    state.device = {...original}
    await render()
    expect(state.invite).toHaveBeenCalledTimes(2)
    expect(retryButton().disabled).toBe(false)
    state.invite.mockResolvedValueOnce(original)
    await act(async() => retryButton().click())
    expect(state.invite).toHaveBeenCalledTimes(3)
    expect(retryButton()).toBeUndefined()
  })
  it.each(['refusal first', 'ownership first'])(
    'recovers once when a refused invite of a free device is followed by a new reservation (%s)', async(order) => {
      await lose(owned({ready: false, owner: null}))
      await act(async() => reconnectSocket())
      const attempt = delayInvite()
      state.device = phone({platform, usage: null, owner: null})
      await render()
      if (order === 'refusal first') {
        await act(async() => attempt.refuse())
      }
      state.device = {...state.device, battery: {level: 75} as NonNullable<Device['battery']>}
      await render()
      expect(state.invite).toHaveBeenCalledTimes(2)
      state.device = owned({owner: {email: state.user.email, reservationId: 'r2'}})
      state.invite.mockResolvedValueOnce(state.device)
      await render()
      if (order === 'ownership first') {
        expect(state.invite).toHaveBeenCalledTimes(2)
        await act(async() => attempt.refuse())
      }
      expect(state.invite).toHaveBeenCalledTimes(3)
      expect(state.lastJoined?.owner?.reservationId).toBe('r2')
      expect(retryButton()).toBeUndefined()
      expect(home().disabled).toBe(false)
      state.device = owned({ready: false, owner: null})
      await render()
      state.device = owned({owner: {email: state.user.email, reservationId: 'r3'}})
      state.invite.mockResolvedValueOnce(state.device)
      await render()
      expect(state.invite).toHaveBeenCalledTimes(4)
      expect(state.lastJoined?.owner?.reservationId).toBe('r3')
    }
  )
  it('does not repeat a refusal for the restored reservation on telemetry or a duplicate reload', async() => {
    await lose(owned({ready: false, owner: null}))
    await act(async() => reconnectSocket())
    state.invite.mockRejectedValue(new Error('Device is not responding'))
    state.device = phone({platform, usage: null, owner: null})
    await render()
    state.device = owned({owner: {email: state.user.email, reservationId: 'r2'}})
    await render()
    expect(state.invite).toHaveBeenCalledTimes(3)
    state.device = {...state.device, battery: {level: 75} as NonNullable<Device['battery']>}
    await render()
    await act(async() => state.reloadListeners.forEach(listener => listener()))
    expect(state.invite).toHaveBeenCalledTimes(3)
    expect(retryButton().disabled).toBe(false)
  })
  it('recovers on a new socket without waiting for a lost reply from the old one', async() => {
    const original = await holdAsUser()
    const old = delayInvite()
    await act(async() => reconnectSocket())
    const latest = delayInvite()
    await act(async() => reconnectSocket())
    expect(state.invite).toHaveBeenCalledTimes(3)
    const mounts = state.mountCount
    await act(async() => old.accept(original))
    expect(state.mountCount).toBe(mounts)
    await act(async() => latest.accept(original))
    expect(state.mountCount).toBe(mounts + 1)
  })
  it('cancels the previous recovery on every new connection and on leaving the page', async() => {
    await holdAsUser()
    const signals: AbortSignal[] = []
    state.invite.mockImplementation((_target: Device, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise(() => {})
    })
    for (let i = 0; i < 4; i++) {
      await act(async() => reconnectSocket())
      expect(signals.filter(signal => !signal.aborted)).toHaveLength(1)
    }
    await act(async() => root.render(null))
    expect(signals).toHaveLength(4)
    expect(signals.every(signal => signal.aborted)).toBe(true)
  })
  it('retries once after a second outage interrupts a restore of the same reservation', async() => {
    const original = await holdAsUser()
    const mounts = state.mountCount
    const old = delayInvite()
    for (let i = 0; i < 2; i++) {
      state.device = owned({status: 4, likelyLeaveReason: 'status_change'})
      await render()
      if (i === 1) {
        state.invite.mockResolvedValueOnce(original)
      }
      state.device = owned({likelyLeaveReason: 'status_change'})
      await render()
    }
    await act(async() => old.accept(original))
    expect(state.invite).toHaveBeenCalledTimes(3)
    expect(state.mountCount).toBe(mounts + 1)
    expect(retryButton()).toBeUndefined()
  })
  it.each(['socket first', 'device first', 'reply first'])(
    'continues an interrupted recovery when a new worker returns free (%s)', async(order) => {
      if (order === 'device first') {
        await lose(owned({present: false, ready: false, owner: null}))
      }
      else {
        await holdAsUser()
      }
      const old = delayInvite()
      if (order === 'device first') {
        state.connectionId++
        state.device = owned()
        await render()
        await act(async() => state.reloadListeners.forEach(listener => listener()))
      }
      else {
        await act(async() => reconnectSocket())
      }
      if (order === 'reply first') {
        await act(async() => old.accept(owned({owner: {email: state.user.email, reservationId: 'r2'}})))
      }
      state.device = owned({ready: false, owner: null})
      await render()
      await act(async() => old.refuse())
      const restored = owned({channel: 'new-channel', owner: {email: state.user.email, reservationId: 'r3'}})
      state.invite.mockResolvedValueOnce(restored)
      state.device = phone({platform, usage: null, channel: 'new-channel', owner: null})
      await render()
      expect(state.invite).toHaveBeenCalledTimes(3)
      expect(state.lastJoined?.channel).toBe(restored.channel)
      expect(retryButton()).toBeUndefined()
    })
  it.each(['ungroup_request', 'owner_change', 'automatic_timeout'])(
    'does not resume a session ended offline by %s', async(reason) => {
      await holdAsUser()
      delayInvite()
      await act(async() => reconnectSocket())
      state.device = owned({status: 4, likelyLeaveReason: 'status_change'})
      await render()
      const owner = reason === 'owner_change' ? {email: 'other@example.test', reservationId: 'r2'} : null
      state.device = owned({status: 4, owner, likelyLeaveReason: reason})
      await render()
      state.device = phone({platform, usage: null, owner: null, channel: 'new', likelyLeaveReason: 'status_change'})
      await render()
      expect(state.invite).toHaveBeenCalledTimes(2)
    })
  it('does not retake a reboot claim released while reconnecting', async() => {
    await holdAsUser()
    delayInvite()
    await act(async() => reconnectSocket())
    state.device = owned({ready: false, owner: null, ...claim})
    await render()
    state.device = owned({ready: false, owner: null, claimed: false, claimedByYou: false})
    await render()
    state.device = phone({platform, usage: null, owner: null, channel: 'new'})
    await render()
    expect(state.invite).toHaveBeenCalledTimes(2)
  })
  it('does not adopt a newer reservation on an unidentifiable reply', async() => {
    state.standalone = true
    await holdAsUser()
    const old = delayInvite()
    await act(async() => reconnectSocket())
    const next = owned({owner: {email: state.user.email, reservationId: 'other-tab'}})
    state.device = next
    await render()
    const mounts = state.mountCount
    await act(async() => old.accept(owned({owner: {email: state.user.email}})))
    expect(state.report).toHaveBeenLastCalledWith(next, false)
    expect(state.mountCount).toBe(mounts)
  })
  it('accepts a matching recovery reply when the tracker sees the next lease first', async() => {
    state.standalone = true
    await holdAsUser()
    const old = delayInvite()
    await act(async() => reconnectSocket())
    const next = owned({owner: {email: state.user.email, reservationId: 'r2'}})
    state.device = next
    await render()
    expect(state.report).toHaveBeenLastCalledWith(next, false)
    await act(async() => old.accept(next))
    expect(state.report).toHaveBeenLastCalledWith(next, true)
    expect(state.lastJoined?.owner?.reservationId).toBe('r2')
  })
  it.each(['r2', 'other-tab'])('waits for the tracker to confirm the new popup reservation (%s)', async(id) => {
    state.standalone = true
    const original = await holdAsUser()
    const next = owned({owner: {email: state.user.email, reservationId: 'r2'}})
    const mounts = state.mountCount
    state.invite.mockResolvedValueOnce(next)
    await act(async() => reconnectSocket())
    expect(state.report).toHaveBeenLastCalledWith(original, true)
    expect(state.mountCount).toBe(mounts)
    state.report.mockClear()
    state.device = owned({owner: {email: state.user.email, reservationId: id}})
    await render()
    const confirmed = id === 'r2'
    expect(state.report).toHaveBeenCalledExactlyOnceWith(state.device, confirmed)
    expect(state.mountCount).toBe(mounts + Number(confirmed))
    expect(state.invite).toHaveBeenCalledTimes(2)
  })
  it('keeps the lost session retry available when navigating back from Watch', async() => {
    const router = createMemoryRouter([{path: '/control/:serial', element: <ControlPage />}]
      , {initialEntries: ['/control/phone']})
    state.device = owned()
    state.invite.mockResolvedValueOnce(state.device)
    await act(async() => root.render(<AuthProviders><RouterProvider router={router} /></AuthProviders>))
    state.device = owned({owner: null, likelyLeaveReason: 'ungroup_request'})
    await act(async() => state.listeners.forEach(listener => listener()))
    expect(retryButton()).toBeDefined()
    await act(async() => router.navigate('/control/phone?mode=watch'))
    expect(useButton()).toBeDefined()
    expect(retryButton()).toBeUndefined()
    await act(async() => router.navigate(-1))
    expect(retryButton()).toBeDefined()
    expect(home().disabled).toBe(true)
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it('can recover again when the device goes away but keeps its reservation', async() => {
    const original = await holdAsUser()
    state.invite.mockResolvedValue(original)
    await act(async() => reconnectSocket())
    state.device = owned({ready: false})
    await render()
    state.device = original
    await render()
    expect(state.invite).toHaveBeenCalledTimes(3)
    expect(retryButton()).toBeUndefined()
  })
  it.each(['success', 'failure'])('ignores a late %s after the same user takes a new reservation', async(result) => {
    const original = await holdAsUser()
    const old = delayInvite()
    await act(async() => reconnectSocket())
    state.device = owned({owner: {email: state.user.email, reservationId: 'r2'}})
    await render()
    const mounts = state.mountCount
    await act(async() => result === 'success' ? old.accept(original) : old.refuse())
    expect(state.mountCount).toBe(mounts)
    expect(retryButton()).toBeUndefined()
    expect(state.invite).toHaveBeenCalledTimes(2)
  })
  it.each(['success', 'failure'])('ignores a late recovery %s in Watch', async(result) => {
    const original = await holdAsUser()
    const old = delayInvite()
    await act(async() => reconnectSocket())
    await act(async() => host.querySelector<HTMLButtonElement>('[data-testid="watch-same-device"]')!.click())
    const mounts = state.mountCount
    await act(async() => result === 'success' ? old.accept(original) : old.refuse())
    expect(home().disabled).toBe(true)
    expect(retryButton()).toBeUndefined()
    expect(state.mountCount).toBe(mounts)
    expect(state.notify).not.toHaveBeenCalled()
  })
  it('clears the retry dialog when entering Watch and taking control again', async() => {
    await holdAsUser()
    state.invite.mockRejectedValueOnce(new Error('Device is not responding'))
    await act(async() => reconnectSocket())
    expect(retryButton()).toBeDefined()
    await act(async() => host.querySelector<HTMLButtonElement>('[data-testid="watch-same-device"]')!.click())
    expect(retryButton()).toBeUndefined()
    await act(async() => useButton().click())
    expect(home().disabled).toBe(false)
    expect(retryButton()).toBeUndefined()
  })
  // Finding 1: `using` is false while the device is not ready, though the user still owns it
  it('takes a user\'s device back after a provider restart seen through a websocket reconnect', async() => {
    const owned = await holdAsUser()
    state.device = {...owned, ...phone({platform, owner: {email: state.user.email, reservationId: 'r1'}
      , usage: null, ready: false})}
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    await render()
    expect(state.invite).toHaveBeenCalledTimes(1)
    // The restart released the device; it comes back ready and free
    const retaken = phone({platform, owner: {email: state.user.email, reservationId: 'r2'}, usage: null
      , using: true})
    state.invite.mockResolvedValueOnce(retaken)
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(state.invite).toHaveBeenCalledTimes(2)
    state.device = retaken
    await render()
    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(home().disabled).toBe(false)
  })
  // Finding 2: a device lost to someone else is never taken back unasked
  it('does not take back a user\'s device lost to someone else after a websocket reconnect', async() => {
    await holdAsUser()
    state.device = phone({platform, owner: {email: 'bob@example.test', reservationId: 'r-bob'}
      , usage: null, likelyLeaveReason: 'owner_change'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    state.device = phone({platform, owner: null, usage: null})
    await render()
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    await render()
    expect(state.invite).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(home().disabled).toBe(true)
  })
  it('does not leave explicit watch when the automation owner also has manual-style using access', async() => {
    state.device = phone({platform, using: true})
    await render('/control/phone?mode=watch')
    expect(home().disabled).toBe(true)
    expect(useButton()).toBeUndefined()
    expect(state.invite).not.toHaveBeenCalled()
  })
  it('starts a new neutral watch session after taking manual control of a completed run', async() => {
    await render('/control/phone?mode=watch')
    state.device = phone({platform, owner: null, usage: null})
    await render()
    expect(host.textContent).toContain('Automation finished')
    await act(async() => useButton().click())
    state.device = phone({platform, owner: {email: state.user.email}, usage: null, using: true})
    await render()
    expect(home().disabled).toBe(false)
    // A new watch URL for the same mounted device must not remember the old run.
    await act(async() => host.querySelector<HTMLButtonElement>('[data-testid="watch-same-device"]')!.click())
    expect(host.textContent).toContain('View only')
    expect(host.textContent).not.toContain('Automation finished')
    expect(home().disabled).toBe(true)
  })
  it('offers administrators a separate, confirmed reservation release without leaving watch mode', async() => {
    state.user.privilege = 'admin'
    await render('/control/phone?mode=watch')
    const release = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Release reservation')!
    state.confirm.mockResolvedValueOnce(false)
    await act(async() => release.click())
    expect(state.release).not.toHaveBeenCalled()
    await act(async() => release.click())
    expect(state.release).toHaveBeenCalledWith(state.device)
    expect(location()).toBe('/control/phone?mode=watch')
    expect(home().disabled).toBe(true)
    expect(state.invite).not.toHaveBeenCalled()
  })
  it('directs administrators to the runner for leased automation without offering manual release', async() => {
    state.user.privilege = 'admin'
    state.device = phone({platform, automationLeaseId: 'coordinator-lease'})
    await render('/control/phone?mode=watch')
    expect(host.textContent).toContain('Stop this automation from its test runner.')
    expect(host.textContent).not.toContain('Release reservation')
    expect(home().disabled).toBe(true)
    expect(state.release).not.toHaveBeenCalled()
    state.device = phone({platform, automationLeaseId: null})
    await render()
    expect(host.textContent).not.toContain('Stop this automation from its test runner.')
    expect(host.textContent).toContain('Release reservation')
  })
  it('does not show runner details to ordinary viewers of leased automation', async() => {
    state.device = phone({platform, automationLeaseId: 'coordinator-lease'})
    await render('/control/phone?mode=watch')
    expect(host.textContent).not.toContain('Stop this automation from its test runner.')
    expect(host.textContent).not.toContain('Release reservation')
    expect(home().disabled).toBe(true)
  })
  it('does not offer reservation release to ordinary viewers and reports API rejection', async() => {
    await render('/control/phone?mode=watch')
    expect(host.textContent).not.toContain('Release reservation')
    state.user.privilege = 'admin'
    await render()
    state.release.mockRejectedValueOnce(new Error('Reservation changed'))
    const release = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Release reservation')!
    await act(async() => release.click())
    expect(state.notify).toHaveBeenCalledOnce()
    expect(home().disabled).toBe(true)
  })
  it('leaves to the device list and says why when the initial manual invite fails', async() => {
    state.device = phone({platform, owner: null, usage: null})
    const error = new Error('Device refused to join')
    state.invite.mockRejectedValueOnce(error)
    await render('/control/phone')
    expect(location()).toBe('/')
    expect(state.notify).toHaveBeenCalledExactlyOnceWith(error, 'Error')
  })
  it('recovers manual control and remounts the screen stream after an STF server restart', async() => {
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()
    expect(home().disabled).toBe(false)
    const mountsBeforeRestart = state.mountCount

    // Server restarts: device briefly prepares, then trackers reload and device becomes available
    state.device = phone({platform, owner: null, usage: null, ready: false})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')

    const reowned = phone({
      platform
      , channel: 'new-device-channel'
      , owner: {email: state.user.email, reservationId: 'r2'}
      , usage: null
      , using: true
    })
    state.invite.mockResolvedValueOnce(reowned)
    await act(async() => {
      state.reloadListeners.forEach((listener) => listener())
    })
    state.device = phone({platform, channel: 'new-device-channel', owner: null, usage: null, ready: true})
    await render()
    state.device = reowned
    await render()

    expect(state.invite).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(home().disabled).toBe(false)
    expect(state.mountCount).toBeGreaterThan(mountsBeforeRestart)
  })
  it('auto-reconnects without "Someone stole your device" when ownership is restored after a reboot', async() => {
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()
    expect(home().disabled).toBe(false)
    const mountsBeforeReboot = state.mountCount

    // Device reboots with keepOwnership: goes absent, then comes back ready + claimed, then restored
    state.device = phone({
      platform
      , present: false
      , ready: false
      , owner: null
      , usage: null
      , likelyLeaveReason: 'device_absent'
      , claimed: true
      , claimedByYou: true
      , claimExpiresAt: Date.now() + 120000
    })
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(document.body.textContent).not.toContain('Someone stole your device.')

    const restored = phone({
      platform
      , channel: 'rebooted-device-channel'
      , owner: {email: state.user.email, reservationId: 'r2'}
      , usage: null
      , using: true
      , likelyLeaveReason: 'device_absent'
    })
    state.invite.mockResolvedValueOnce(restored)
    state.device = restored
    await render()

    expect(state.invite).toHaveBeenCalledTimes(2)
    expect(state.invite).toHaveBeenLastCalledWith(expect.objectContaining({channel: 'rebooted-device-channel'}), expect.any(AbortSignal))
    expect(document.body.textContent).not.toContain('Someone stole your device.')
    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(home().disabled).toBe(false)
    expect(state.mountCount).toBeGreaterThan(mountsBeforeReboot)
  })
  it('does not auto-reconnect when kicked or when an admin views another user restored device', async() => {
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()

    // Kicked / released: becomes available with no owner and no claim
    state.device = phone({platform, owner: null, usage: null, likelyLeaveReason: 'ungroup_request'})
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
    expect(document.body.textContent).toContain('You (or someone else) kicked the device.')
    expect(state.invite).toHaveBeenCalledTimes(1)

    // Nor when an admin views another user's restored device after a reboot
    state.user.privilege = 'admin'
    state.device = phone({platform, present: false, ready: false, owner: null, usage: null})
    await render()
    state.device = phone({
      platform
      , channel: 'other-user-channel'
      , owner: {email: 'other@example.test', reservationId: 'r-other'}
      , usage: null
      , using: false
      , adminAccess: true
    })
    await render()
    expect(state.invite).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('Device was disconnected')
  })
  it('expires reboot auto-reconnect after 5s when restarted without keeping ownership, despite telemetry updates', async() => {
    vi.useFakeTimers()
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()

    // Plain restart without keepOwnership: departs, then comes back free & unclaimed (still carrying device_absent)
    state.device = phone({
      platform
      , present: false
      , ready: false
      , owner: null
      , usage: null
      , likelyLeaveReason: 'device_absent'
    })
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')

    state.device = phone({
      platform
      , owner: null
      , usage: null
      , claimed: false
      , claimedByYou: false
      , likelyLeaveReason: 'device_absent'
    })
    await render()

    // Unrelated telemetry allocations arriving every 2s must not reset the 5s free-window countdown
    await act(async() => {
      vi.advanceTimersByTime(2000)
    })
    state.device = phone({
      platform
      , owner: null
      , usage: null
      , claimed: false
      , claimedByYou: false
      , likelyLeaveReason: 'device_absent'
      , battery: {level: 88} as NonNullable<Device['battery']>
    })
    await render()
    await act(async() => {
      vi.advanceTimersByTime(2000)
    })
    state.device = phone({
      platform
      , owner: null
      , usage: null
      , claimed: false
      , claimedByYou: false
      , likelyLeaveReason: 'device_absent'
      , battery: {level: 89} as NonNullable<Device['battery']>
    })
    await render()
    await act(async() => {
      vi.advanceTimersByTime(1100)
    })

    // Same user acquiring a manual session in another tab afterwards must not hijack this tab
    state.device = phone({
      platform
      , owner: {email: state.user.email, reservationId: 'other-tab'}
      , usage: null
      , using: true
      , likelyLeaveReason: 'device_absent'
    })
    await render()
    expect(state.invite).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('Device was disconnected')
  })
  it('falls back to claiming after 1.5s if claimedByYou stays unfulfilled and preserves fresher device fields', async() => {
    vi.useFakeTimers()
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()

    const claimedReady = phone({
      platform
      , channel: 'rebooted-channel'
      , owner: null
      , usage: null
      , claimed: true
      , claimedByYou: true
      , claimExpiresAt: Date.now() + 120000
      , likelyLeaveReason: 'device_absent'
      , display: {url: 'ws://old-screen', width: 1080, height: 1920} as NonNullable<Device['display']>
    })
    state.device = claimedReady
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')

    // Telemetry arriving before 1.5s must not restart the fallback timer
    await act(async() => {
      vi.advanceTimersByTime(800)
    })
    state.device = {...claimedReady, battery: {level: 95} as NonNullable<Device['battery']>}
    await render()

    let resolveInvite!: (value: Device) => void
    state.invite.mockImplementationOnce((target: Device) => new Promise<Device>((resolve) => {
      resolveInvite = (value) => resolve({...target, owner: value.owner ?? null})
    }))

    await act(async() => {
      vi.advanceTimersByTime(750)
    })
    expect(state.invite).toHaveBeenCalledTimes(2)

    // ProbeMessage updates display while inviteDevice is in flight; accepted carries the stale target snapshot
    state.device = {
      ...state.device!
      , owner: {email: state.user.email, reservationId: 'r-claimed'}
      , using: true
      , claimed: false
      , claimedByYou: false
      , display: {url: 'ws://fresh-screen', width: 1080, height: 1920} as NonNullable<Device['display']>
    }
    await render()
    await act(async() => {
      resolveInvite(phone({platform, owner: {email: state.user.email, reservationId: 'r-claimed'}}))
    })

    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(home().disabled).toBe(false)
    expect(state.lastJoined?.display?.url).toBe('ws://fresh-screen')
    expect(state.lastJoined?.owner?.reservationId).toBe('r-claimed')
  })
  it('recovers when background-tab requestAnimationFrame coalesces intermediate reboot updates', async() => {
    state.standalone = true
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone?standalone')
    state.device = owned
    await render()
    expect(state.report).toHaveBeenLastCalledWith(state.device, true)
    const mountsInitial = state.mountCount

    // Case 1: Tab hidden before LeaveGroupMessage flushes and focused after restore on the same channel
    const coalescedRestore = phone({
      platform
      , owner: {email: state.user.email, reservationId: 'r2'}
      , usage: null
      , using: true
      , likelyLeaveReason: 'device_absent'
    })
    state.invite.mockResolvedValueOnce(coalescedRestore)
    state.device = coalescedRestore
    await render()

    expect(state.invite).toHaveBeenCalledTimes(2)
    expect(state.mountCount).toBeGreaterThan(mountsInitial)
    expect(state.report).toHaveBeenLastCalledWith(expect.objectContaining({
      owner: {email: state.user.email, reservationId: 'r2'}
    }), true)

    // Case 2: LeaveGroupMessage(device_absent) opens modal while still present/ready, then focus flushes restored state
    const mountsAfterFirst = state.mountCount
    state.device = phone({
      platform
      , owner: null
      , usage: null
      , likelyLeaveReason: 'device_absent'
    })
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')

    const restoredSecond = phone({
      platform
      , owner: {email: state.user.email, reservationId: 'r3'}
      , usage: null
      , using: true
      , likelyLeaveReason: 'device_absent'
    })
    state.invite.mockResolvedValueOnce(restoredSecond)
    state.device = restoredSecond
    await render()

    expect(state.invite).toHaveBeenCalledTimes(3)
    expect(document.body.textContent).not.toContain('Device was disconnected')
    expect(state.mountCount).toBeGreaterThan(mountsAfterFirst)
  })
  it('rejoins in a background tab after the device worker restarted', async() => {
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()
    const restored = phone({platform, owner: {email: state.user.email, reservationId: 'r2'}, usage: null, using: true
      , likelyLeaveReason: 'status_change'})
    state.invite.mockResolvedValueOnce(restored)
    state.device = restored
    await render()
    expect(state.invite).toHaveBeenCalledTimes(2)
  })
  it('keeps the disconnect modal open if the device goes offline again while reconnectSession is in flight', async() => {
    const owned = phone({platform, owner: {email: state.user.email, reservationId: 'r1'}, usage: null, using: true})
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(owned)
    await render('/control/phone')
    state.device = owned
    await render()

    state.device = phone({platform, present: false, ready: false, owner: null, usage: null, likelyLeaveReason: 'device_absent'})
    await render()

    const restored = phone({
      platform
      , owner: {email: state.user.email, reservationId: 'r2'}
      , usage: null
      , using: true
      , likelyLeaveReason: 'device_absent'
    })
    let resolveInvite!: (value: Device) => void
    state.invite.mockImplementationOnce(() => new Promise<Device>((resolve) => {
      resolveInvite = resolve
    }))
    state.device = restored
    await render()
    expect(state.invite).toHaveBeenCalledTimes(2)

    // Device drops offline again before the invite reply lands
    state.device = phone({platform, present: false, ready: false, owner: null, usage: null, likelyLeaveReason: 'device_absent'})
    await render()
    await act(async() => {
      resolveInvite(restored)
    })
    expect(document.body.textContent).toContain('Device was disconnected')
  })
  const claim = {claimed: true, claimedByYou: true, claimExpiresAt: Date.now() + 120000}
  const owned = (overrides: Partial<Device> = {}) => phone({platform, usage: null, using: true
    , owner: {email: state.user.email, reservationId: 'r1'}, ...overrides})
  async function lose(device: Device, using = owned()) {
    state.device = phone({platform, owner: null, usage: null})
    state.invite.mockResolvedValueOnce(using)
    await render('/control/phone')
    state.device = using
    await render()
    state.device = device
    await render()
    expect(document.body.textContent).toContain('Device was disconnected')
  }
  function stopButton() {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find(button => button.textContent === 'Stop Using')
  }
  // An iPhone keeps its reservation without a worker, but the API cannot release it then
  it.each([
    ['kept for its owner', {owner: null, status: 4, ...claim}]
    , ['kept for its owner during a reboot', {owner: null, present: false, ready: false, ...claim}]
    , ...(platform === 'iOS' ? [] : [['held without a worker', {status: 4}] as const])
  ] as const)('stops using a lost device that is %s', async(_name, overrides) => {
    await lose(owned(overrides as Partial<Device>))
    const lost = state.device
    const button = stopButton()!
    await act(async() => button.click())
    await act(async() => button.click())
    expect(state.release).toHaveBeenCalledExactlyOnceWith(lost)
    expect(state.kick).not.toHaveBeenCalled()
    expect(location()).toBe('/devices')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it('does not take the device back when it returns right after Stop Using', async() => {
    await lose(owned({owner: null, status: 4, ...claim}))
    await act(async() => {
      stopButton()!.click()
      state.device = owned({channel: 'next-channel', owner: {email: state.user.email, reservationId: 'r2'}})
      state.listeners.forEach(listener => listener())
    })
    expect(state.invite).toHaveBeenCalledTimes(1)
  })
  it('stops using a device that is back while the dialog is still open', async() => {
    await lose(owned({owner: null, status: 4, ...claim}))
    state.invite.mockImplementationOnce(() => new Promise(() => {}))
    state.device = owned({channel: 'next-channel', owner: {email: state.user.email, reservationId: 'r2'}})
    await render()
    await act(async() => stopButton()!.click())
    expect(state.kick).toHaveBeenCalledExactlyOnceWith(state.device)
    expect(state.release).not.toHaveBeenCalled()
    expect(location()).toBe('/devices')
  })
  it('reports a failed release from the lost dialog', async() => {
    await lose(owned({owner: null, status: 4, ...claim}))
    const error = new Error('Device is not responding')
    state.release.mockRejectedValueOnce(error)
    await act(async() => stopButton()!.click())
    expect(state.notify).toHaveBeenCalledExactlyOnceWith(error, 'Stop Using')
  })
  it.each([
    ['was released', {owner: null, likelyLeaveReason: 'ungroup_request'}]
    , ['was taken by somebody else', {owner: {email: 'other@example.test', reservationId: 'r2'}, using: false}]
    , ['waits for somebody else\'s next session'
      , {owner: {email: 'other@example.test', reservationId: 'r2'}, using: false, status: 4}]
    , ['is kept for somebody else', {owner: null, ...claim, claimedByYou: false}]
    , ['was kept for too long', {owner: null, status: 4, ...claim, claimExpiresAt: Date.now() - 1}]
    , ['went away with its provider', {present: false}]
  ])('offers no Stop Using for a lost device that %s', async(_name, overrides) => {
    await lose(owned(overrides as Partial<Device>))
    expect(stopButton()).toBeUndefined()
  })
  it('offers an administrator no Stop Using for somebody else\'s lost device', async() => {
    state.user.privilege = 'admin'
    const other = {owner: {email: 'other@example.test', reservationId: 'r1'}, using: false, adminAccess: true}
    state.device = owned(other)
    await render('/control/phone')
    for (const overrides of [{status: 4}, {channel: 'next-channel'}]) {
      state.device = owned({...other, ...overrides})
      await render()
      expect(document.body.textContent).toContain('Device was disconnected')
      expect(stopButton()).toBeUndefined()
    }
  })
  it('ignores a pending recovery after Stop Using even if the page stays mounted', async() => {
    const router = createMemoryRouter([{path: '/control/:serial', element: <ControlPage />}]
      , {initialEntries: ['/control/phone']})
    router.getBlocker('leave', () => true)
    state.device = owned()
    state.invite.mockResolvedValueOnce(state.device)
    await act(async() => root.render(<AuthProviders><RouterProvider router={router} /></AuthProviders>))
    state.device = owned({status: 4, owner: null, ...claim})
    await act(async() => state.listeners.forEach(listener => listener()))
    const old = delayInvite()
    state.device = owned({channel: 'next-channel', owner: {email: state.user.email, reservationId: 'r2'}})
    await act(async() => state.listeners.forEach(listener => listener()))
    expect(state.invite).toHaveBeenCalledTimes(2)
    const mounts = state.mountCount
    await act(async() => stopButton()!.click())
    expect(state.kick).toHaveBeenCalledExactlyOnceWith(state.device)
    await act(async() => old.accept(state.device!))
    expect(home()).toBeTruthy()
    expect(state.mountCount).toBe(mounts)
  })
  it('closes the lost dialog when automation switches the page to Watch', async() => {
    await lose(owned({owner: null, likelyLeaveReason: 'ungroup_request'}))
    state.device = phone({platform})
    await render()
    state.device = owned({owner: {email: state.user.email, reservationId: 'other-tab'}})
    await render()
    expect(location()).toBe('/control/phone?mode=watch')
    expect(stopButton()).toBeUndefined()
    expect(retryButton()).toBeUndefined()
  })
  it('does not queue a recovery on a disconnected socket when the phone comes back', async() => {
    await lose(owned({present: false, ready: false, owner: null}))
    await act(async() => {
      state.connected = false
      state.socketListeners.forEach(listener => listener())
    })
    state.device = owned({channel: 'next-channel'})
    await render()
    expect(retryButton().disabled).toBe(true)
    expect(state.invite).toHaveBeenCalledTimes(1)
    state.invite.mockResolvedValueOnce(state.device)
    await act(async() => {
      state.connected = true
      state.socketListeners.forEach(listener => listener())
    })
    await act(async() => reconnectSocket())
    expect(state.invite).toHaveBeenCalledTimes(2)
    expect(retryButton()).toBeUndefined()
  })
  it('hides Stop Using while the browser has no connection to the server', async() => {
    await lose(owned({owner: null, status: 4, ...claim}))
    for (const connected of [false, true]) {
      await setConnected(connected)
      expect(Boolean(stopButton())).toBe(connected)
    }
  })
})
