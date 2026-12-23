import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {api} from '@/core/api'
import {appState} from '@/core/app-state'
import type {UsageSession} from '@/core/usage-api'
import UsageSettings from './UsageSettings'

vi.mock('@/core/socket', () => ({onSocket: vi.fn(() => () => {}), emit: vi.fn()}))

const hour = 60 * 60 * 1000
const now = Date.now()

function ago(hours: number): string {
  return new Date(now - hours * hour).toISOString()
}

const closed = {open: false, durationSeconds: 2 * 60 * 60, manufacturer: 'Acme'}
const sessions: UsageSession[] = [
  {id: 'a', serial: 'one', model: 'One', email: 'alice@example.com', name: 'Alice', start: ago(20), end: ago(18), ...closed}
  , {id: 'b', serial: 'two', model: 'Two', email: null, name: null, start: ago(10), end: ago(8), ...closed}
  , {id: 'c', serial: 'one', model: 'One', email: 'bob@example.com', name: 'Bob', start: ago(1), open: true, durationSeconds: 3600}
]

const get = vi.spyOn(api, 'get')

function usageCalls(): URL[] {
  return get.mock.calls.map(([url]) => new URL(url, 'http://stf')).filter((url) => url.pathname.endsWith('/usage'))
}

function csvUrl(): URL {
  return new URL(screen.getByText('Download CSV').closest('a')!.href)
}

function cells(container: Element): string[][] {
  return [...container.querySelectorAll('tbody tr')]
    .map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent || ''))
}

async function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', {name: label}))
  fireEvent.click(await screen.findByRole('option', {name: option, hidden: true}))
}

function show(privilege: string) {
  appState.user.privilege = privilege
  return render(<MantineProvider env='test'><UsageSettings /></MantineProvider>).container
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe = vi.fn()
    unobserve = vi.fn()
    disconnect = vi.fn()
  })
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn()}))
  get.mockReset()
  get.mockImplementation((url: string) => Promise.resolve(
    url.startsWith('/api/v1/devices') ?
      {devices: [{serial: 'one', model: 'One'}, {serial: 'idle', model: 'Idle', manufacturer: null}]} :
      {sessions: url.startsWith('/api/v1/user/') ? sessions.slice(0, 1) : sessions}
  ))
})
afterEach(cleanup)

it('shows a user only their own sessions', async() => {
  const container = show('user')
  await screen.findByText('Acme One')
  expect(get).toHaveBeenCalledTimes(1)
  expect(usageCalls()[0]!.pathname).toBe('/api/v1/user/usage')
  expect(csvUrl().pathname).toBe('/api/v1/user/usage')
  expect(container.querySelector('.usage-scope')).toBeNull()
  expect(screen.queryByRole('tab', {name: 'Users'})).toBeNull()
  expect(screen.queryByRole('combobox', {name: 'User'})).toBeNull()
  expect(cells(container)).toEqual([['Acme One', 'one', '1', '2h', '1.2%']])
})

it('shows an administrator all users, including deleted ones, and unused devices', async() => {
  const container = show('admin')
  await screen.findByText('Idle')
  expect(get).toHaveBeenCalledWith(expect.stringContaining('/api/v1/devices?target=origin'))
  expect(cells(container)).toEqual([
    ['One', 'one', '2', '2', '3h', '1.8%']
    , ['Acme Two', 'two', '1', '1', '2h', '1.2%']
    , ['Idle', 'idle', '0', '0', '0s', '0.0%']
  ])

  fireEvent.click(screen.getByRole('tab', {name: 'Users'}))
  expect(cells(container)).toContainEqual(['Deleted users', '', '1', '1', '2h'])

  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  const rows = cells(container)
  expect(rows.map((row) => row[2])).toEqual(['Bob', 'Deleted user', 'Alice'])
  expect(rows[0]!.slice(5)).toEqual(['Still running', '1h'])
})

it('switches an administrator to their own sessions', async() => {
  show('admin')
  await screen.findByText('Idle')
  fireEvent.click(screen.getByRole('radio', {name: 'My sessions'}))
  await waitFor(() => expect(screen.queryByText('Idle')).toBeNull())
  await screen.findByText('Acme One')
  expect(usageCalls().map((url) => url.pathname)).toEqual(['/api/v1/usage', '/api/v1/user/usage'])
  expect(usageCalls()[1]!.search).toBe(usageCalls()[0]!.search)
})

it('filters in the browser and gives the CSV file the same filters', async() => {
  const container = show('admin')
  await screen.findByText('Idle')
  await choose('User', 'Alice (alice@example.com)')
  expect(cells(container).map((row) => row[1])).toEqual(['one'])
  await choose('Device', 'Acme Two (two)')
  expect(screen.getByText('No Devices')).toBeTruthy()

  const loaded = usageCalls()
  expect(loaded).toHaveLength(1)
  expect(Object.fromEntries(csvUrl().searchParams)).toEqual({
    from: loaded[0]!.searchParams.get('from')
    , to: loaded[0]!.searchParams.get('to')
    , format: 'csv'
    , email: 'alice@example.com'
    , serial: 'two'
  })
})

it('loads a custom range only when it is valid and applied', async() => {
  show('user')
  await screen.findByText('Acme One')
  await choose('Period', 'Custom range')
  const apply = screen.getByRole<HTMLButtonElement>('button', {name: 'Apply'})
  fireEvent.change(screen.getByLabelText('To'), {target: {value: '2026-03-02T00:00:00'}})
  fireEvent.change(screen.getByLabelText('From'), {target: {value: '2025-03-01T00:00:00'}})
  expect(screen.getByText('The period can be up to 92 days long')).toBeTruthy()
  expect(apply.disabled).toBe(true)

  fireEvent.change(screen.getByLabelText('From'), {target: {value: '2026-03-01T00:00:00'}})
  expect(usageCalls()).toHaveLength(1)
  fireEvent.click(apply)
  await waitFor(() => expect(usageCalls()).toHaveLength(2))
  expect(usageCalls()[1]!.searchParams.get('from')).toBe(new Date('2026-03-01T00:00:00').toISOString())
  expect(usageCalls()[1]!.searchParams.get('to')).toBe(new Date('2026-03-02T00:00:00').toISOString())
  await screen.findByText('Acme One')
})

it('keeps the open table and its search while it reloads', async() => {
  const container = show('admin')
  await screen.findByText('Idle')
  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  fireEvent.change(screen.getByLabelText('Session selection'), {target: {value: 'alice'}})
  await choose('Period', 'Last 30 days')
  await waitFor(() => expect(container.querySelector('[aria-busy=false]')).toBeTruthy())
  expect(usageCalls()).toHaveLength(2)
  expect(cells(container).map((row) => row[2])).toEqual(['Alice'])
})

it('ignores an answer that arrives after a newer request', async() => {
  let answerFirst: (value: unknown) => void = () => {}
  get.mockImplementationOnce(() => new Promise((resolve) => {
    answerFirst = resolve
  }))
  const container = show('user')
  await choose('Period', 'Last 30 days')
  await screen.findByText('Acme One')
  answerFirst({sessions: sessions.slice(1, 2)})
  await Promise.resolve()
  expect(within(container).queryByText('Acme Two')).toBeNull()
  expect(screen.getByText('Acme One')).toBeTruthy()
})

it('still shows the usage when the device list fails, and says why when the usage fails', async() => {
  get.mockImplementation((url: string) => url.startsWith('/api/v1/devices') ?
    Promise.reject(new Error('no devices')) :
    Promise.resolve({sessions}))
  show('admin')
  await screen.findByText('Acme Two')
  expect(screen.getByText(/devices without sessions are missing/)).toBeTruthy()

  get.mockImplementation(() => Promise.reject(new Error('database is down')))
  fireEvent.click(screen.getByRole('button', {name: 'Refresh'}))
  await screen.findByText('database is down')
})
