import {useMemo, useState} from 'react'
import {useDebouncedValue} from '@mantine/hooks'
import {Alert, Badge, Loader, Stack, Tabs, Text} from '@mantine/core'
import {IconDeviceMobile, IconHistory, IconUser} from '@tabler/icons-react'
import {getDuration} from '@/core/common'
import {formatDate, useDateFormat} from '@/core/date-format'
import {gettext, useTranslation} from '@/core/i18n'
import {
  usageApi
  , type UsageFilters
  , type UsagePage
  , type UsageQuery
  , type UsageSession
  , type UsageSortKey
  , type UsageTotals
  , type UserUsageTotal
} from '@/core/usage-api'
import {errorMessage} from '@/ui/modals'
import {tableDataDefaults, toggleSort, type TableData} from '@/ui/table-model'
import {ObjectsTable, type ObjectsColumn, type TableView} from '../groups/shared/ObjectsTable'
import {
  deviceName
  , deviceTotals
  , formatShare
  , sessionMs
  , type DeviceTotal
  , type KnownDevice
  , type UsageWindow
} from './usage-stats'
import {useLatest} from './use-usage'

// The table search skips keys that start with $, so it matches only the visible texts
interface DeviceRow {
  device: string
  serial: string
  $total: DeviceTotal
}

interface UserRow {
  name: string
  email: string
  $total: UserUsageTotal & {ms: number}
}

interface SessionRow {
  device: string
  serial: string
  name: string
  email: string
  $session: UsageSession
}

function descendingBy<T>(columns: ObjectsColumn<T>[], name: string): TableData {
  const index = columns.findIndex((column) => column.name === name)
  return toggleSort(tableDataDefaults(columns.map((column) => ({name: column.name})), index), index)
}

const deviceColumn: ObjectsColumn<{device: string}> =
  {name: gettext('Device'), render: (row) => row.device, sortValue: (row) => row.device}
const serialColumn: ObjectsColumn<{serial: string}> =
  {name: gettext('Serial'), render: (row) => row.serial, sortValue: (row) => row.serial}
const nameColumn: ObjectsColumn<{name: string}> =
  {name: gettext('Name'), render: (row) => row.name, sortValue: (row) => row.name}
const emailColumn: ObjectsColumn<{email: string}> =
  {name: gettext('Email'), render: (row) => row.email, sortValue: (row) => row.email}

interface TotalRow {
  $total: {sessions: number, ms: number}
}

const sessionsColumn: ObjectsColumn<TotalRow> =
  {name: gettext('Sessions'), render: (row) => row.$total.sessions, sortValue: (row) => row.$total.sessions}
const timeColumn: ObjectsColumn<TotalRow> =
  {name: gettext('Time in period'), render: (row) => getDuration(row.$total.ms), sortValue: (row) => row.$total.ms}

const deviceUsersColumn: ObjectsColumn<DeviceRow> =
  {name: gettext('Users'), render: (row) => row.$total.users, sortValue: (row) => row.$total.users}
const shareColumn: ObjectsColumn<DeviceRow> = {
  name: gettext('Share of period')
  , render: (row) => formatShare(row.$total.share)
  , sortValue: (row) => row.$total.share
}

const ownDeviceColumns: ObjectsColumn<DeviceRow>[] =
  [deviceColumn, serialColumn, sessionsColumn, timeColumn, shareColumn]
const deviceColumns: ObjectsColumn<DeviceRow>[] =
  [deviceColumn, serialColumn, sessionsColumn, deviceUsersColumn, timeColumn, shareColumn]

const userColumns: ObjectsColumn<UserRow>[] = [
  nameColumn
  , emailColumn
  , sessionsColumn
  , {name: gettext('Devices'), render: (row) => row.$total.devices, sortValue: (row) => row.$total.devices}
  , timeColumn
]

function SessionEnd({session}: {session: UsageSession}) {
  const {t} = useTranslation()
  const format = useDateFormat()
  return session.end ?
    formatDate(session.end, format) :
    <Badge size='sm' variant='light' color='green'>{t('Still running')}</Badge>
}

function SessionStart({session}: {session: UsageSession}) {
  return formatDate(session.start, useDateFormat())
}

const sessionTimeColumns: ObjectsColumn<SessionRow>[] = [
  {
    name: gettext('Start')
    , render: (row) => <SessionStart session={row.$session} />
    , sortValue: (row) => Date.parse(row.$session.start)
  }
  , {
    name: gettext('End')
    , render: (row) => <SessionEnd session={row.$session} />
    , sortValue: (row) => row.$session.end ? Date.parse(row.$session.end) : Number.MAX_SAFE_INTEGER
  }
  , {
    name: gettext('Duration')
    , render: (row) => getDuration(sessionMs(row.$session))
    , sortValue: (row) => row.$session.durationSeconds
  }
]
const sessionSortKeys: Record<string, UsageSortKey> = {
  Device: 'device'
  , Serial: 'serial'
  , Name: 'name'
  , Email: 'email'
  , Start: 'start'
  , End: 'end'
  , Duration: 'duration'
}
const ownSessionColumns: ObjectsColumn<SessionRow>[] = [deviceColumn, serialColumn, ...sessionTimeColumns]
const sessionColumns: ObjectsColumn<SessionRow>[] =
  [deviceColumn, serialColumn, nameColumn, emailColumn, ...sessionTimeColumns]

const ownDeviceDefaults = descendingBy(ownDeviceColumns, timeColumn.name)
const deviceDefaults = descendingBy(deviceColumns, timeColumn.name)
const userDefaults = descendingBy(userColumns, timeColumn.name)
const ownSessionDefaults = descendingBy(ownSessionColumns, 'Start')
const sessionDefaults = descendingBy(sessionColumns, 'Start')

function DevicesTable({everyone, totals, window, known}: {
  everyone: boolean
  totals: UsageTotals
  window: UsageWindow
  known: KnownDevice[]
}) {
  const {t} = useTranslation()
  const rows = useMemo(
    () => deviceTotals(totals.devices, window, known)
      .map((total): DeviceRow => ({device: total.device, serial: total.serial, $total: total}))
    , [totals, window, known]
  )
  return (
    <Stack gap='sm'>
      <ObjectsTable
        rows={rows}
        rowKey={(row) => row.serial}
        columns={everyone ? deviceColumns : ownDeviceColumns}
        settingKey={everyone ? 'usageDeviceData' : 'ownUsageDeviceData'}
        defaultData={everyone ? deviceDefaults : ownDeviceDefaults}
        searchLabel={t('Device selection')}
        emptyMessage={t('No Devices')}
        emptyIcon={<IconDeviceMobile size={30} />}
        withSelection={false}
        withAllPerPage={false}
      />
      <Text size='xs' c='dimmed'>
        {t('Share of period is the part of the whole period, day and night, in which the device was in use. Time when a device was offline is not recorded and counts as not used.')}
      </Text>
    </Stack>
  )
}

function UsersTable({totals}: {totals: UsageTotals}) {
  const {t} = useTranslation()
  const rows = useMemo(
    () => totals.users.map((total): UserRow => ({
      name: total.email === null ? t('Deleted users') : total.name || ''
      , email: total.email || ''
      , $total: {...total, ms: total.seconds * 1000}
    }))
    , [totals, t]
  )
  return (
    <ObjectsTable
      rows={rows}
      rowKey={(row) => row.email}
      columns={userColumns}
      settingKey='usageUserData'
      defaultData={userDefaults}
      searchLabel={t('User selection')}
      emptyMessage={t('No Users')}
      emptyIcon={<IconUser size={30} />}
      withSelection={false}
      withAllPerPage={false}
    />
  )
}

const noRows: SessionRow[] = []

// Loaded at once, so that most page changes need no request. A multiple of every page size.
const sessionBlock = 1000

interface SessionsRequest {
  query: UsageQuery
  filters: UsageFilters
  page: UsagePage
}

function loadSessions({query, filters, page}: SessionsRequest) {
  return usageApi.getSessions(query, filters, page)
}

function SessionsTable({query, filters}: {query: UsageQuery, filters: UsageFilters}) {
  const {t} = useTranslation()
  const {everyone} = query
  const [view, setView] = useState<TableView | null>(null)
  const [search] = useDebouncedValue(view?.search ?? '', 300)
  // None while the search is being typed
  const sort = view?.search === search ? sessionSortKeys[view.sort] : null
  const descending = Boolean(view?.descending)
  const first = view ? (view.page - 1) * view.perPage : 0
  const offset = first - first % sessionBlock
  const request = useMemo(
    (): SessionsRequest | null => sort ?
      {query, filters, page: {search, sort, descending, offset, limit: sessionBlock}} :
      null
    , [query, filters, search, sort, descending, offset]
  )
  const latest = useLatest(request, loadSessions)
  const current = latest?.request === request ? latest : null
  const perPage = view?.perPage ?? 0
  const rows = useMemo(() => current?.value?.sessions
    .slice(first - offset, first - offset + perPage)
    .map((session): SessionRow => ({
      device: deviceName(session)
      , serial: session.serial
      , name: session.email === null ? t('Deleted user') : session.name || ''
      , email: session.email || ''
      , $session: session
    })), [current, first, offset, perPage, t])
  const [total, setTotal] = useState(0)
  if (current?.value && current.value.total !== total) {
    setTotal(current.value.total)
  }
  // Stays on screen while the next page loads, also when the open page is now after the last one
  const [shown, setShown] = useState(rows)
  if (rows && rows !== shown && (rows.length || !total)) {
    setShown(rows)
  }
  const remote = useMemo(() => ({total, onView: setView}), [total])

  return (
    <Stack gap='sm' aria-busy={!current} style={{opacity: current?.value ? 1 : 0.5}}>
      {current?.error ? <Alert variant='light' color='red'>{errorMessage(current.error)}</Alert> : null}
      <ObjectsTable
        rows={shown ?? noRows}
        rowKey={(row) => row.$session.id}
        columns={everyone ? sessionColumns : ownSessionColumns}
        settingKey={everyone ? 'usageSessionData' : 'ownUsageSessionData'}
        defaultData={everyone ? sessionDefaults : ownSessionDefaults}
        searchLabel={t('Session selection')}
        emptyMessage={shown ? t('No sessions in this period') : ''}
        emptyIcon={shown || current ? <IconHistory size={30} /> : <Loader size='sm' />}
        withSelection={false}
        withAllPerPage={false}
        remote={remote}
      />
    </Stack>
  )
}

export function UsageTables({query, filters, totals, known}: {
  query: UsageQuery
  filters: UsageFilters
  totals: UsageTotals
  // Devices to list even if they have no session
  known: KnownDevice[]
}) {
  const {t} = useTranslation()
  const {everyone} = query
  const [view, setView] = useState('devices')
  return (
    <Tabs
      value={view === 'users' && !everyone ? 'devices' : view}
      onChange={(value) => value && setView(value)}
      variant='pills'
      keepMounted={false}
    >
      <Tabs.List mb='md'>
        <Tabs.Tab value='devices' leftSection={<IconDeviceMobile size={14} />}>{t('Devices')}</Tabs.Tab>
        {everyone && <Tabs.Tab value='users' leftSection={<IconUser size={14} />}>{t('Users')}</Tabs.Tab>}
        <Tabs.Tab value='sessions' leftSection={<IconHistory size={14} />}>{t('Sessions')}</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value='devices' className='usage-devices'>
        <DevicesTable key={String(everyone)} {...{everyone, totals, known}} window={query} />
      </Tabs.Panel>
      {everyone && (
        <Tabs.Panel value='users' className='usage-users'>
          <UsersTable totals={totals} />
        </Tabs.Panel>
      )}
      <Tabs.Panel value='sessions' className='usage-sessions'>
        <SessionsTable key={String(everyone)} query={query} filters={filters} />
      </Tabs.Panel>
    </Tabs>
  )
}
