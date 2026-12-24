import {expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'

const handlers: Record<string, (data: unknown) => void> = {}
vi.mock('@/core/socket', () => ({
  onSocket: (event: string, handler: (data: unknown) => void) => {
    handlers[event] = handler
  }
}))
const {startLogcat, useLogcatStore} = await import('./logcat-store')

it('shows logging as stopped when it ended on the device', async() => {
  const control = {startLogcat: vi.fn().mockResolvedValue(undefined)} as unknown as Control
  await startLogcat('one', control)
  await startLogcat('two', control)
  handlers['logcat.ended']!({serial: 'one'})
  handlers['logcat.ended']!({serial: 'other'})
  const {devices} = useLogcatStore.getState()
  expect(devices.one!.started).toBe(false)
  expect(devices.two!.started).toBe(true)
  expect(devices.other).toBeUndefined()
})

it('shows logging started in another tab as stopped, also right after an entry', () => {
  handlers['logcat.entry']!({serial: 'three', date: 1, pid: 1, tid: 1, priority: 4, tag: 'App', message: 'hi'})
  handlers['logcat.ended']!({serial: 'three'})
  const {started, entries} = useLogcatStore.getState().devices.three!
  expect(started).toBe(false)
  expect(entries).toHaveLength(1)
})
