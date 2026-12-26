import {MantineProvider} from '@mantine/core'
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {api} from '@/core/api'
import {appState} from '@/core/app-state'
import type {UsageSession, UsageTotals} from '@/core/usage-api'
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

const allTotals: UsageTotals = {
  sessions: 3
  , seconds: 5 * 3600
  , devices: [
    {serial: 'one', model: 'One', sessions: 2, users: 2, seconds: 3 * 3600}
    , {serial: 'two', model: 'Two', manufacturer: 'Acme', sessions: 1, users: 1, seconds: 2 * 3600}
  ]
  , users: [
    {email: 'alice@example.com', name: 'Alice', sessions: 1, devices: 1, seconds: 2 * 3600}
    , {email: 'bob@example.com', name: 'Bob', sessions: 1, devices: 1, seconds: 3600}
    , {email: null, name: null, sessions: 1, devices: 1, seconds: 2 * 3600}
  ]
}
const ownTotals: UsageTotals = {
  sessions: 1
  , seconds: 2 * 3600
  , devices: [{serial: 'one', model: 'One', manufacturer: 'Acme', sessions: 1, users: 1, seconds: 2 * 3600}]
  , users: allTotals.users.slice(0, 1)
}
const noTotals: UsageTotals = {sessions: 0, seconds: 0, devices: [], users: []}

const get = vi.spyOn(api, 'get')

function calls(path: string): URL[] {
  return get.mock.calls.map(([url]) => new URL(url, 'http://stf')).filter((url) => url.pathname.endsWith(path))
}

function usageCalls(): URL[] {
  return calls('/usage/totals')
}

function sessionCalls(): URL[] {
  return calls('/usage')
}

// The parts of the server these tests need
function answer(address: string) {
  const url = new URL(address, 'http://stf')
  const {searchParams} = url
  if (url.pathname === '/api/v1/devices') {
    return {devices: [{serial: 'one', model: 'One'}, {serial: 'idle', model: 'Idle', manufacturer: null}]}
  }
  if (url.pathname.endsWith('/totals')) {
    if (url.pathname.startsWith('/api/v1/user/') || searchParams.get('email') === 'alice@example.com') {
      return {totals: searchParams.get('serial') === 'two' ? noTotals : ownTotals}
    }
    return {totals: allTotals}
  }
  const search = searchParams.get('search') || ''
  const found = sessions.filter(({name}) => (name || '').toLowerCase().includes(search))
  return {sessions: searchParams.get('order') === 'desc' ? found.reverse() : found, total: found.length}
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
  get.mockImplementation(async(url: string) => answer(url))
})
afterEach(cleanup)

it('shows a user only their own sessions', async() => {
  const container = show('user')
  await screen.findByText('Acme One')
  expect(get).toHaveBeenCalledTimes(1)
  expect(usageCalls()[0]!.pathname).toBe('/api/v1/user/usage/totals')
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

  expect(sessionCalls()).toHaveLength(0)
  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  await screen.findByText('Still running')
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
  expect(usageCalls().map((url) => url.pathname)).toEqual(['/api/v1/usage/totals', '/api/v1/user/usage/totals'])
  expect(usageCalls()[1]!.search).toBe(usageCalls()[0]!.search)
})

it('asks for the filtered totals and gives the CSV file the same filters', async() => {
  const container = show('admin')
  await screen.findByText('Idle')
  await choose('User', 'Alice (alice@example.com)')
  await waitFor(() => expect(cells(container).map((row) => row[1])).toEqual(['one']))
  // The other choices are still there
  await choose('Device', 'Acme Two (two)')
  await screen.findByText('No Devices')

  const loaded = usageCalls()
  expect(loaded.map(({searchParams}) => [searchParams.get('email'), searchParams.get('serial')])).toEqual([
    [null, null], ['alice@example.com', null], ['alice@example.com', 'two']
  ])
  expect(Object.fromEntries(csvUrl().searchParams)).toEqual({
    from: loaded[0]!.searchParams.get('from')
    , to: loaded[0]!.searchParams.get('to')
    , format: 'csv'
    , email: 'alice@example.com'
    , serial: 'two'
  })
  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  await waitFor(() => expect(sessionCalls()).toHaveLength(1))
  expect(Object.fromEntries(sessionCalls()[0]!.searchParams)).toMatchObject({
    email: 'alice@example.com', serial: 'two', sort: 'start', order: 'desc', offset: '0', limit: '1000'
  })
})

it('does not show the totals of a filter that was cleared before', async() => {
  const container = show('admin')
  await screen.findByText('Idle')
  await choose('User', 'Alice (alice@example.com)')
  await waitFor(() => expect(cells(container)).toHaveLength(1))
  fireEvent.click(container.querySelector('.mantine-Select-section button')!)
  await screen.findByText('Idle')
  get.mockImplementation(() => new Promise(() => {}))
  await choose('User', 'Bob (bob@example.com)')
  expect(usageCalls().at(-1)!.searchParams.get('email')).toBe('bob@example.com')
  expect(cells(container)).toHaveLength(3)
})

it('pages the sessions on the server', async() => {
  const many = Array.from({length: 1000}, (_, index) => ({...sessions[0]!, id: `s${index}`, serial: `n${index}`}))
  get.mockImplementation(async(url: string) => {
    const {pathname, searchParams} = new URL(url, 'http://stf')
    if (!pathname.endsWith('/usage')) {
      return answer(url)
    }
    const offset = Number(searchParams.get('offset'))
    return {sessions: offset ? sessions.slice(0, 1) : many, total: 1001}
  })
  const container = show('admin')
  await screen.findByText('Idle')
  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  await screen.findByText('n9')
  expect(cells(container)).toHaveLength(10)
  expect(screen.getByText('1001')).toBeTruthy()

  // Within the loaded sessions no request is needed
  fireEvent.click(screen.getByRole('button', {name: '2'}))
  expect(cells(container)[0]![1]).toBe('n10')
  expect(sessionCalls()).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', {name: '101'}))
  await waitFor(() => expect(cells(container).map((row) => row[1])).toEqual(['one']))
  expect(sessionCalls()[1]!.searchParams.get('offset')).toBe('1000')

  // A filter that leaves fewer pages opens the last one of them
  get.mockImplementation(async(url: string) => {
    const {pathname, searchParams} = new URL(url, 'http://stf')
    if (!pathname.endsWith('/usage')) {
      return answer(url)
    }
    return {sessions: searchParams.get('offset') === '0' ? many.slice(0, 15) : [], total: 15}
  })
  let empty = false
  const observer = new MutationObserver(() => {
    empty ||= Boolean(screen.queryByText('No sessions in this period'))
  })
  observer.observe(container, {childList: true, subtree: true})
  await choose('Device', 'One (one)')
  await waitFor(() => expect(cells(container).map((row) => row[1])).toEqual(['n10', 'n11', 'n12', 'n13', 'n14']))
  observer.disconnect()
  expect(empty).toBe(false)
})

it('asks once for a search from a late page', async() => {
  get.mockImplementation(async(url: string) => new URL(url, 'http://stf').pathname.endsWith('/usage') ?
    {sessions: sessions.slice(0, 1), total: 1001} :
    answer(url))
  show('admin')
  await screen.findByText('Idle')
  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  fireEvent.click(await screen.findByRole('button', {name: '101'}))
  await waitFor(() => expect(sessionCalls()).toHaveLength(2))
  fireEvent.change(screen.getByLabelText('Session selection'), {target: {value: 'alice'}})
  await waitFor(() => expect(sessionCalls().at(-1)!.searchParams.get('search')).toBe('alice'))
  expect(sessionCalls().map(({searchParams}) => searchParams.get('offset'))).toEqual(['0', '1000', '0'])
})

it('sorts and searches the sessions on the server', async() => {
  const container = show('admin')
  await screen.findByText('Idle')
  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  await screen.findByText('Still running')
  fireEvent.click(screen.getByRole('button', {name: 'Duration'}))
  await waitFor(() => expect(sessionCalls()).toHaveLength(2))
  expect(sessionCalls()[1]!.searchParams.get('sort')).toBe('duration')
  expect(sessionCalls()[1]!.searchParams.get('order')).toBe('asc')

  fireEvent.change(screen.getByLabelText('Session selection'), {target: {value: 'a'}})
  fireEvent.change(screen.getByLabelText('Session selection'), {target: {value: 'alice'}})
  await waitFor(() => expect(sessionCalls().at(-1)!.searchParams.get('search')).toBe('alice'))
  await waitFor(() => expect(container.querySelector('[aria-busy=true]')).toBeNull())
  expect(sessionCalls().map(({searchParams}) => searchParams.get('search'))).not.toContain('a')
  expect(Object.fromEntries(sessionCalls().at(-1)!.searchParams)).toMatchObject({sort: 'duration', offset: '0'})
  expect(cells(container).map((row) => row[2])).toEqual(['Alice'])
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
  await waitFor(() => expect(sessionCalls().at(-1)!.search).toMatch(/search=alice/))
  await waitFor(() => expect(container.querySelector('[aria-busy=true]')).toBeNull())
  expect(usageCalls()).toHaveLength(2)
  expect(sessionCalls().at(-1)!.searchParams.get('from')).toBe(usageCalls()[1]!.searchParams.get('from'))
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
  answerFirst({totals: allTotals})
  await Promise.resolve()
  expect(within(container).queryByText('Acme Two')).toBeNull()
  expect(screen.getByText('Acme One')).toBeTruthy()
})

it('still shows the usage when the device list fails, and says why when the usage fails', async() => {
  get.mockImplementation((url: string) => url.startsWith('/api/v1/devices') ?
    Promise.reject(new Error('no devices')) :
    Promise.resolve(answer(url)))
  show('admin')
  await screen.findByText('Acme Two')
  expect(screen.getByText(/devices without sessions are missing/)).toBeTruthy()

  get.mockImplementation(() => Promise.reject(new Error('database is down')))
  fireEvent.click(screen.getByRole('button', {name: 'Refresh'}))
  await screen.findByText('database is down')
})

it('says why the sessions could not be loaded', async() => {
  const container = show('admin')
  await screen.findByText('Idle')
  fireEvent.click(screen.getByRole('tab', {name: 'Sessions'}))
  await screen.findByText('Still running')
  get.mockImplementationOnce(() => Promise.reject(new Error('too slow')))
  fireEvent.click(screen.getByRole('button', {name: 'Duration'}))
  await screen.findByText('too slow')
  // The table is still there to try again
  fireEvent.change(screen.getByLabelText('Session selection'), {target: {value: 'bob'}})
  await waitFor(() => expect(cells(container).map((row) => row[2])).toEqual(['Bob']))
  expect(screen.queryByText('too slow')).toBeNull()
})
