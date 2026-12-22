import {create} from 'zustand'
import type {Control} from '@/core/control'
import {gettext} from '@/core/i18n'
import {onSocket} from '@/core/socket'
import {
  foregroundCommand
  , monkeyLog
  , packagesCommand
  , parseCounters
  , parseForeground
  , parseMonkeyStatus
  , parsePackages
  , parseResume
  , resumeCommand
  , startCommand
  , statusCommand
  , stopCommand
  , toSample
  , validateOptions
  , type ForegroundApp
  , type MonkeyOptions
  , type MonkeyStatus
  , type PerfCounters
  , type PerfSample
} from './monkey'

const pollInterval = 3000
const maxSamples = 1200
// pidof misses monkey until its process takes its final name, so early polls can't end a run.
const startupGrace = 6000
const maxFailures = 3

export interface MonkeyRun {
  packageName: string
  events: number
  startedAt: number
  endedAt: number | null
  status: MonkeyStatus
}

export interface DeviceMonkey {
  options: MonkeyOptions
  packages: string[]
  foreground: ForegroundApp | null
  run: MonkeyRun | null
  monitoring: string | null
  samples: PerfSample[]
  starting: boolean
  error: string | null
}

export const defaultOptions: MonkeyOptions = {
  packageName: '', events: 1000, throttle: 300, seed: null, ignoreErrors: false
}

export const emptyMonkey: DeviceMonkey = {
  options: defaultOptions, packages: [], foreground: null, run: null, monitoring: null, samples: []
  , starting: false, error: null
}

export const useMonkeyStore = create<{devices: Record<string, DeviceMonkey>}>(() => ({devices: {}}))

export function useMonkey(serial: string): DeviceMonkey {
  return useMonkeyStore(state => state.devices[serial]) || emptyMonkey
}

function current(serial: string) {
  return useMonkeyStore.getState().devices[serial] || emptyMonkey
}

function update(serial: string, change: (state: DeviceMonkey) => Partial<DeviceMonkey>) {
  useMonkeyStore.setState(state => {
    const device = state.devices[serial] || emptyMonkey
    return {devices: {...state.devices, [serial]: {...device, ...change(device)}}}
  })
}

interface Poller {
  timer: ReturnType<typeof setInterval>
  control: Control
  previous: {counters: PerfCounters, time: number} | null
  failures: number
  busy: boolean
}

const pollers = new Map<string, Poller>()

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

async function shell(control: Control, command: string) {
  const result = await control.shell(command)
  return result.data.join('')
}

function stopPolling(serial: string) {
  const poller = pollers.get(serial)
  if (poller) {
    clearInterval(poller.timer)
    pollers.delete(serial)
  }
  update(serial, () => ({monitoring: null}))
}

async function poll(serial: string) {
  const poller = pollers.get(serial)
  const state = current(serial)
  if (!poller || poller.busy || !state.monitoring) {
    return
  }
  poller.busy = true
  const run = state.run && state.run.endedAt === null ? state.run : null
  try {
    const output = await shell(poller.control, statusCommand(state.monitoring, Boolean(run)))
    poller.failures = 0
    const time = Date.now()
    const counters = parseCounters(output)
    const sample = toSample(poller.previous, counters, time)
    poller.previous = {counters, time}

    let ended = false
    update(serial, device => {
      const samples = device.samples.concat(sample).slice(-maxSamples)
      if (!run || !device.run) {
        return {samples}
      }
      const parsed = parseMonkeyStatus(output)
      const status = {...parsed, seed: parsed.seed ?? device.run.status.seed}
      const early = !status.running && status.result === 'stopped' && time - device.run.startedAt < startupGrace
      if (early) {
        return {samples}
      }
      ended = !status.running
      return {samples, run: {...device.run, status, endedAt: ended ? time : null}}
    })
    if (ended) {
      stopPolling(serial)
    }
  }
  catch (error) {
    poller.failures += 1
    if (poller.failures >= maxFailures) {
      stopPolling(serial)
      update(serial, () => ({error: message(error)}))
    }
  }
  finally {
    poller.busy = false
  }
}

function startPolling(serial: string, control: Control, packageName: string) {
  const existing = pollers.get(serial)
  if (existing) {
    clearInterval(existing.timer)
  }
  pollers.set(serial, {
    timer: setInterval(() => poll(serial), pollInterval), control, previous: null, failures: 0, busy: false
  })
  update(serial, () => ({monitoring: packageName, error: null, samples: []}))
  poll(serial)
}

onSocket('device.change', (event: {data?: {serial?: string, using?: boolean}}) => {
  const serial = event.data?.serial
  if (serial && event.data?.using === false && pollers.has(serial)) {
    stopPolling(serial)
  }
})

export function setOptions(serial: string, change: Partial<MonkeyOptions>) {
  update(serial, device => ({options: {...device.options, ...change}, error: null}))
}

export async function loadPackages(serial: string, control: Control) {
  try {
    const packages = parsePackages(await shell(control, packagesCommand))
    update(serial, () => ({packages}))
  }
  catch {
    // The field still accepts any package name typed in.
  }
}

export async function detectForeground(serial: string, control: Control) {
  try {
    const foreground = parseForeground(await shell(control, foregroundCommand))
    update(serial, device => ({
      foreground
      , error: foreground ? null : gettext('No app is in the foreground.')
      , options: foreground ? {...device.options, packageName: foreground.packageName} : device.options
    }))
  }
  catch (error) {
    update(serial, () => ({error: message(error)}))
  }
}

/** Picks up a run that is still going after the page reloads. */
export async function resumeRun(serial: string, control: Control) {
  if (current(serial).run || pollers.has(serial)) {
    return
  }
  try {
    const found = parseResume(await shell(control, resumeCommand))
    if (!found?.running || current(serial).run) {
      return
    }
    update(serial, device => ({
      options: {...device.options, packageName: found.packageName, events: found.events}
      , run: {
        packageName: found.packageName
        , events: found.events
        , startedAt: found.startedAt
        , endedAt: null
        , status: {running: true, sent: 0, injected: null, seed: null, result: 'running', issues: []}
      }
    }))
    startPolling(serial, control, found.packageName)
  }
  catch {
    // Nothing to resume.
  }
}

export async function startMonkey(serial: string, control: Control) {
  const {options} = current(serial)
  const invalid = validateOptions(options)
  if (invalid) {
    update(serial, () => ({error: invalid}))
    return
  }
  update(serial, () => ({starting: true, error: null}))
  try {
    const output = await shell(control, startCommand(options))
    if (!output.includes('started')) {
      throw new Error(output.trim() || gettext('Monkey did not start.'))
    }
    update(serial, () => ({
      starting: false
      , run: {
        packageName: options.packageName
        , events: options.events
        , startedAt: Date.now()
        , endedAt: null
        , status: {running: true, sent: 0, injected: null, seed: options.seed, result: 'running', issues: []}
      }
    }))
    startPolling(serial, control, options.packageName)
  }
  catch (error) {
    update(serial, () => ({starting: false, error: message(error)}))
  }
}

export async function stopMonkey(serial: string, control: Control) {
  try {
    await shell(control, stopCommand)
  }
  catch (error) {
    update(serial, () => ({error: message(error)}))
  }
  // The next poll records how the run ended.
  poll(serial)
}

export function startMonitoring(serial: string, control: Control) {
  const {options} = current(serial)
  const invalid = validateOptions({...options, events: 1})
  if (invalid) {
    update(serial, () => ({error: invalid}))
    return
  }
  startPolling(serial, control, options.packageName)
}

export function stopMonitoring(serial: string) {
  stopPolling(serial)
}

export function clearRun(serial: string) {
  if (!pollers.has(serial)) {
    update(serial, () => ({run: null, samples: [], error: null}))
  }
}

export async function fetchLog(control: Control) {
  return shell(control, `cat ${monkeyLog}`)
}
