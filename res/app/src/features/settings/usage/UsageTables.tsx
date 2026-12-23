import {useMemo, useState} from 'react'
import {Badge, Stack, Tabs, Text} from '@mantine/core'
import {IconDeviceMobile, IconHistory, IconUser} from '@tabler/icons-react'
import {getDuration} from '@/core/common'
import {formatDate, useDateFormat} from '@/core/date-format'
import {gettext, useTranslation} from '@/core/i18n'
import type {UsageSession} from '@/core/usage-api'
import {tableDataDefaults, toggleSort, type TableData} from '@/ui/table-model'
import {ObjectsTable, type ObjectsColumn} from '../groups/shared/ObjectsTable'
import {
  deviceName
  , deviceTotals
  , formatShare
  , sessionMs
  , userTotals
  , type DeviceTotal
  , type KnownDevice
  , type UsageWindow
  , type UserTotal
} from './usage-stats'

// The table search skips keys that start with $, so it matches only the visible texts
interface DeviceRow {
  device: string
  serial: string
  $total: DeviceTotal
}

interface UserRow {
  name: string
  email: string
  $total: UserTotal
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
const ownSessionColumns: ObjectsColumn<SessionRow>[] = [deviceColumn, serialColumn, ...sessionTimeColumns]
const sessionColumns: ObjectsColumn<SessionRow>[] =
  [deviceColumn, serialColumn, nameColumn, emailColumn, ...sessionTimeColumns]

const ownDeviceDefaults = descendingBy(ownDeviceColumns, timeColumn.name)
const deviceDefaults = descendingBy(deviceColumns, timeColumn.name)
const userDefaults = descendingBy(userColumns, timeColumn.name)
const ownSessionDefaults = descendingBy(ownSessionColumns, 'Start')
const sessionDefaults = descendingBy(sessionColumns, 'Start')

function DevicesTable({everyone, sessions, window, known}: {
  everyone: boolean
  sessions: UsageSession[]
  window: UsageWindow
  known: KnownDevice[]
}) {
  const {t} = useTranslation()
  const rows = useMemo(
    () => deviceTotals(sessions, window, known)
      .map((total): DeviceRow => ({device: total.device, serial: total.serial, $total: total}))
    , [sessions, window, known]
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

function UsersTable({sessions, window}: {sessions: UsageSession[], window: UsageWindow}) {
  const {t} = useTranslation()
  const rows = useMemo(
    () => userTotals(sessions, window).map((total): UserRow => ({
      name: total.email === null ? t('Deleted users') : total.name || ''
      , email: total.email || ''
      , $total: total
    }))
    , [sessions, window, t]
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

function SessionsTable({everyone, sessions}: {everyone: boolean, sessions: UsageSession[]}) {
  const {t} = useTranslation()
  const rows = useMemo(
    () => sessions.map((session): SessionRow => ({
      device: deviceName(session)
      , serial: session.serial
      , name: session.email === null ? t('Deleted user') : session.name || ''
      , email: session.email || ''
      , $session: session
    }))
    , [sessions, t]
  )
  return (
    <ObjectsTable
      rows={rows}
      rowKey={(row) => row.$session.id}
      columns={everyone ? sessionColumns : ownSessionColumns}
      settingKey={everyone ? 'usageSessionData' : 'ownUsageSessionData'}
      defaultData={everyone ? sessionDefaults : ownSessionDefaults}
      searchLabel={t('Session selection')}
      emptyMessage={t('No sessions in this period')}
      emptyIcon={<IconHistory size={30} />}
      withSelection={false}
      withAllPerPage={false}
    />
  )
}

export function UsageTables({everyone, sessions, window, known}: {
  everyone: boolean
  sessions: UsageSession[]
  window: UsageWindow
  // Devices to list even if they have no session
  known: KnownDevice[]
}) {
  const {t} = useTranslation()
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
        <DevicesTable key={String(everyone)} {...{everyone, sessions, window, known}} />
      </Tabs.Panel>
      {everyone && (
        <Tabs.Panel value='users' className='usage-users'>
          <UsersTable sessions={sessions} window={window} />
        </Tabs.Panel>
      )}
      <Tabs.Panel value='sessions' className='usage-sessions'>
        <SessionsTable key={String(everyone)} everyone={everyone} sessions={sessions} />
      </Tabs.Panel>
    </Tabs>
  )
}
