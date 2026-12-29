import {afterEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'

const handlers: Record<string, (data: unknown) => void> = {}
vi.mock('@/core/socket', () => ({
  onSocket: (event: string, handler: (data: unknown) => void) => {
    handlers[event] = handler
  }
}))
const {clearLogs, currentLogEntries, startLogcat, useLogcatStore} = await import('./logcat-store')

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

describe('entries that overtake each other', () => {
  function receive(...entries: Array<[message: string, seq?: number | null]>) {
    for (const [message, seq] of entries) {
      handlers['logcat.entry']!({serial: 'four', date: 1, pid: 1, tid: 1, priority: 4, tag: 'App', message, seq})
    }
    vi.runAllTimers()
  }

  function shown() {
    const entries = currentLogEntries('four')
    const ids = entries.map((entry) => entry.id)
    expect(ids).toEqual([...new Set(ids)].sort((a, b) => a - b))
    return entries.map((entry) => entry.message).join('')
  }

  afterEach(() => {
    clearLogs('four')
    vi.useRealTimers()
  })

  it.each([
    ['within one update', [[['a', 5], ['c', 7], ['d', 8], ['b', 6], ['e', 9]]], 'abcde']
    , ['between two updates', [[['a', 5], ['d', 8]], [['c', 7], ['b', 6], ['e', 9]]], 'abcde']
    , ['next to a lost one', [[['a', 5], ['d', 8]], [['c', 7]]], 'acd']
    , ['from a restarted worker', [[['a', 50000], ['b', 50001]], [['d', 21], ['c', 20]]], 'abcd']
    , ['without numbers', [[['a'], ['b', null]], [['c', 1], ['d', null], ['e']]], 'abcde']
  ] as Array<[string, Array<Array<[string, number?]>>, string]>)('shows them in order %s', (_name, updates, expected) => {
    vi.useFakeTimers()
    updates.forEach((entries) => receive(...entries))
    expect(shown()).toBe(expected)
  })

  it('goes on after clearing', () => {
    vi.useFakeTimers()
    receive(['a', 1], ['c', 3])
    clearLogs('four')
    receive(['b', 2], ['e', 5], ['d', 4])
    expect(shown()).toBe('bde')
  })
})
