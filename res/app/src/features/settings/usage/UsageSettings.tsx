import {useMemo, useState} from 'react'
import {
  Alert
  , Button
  , Center
  , Group
  , Loader
  , SegmentedControl
  , Select
  , SimpleGrid
  , Stack
  , Text
  , TextInput
} from '@mantine/core'
import {IconDownload, IconHistory, IconRefresh} from '@tabler/icons-react'
import {isAdmin} from '@/core/app-state'
import {getDuration} from '@/core/common'
import {formatDate, fromDatetimeLocal, toDatetimeLocal, useDateFormat} from '@/core/date-format'
import {gettext, useTranslation} from '@/core/i18n'
import {
  usageApi
  , type UsageQuery
  , type UsageTotals
  , type UserUsageTotal
} from '@/core/usage-api'
import {errorMessage} from '@/ui/modals'
import {WidgetCard} from '@/ui/WidgetCard'
import {
  deviceName
  , lastDays
  , maxRangeDays
  , untilNow
  , validateRange
  , type KnownDevice
  , type UsageWindow
} from './usage-stats'
import {UsageTables} from './UsageTables'
import {
  loadFiltered
  , loadOverview
  , noFilters
  , useLatest
  , type FilteredQuery
} from './use-usage'

const customPeriod = 'custom'
const defaultPeriod = '7'
const periods = [
  {value: '1', label: gettext('Last 24 hours')}
  , {value: defaultPeriod, label: gettext('Last 7 days')}
  , {value: '30', label: gettext('Last 30 days')}
  , {value: '90', label: gettext('Last 90 days')}
  , {value: customPeriod, label: gettext('Custom range')}
]

const noDevices: KnownDevice[] = []

interface Option {
  value: string
  label: string
}

// A selected value stays in the list even when the period has no session for it
function toOptions(labels: Map<string, string>, selected: string | null): Option[] {
  if (selected && !labels.has(selected)) {
    labels.set(selected, selected)
  }
  return [...labels]
    .map(([value, label]) => ({value, label}))
    .sort((a, b) => a.label.localeCompare(b.label))
}

function labelled(name: string | null, id: string): string {
  return name && name !== id ? `${name} (${id})` : id
}

function userOptions(users: UserUsageTotal[], selected: string | null): Option[] {
  const labels = new Map<string, string>()
  for (const {email, name} of users) {
    if (email) {
      labels.set(email, labelled(name, email))
    }
  }
  return toOptions(labels, selected)
}

function deviceOptions(devices: KnownDevice[], selected: string | null): Option[] {
  const labels = new Map<string, string>()
  for (const device of devices) {
    if (device.model || !labels.has(device.serial)) {
      labels.set(device.serial, labelled(deviceName(device), device.serial))
    }
  }
  return toOptions(labels, selected)
}

function CustomRange({range, onChange, reason}: {
  range: UsageWindow
  onChange: (range: UsageWindow) => void
  reason: string
}) {
  const {t} = useTranslation()
  return (
    <div>
      <SimpleGrid cols={{base: 1, sm: 2}} spacing='md'>
        <TextInput
          type='datetime-local'
          name='usageFrom'
          step={1}
          label={t('From')}
          value={toDatetimeLocal(range.from)}
          onChange={(event) => onChange({...range, from: fromDatetimeLocal(event.currentTarget.value)})}
        />
        <TextInput
          type='datetime-local'
          name='usageTo'
          step={1}
          label={t('To')}
          value={toDatetimeLocal(range.to)}
          onChange={(event) => onChange({...range, to: fromDatetimeLocal(event.currentTarget.value)})}
        />
      </SimpleGrid>
      {reason && <Text size='sm' c='red' mt='xs' className='usage-range-error'>{t(reason, {days: maxRangeDays})}</Text>}
    </div>
  )
}

function UsageReport({query, filters, totals, devices}: FilteredQuery & {
  totals: UsageTotals
  // Null when the list could not be loaded
  devices: KnownDevice[] | null
}) {
  const {t} = useTranslation()
  const dateFormat = useDateFormat()
  const {email, serial} = filters
  // Devices that one user did not use are not idle, so they are left out
  const known = useMemo(
    () => email || !devices ? noDevices : devices.filter((device) => !serial || device.serial === serial)
    , [devices, email, serial]
  )

  return (
    <Stack gap='md'>
      <Group gap='lg' className='usage-summary'>
        <Text size='sm'>{formatDate(query.from, dateFormat)} – {formatDate(query.to, dateFormat)}</Text>
        <Text size='sm'>{t('Sessions')}: <b>{totals.sessions}</b></Text>
        <Text size='sm'>{t('Time in period')}: <b>{getDuration(totals.seconds * 1000)}</b></Text>
      </Group>
      {!devices && (
        <Alert variant='light' color='yellow'>
          {t('The device list could not be loaded, so devices without sessions are missing here')}
        </Alert>
      )}
      <UsageTables query={query} filters={filters} totals={totals} known={known} />
    </Stack>
  )
}

export default function UsageSettings() {
  const {t} = useTranslation()
  const admin = isAdmin()
  const [period, setPeriod] = useState(defaultPeriod)
  const [query, setQuery] = useState<UsageQuery>(
    () => ({everyone: admin, ...lastDays(Number(defaultPeriod), new Date())})
  )
  const [range, setRange] = useState<UsageWindow>(query)
  const [filters, setFilters] = useState(noFilters)
  const filtered = useMemo(
    (): FilteredQuery | null => filters.email || filters.serial ? {query, filters} : null
    , [query, filters]
  )
  // Without filters, for the choices of the filters too
  const overview = useLatest(query, loadOverview)
  const selection = useLatest(filtered, loadFiltered)
  // Kept on screen while it reloads, so the open table keeps its search and page
  const result = overview?.request.everyone === query.everyone ? overview : null
  const loading = overview?.request !== query || (filtered !== null && selection?.request !== filtered)
  const current = filtered && selection?.request === filtered ? selection : null
  const failed = [result, current].find((loaded) => loaded?.error)
  let report = result?.value && {query: result.request, filters: noFilters, ...result.value}
  if (report && filtered && selection?.value && selection.request.query.everyone === query.everyone) {
    report = {...report, ...selection.request, totals: selection.value}
  }
  const custom = period === customPeriod
  const reason = custom ? validateRange(range, new Date()) : ''
  const users = useMemo(
    () => userOptions(result?.value?.totals.users || [], filters.email)
    , [result, filters.email]
  )
  const devices = useMemo(
    () => deviceOptions([...result?.value?.devices || [], ...result?.value?.totals.devices || []], filters.serial)
    , [result, filters.serial]
  )

  function selectPeriod(value: string) {
    setPeriod(value)
    if (value === customPeriod) {
      setRange({from: query.from, to: query.to})
      return
    }
    setQuery({everyone: query.everyone, ...lastDays(Number(value), new Date())})
  }

  function selectScope(everyone: boolean) {
    setFilters(noFilters)
    setQuery({...query, everyone})
  }

  function applyRange() {
    setQuery({everyone: query.everyone, ...untilNow(range, new Date())})
  }

  return (
    <WidgetCard
      className='stf-usage'
      icon={IconHistory}
      title={t('Device usage')}
    >
      <Stack gap='md'>
        {admin && (
          <SegmentedControl
            size='xs'
            className='usage-scope'
            style={{alignSelf: 'flex-start'}}
            aria-label={t('Whose sessions to show')}
            value={query.everyone ? 'all' : 'own'}
            onChange={(value) => selectScope(value === 'all')}
            data={[{value: 'own', label: t('My sessions')}, {value: 'all', label: t('All users')}]}
          />
        )}
        <SimpleGrid cols={{base: 1, sm: query.everyone ? 3 : 2}} spacing='md'>
          <Select
            label={t('Period')}
            name='usagePeriod'
            allowDeselect={false}
            data={periods.map(({value, label}) => ({value, label: t(label)}))}
            value={period}
            onChange={(value) => value && selectPeriod(value)}
          />
          {query.everyone && (
            <Select
              label={t('User')}
              name='usageUser'
              placeholder={t('All users')}
              searchable
              clearable
              limit={100}
              data={users}
              value={filters.email}
              onChange={(email) => setFilters({...filters, email})}
            />
          )}
          <Select
            label={t('Device')}
            name='usageDevice'
            placeholder={t('All devices')}
            searchable
            clearable
            limit={100}
            data={devices}
            value={filters.serial}
            onChange={(serial) => setFilters({...filters, serial})}
          />
        </SimpleGrid>
        {custom && <CustomRange range={range} onChange={setRange} reason={reason} />}
        <Group gap='sm'>
          {custom ? (
            <Button size='xs' variant='filled' loading={loading} disabled={reason !== ''} onClick={applyRange}>
              {t('Apply')}
            </Button>
          ) : (
            <Button
              size='xs'
              loading={loading}
              leftSection={<IconRefresh size={14} />}
              onClick={() => selectPeriod(period)}
            >
              {t('Refresh')}
            </Button>
          )}
          <Button
            size='xs'
            component='a'
            className='usage-csv'
            href={usageApi.csvUrl(query, filters)}
            download
            leftSection={<IconDownload size={14} />}
          >
            {t('Download CSV')}
          </Button>
          <Text size='xs' c='dimmed'>
            {t('The CSV file has the full duration of each session, including any part outside the period.')}
          </Text>
        </Group>
        {failed && <Alert variant='light' color='red'>{errorMessage(failed.error)}</Alert>}
        {!failed && !report && <Center p='xl'><Loader size='sm' /></Center>}
        {!failed && report && (
          <div aria-busy={loading} style={{opacity: loading ? 0.5 : 1}}>
            <UsageReport {...report} />
          </div>
        )}
      </Stack>
    </WidgetCard>
  )
}
