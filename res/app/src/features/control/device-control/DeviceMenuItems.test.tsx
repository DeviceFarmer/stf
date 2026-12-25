import {MantineProvider, Menu} from '@mantine/core'
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'

vi.mock('@/ui/modes', () => ({useStandalone: () => true}))
import {DeviceMenuItems} from './DeviceMenuItems'

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each([
  ['closes the standalone window of a device in use', {}, false]
  , ['releases a device that is only kept for this user, as the opener would not'
    , {claimedByYou: true, claimExpiresAt: Date.now() + 60000}, true]
])('%s', (_name, overrides, releases) => {
  const close = vi.spyOn(window, 'close').mockImplementation(() => undefined)
  const stop = vi.fn()
  render(<MantineProvider><Menu opened transitionProps={{duration: 0}}><Menu.Dropdown>
    <DeviceMenuItems device={{serial: 'phone', owner: null, ...overrides} as Device}
      control={{readOnly: releases} as Control} onStopUsing={stop} />
  </Menu.Dropdown></Menu></MantineProvider>)
  fireEvent.click(screen.getByText('Stop Using'))
  expect(stop).toHaveBeenCalledTimes(releases ? 1 : 0)
  expect(close).toHaveBeenCalledTimes(releases ? 0 : 1)
})
