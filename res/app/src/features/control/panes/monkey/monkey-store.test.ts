import {afterEach, describe, expect, it, vi} from 'vitest'
import type {Control} from '@/core/control'
import {
  defaultOptions, emptyMonkey, resumeRun, setOptions, startMonitoring, startMonkey, stopMonitoring, stopMonkey,
  useMonkeyStore
} from './monkey-store'

vi.mock('@/core/socket', () => ({onSocket: () => () => undefined}))

type Reply = string | ((command: string) => string | Promise<string>)

function fakeControl(reply: Reply) {
  const shell = vi.fn(async(command: string) => ({
    data: [typeof reply === 'string' ? reply : await reply(command)]
  }))
  return {control: {shell} as unknown as Control, shell}
}

function device(serial: string) {
  return useMonkeyStore.getState().devices[serial] || emptyMonkey
}

afterEach(() => {
  for (const serial of Object.keys(useMonkeyStore.getState().devices)) {
    stopMonitoring(serial)
  }
  useMonkeyStore.setState({devices: {}})
  vi.useRealTimers()
})

describe('monkey runs', () => {
  it('ends a run stopped after monitoring was turned off', async() => {
    const {control} = fakeControl(command => command.includes('nohup monkey') ? 'started' : 'stopped')
    setOptions('a', {packageName: 'com.app'})
    await startMonkey('a', control)
    stopMonitoring('a')
    await stopMonkey('a', control)
    expect(device('a').run).toMatchObject({status: {running: false, result: 'stopped'}})
    expect(device('a').run?.endedAt).not.toBeNull()
  })

  it('closes a run left open when the device is taken again and monkey is gone', async() => {
    const {control} = fakeControl(command => command.includes('nohup monkey') ? 'started' : '@monkey \n')
    setOptions('b', {packageName: 'com.app'})
    await startMonkey('b', control)
    stopMonitoring('b')
    await resumeRun('b', control)
    expect(device('b').run).toMatchObject({status: {running: false, result: 'stopped'}})
  })

  it('reports a device that never answers instead of waiting forever', async() => {
    vi.useFakeTimers()
    const {control} = fakeControl(() => new Promise<string>(() => undefined))
    setOptions('c', {packageName: 'com.app'})
    const start = startMonkey('c', control)
    await vi.advanceTimersByTimeAsync(15000)
    await start
    expect(device('c').error).toBe('The device did not respond.')
    expect(device('c').starting).toBe(false)
  })
})

describe('monitoring', () => {
  it('resets frame stats first and ignores an invalid seed', async() => {
    const {control, shell} = fakeControl('')
    setOptions('d', {...defaultOptions, packageName: 'com.app', seed: Number.NaN})
    await startMonitoring('d', control)
    expect(device('d').error).toBeNull()
    expect(device('d').monitoring).toBe('com.app')
    expect(shell.mock.calls[0]![0]).toBe('dumpsys gfxinfo com.app reset >/dev/null 2>&1')
  })

  it('drops a sample that arrives after switching to another app', async() => {
    let release: (output: string) => void = () => undefined
    const {control} = fakeControl(command => command.startsWith('dumpsys gfxinfo') ?
      '' :
      new Promise<string>((resolve) => {
        release = resolve
      }))
    setOptions('e', {packageName: 'com.old'})
    await startMonitoring('e', control)
    const stale = release
    stopMonitoring('e')
    setOptions('e', {packageName: 'com.new'})
    await startMonitoring('e', control)
    stale('cpu  100 0 0 0\nTotal frames rendered: 10\n')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(device('e').monitoring).toBe('com.new')
    expect(device('e').samples).toEqual([])
  })

  it('stops on its own when STF has not been used for a while', async() => {
    vi.useFakeTimers()
    const {control} = fakeControl('')
    setOptions('f', {packageName: 'com.app'})
    await startMonitoring('f', control)
    await vi.advanceTimersByTimeAsync(11 * 60 * 1000)
    expect(device('f').monitoring).toBeNull()
    expect(device('f').error).toMatch(/not used for a while/)
  })
})
