import {useEffect, useState} from 'react'
import {
  ActionIcon, Alert, Autocomplete, Badge, Button, Checkbox, Code, Group, NumberInput, Progress, SimpleGrid, Stack, Text,
  Tooltip
} from '@mantine/core'
import {
  IconActivity, IconBug, IconDownload, IconFileTypeCsv, IconFocus2, IconPlayerPlay, IconPlayerStop, IconTrash
} from '@tabler/icons-react'
import {saveAs} from 'file-saver'
import {gettext, useTranslation} from '@/core/i18n'
import {CopyButton} from '@/ui/CopyButton'
import {notifyFailure} from '@/ui/notify'
import {WidgetCard} from '@/ui/WidgetCard'
import type {PaneProps} from '../../types'
import {samplesCsv, type MonkeyResult, type PerfSample} from './monkey'
import {
  clearRun, detectForeground, fetchLog, loadPackages, resumeRun, setOptions, startMonitoring, startMonkey,
  stopMonitoring, stopMonkey, useMonkey
} from './monkey-store'
import classes from './MonkeyPane.module.css'

const results: Record<MonkeyResult, {label: string, color: string}> = {
  running: {label: gettext('Running'), color: 'blue'}
  , passed: {label: gettext('Passed'), color: 'teal'}
  , crashed: {label: gettext('Crashed'), color: 'red'}
  , anr: {label: gettext('Not responding'), color: 'orange'}
  , aborted: {label: gettext('Aborted'), color: 'red'}
  , stopped: {label: gettext('Stopped'), color: 'gray'}
}

function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`
}

function fileStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
}

function Sparkline({values}: {values: (number | null)[]}) {
  const points = values.map((value, index) => ({value, index})).filter(point => point.value !== null) as
    {value: number, index: number}[]
  if (points.length < 2) {
    return <div className={classes.sparkline} />
  }
  const max = Math.max(...points.map(point => point.value), 1)
  const last = values.length - 1 || 1
  const line = points.map(point => `${(point.index / last * 100).toFixed(2)},${(30 - point.value / max * 28).toFixed(2)}`)
  return (
    <svg className={classes.sparkline} viewBox='0 0 100 30' preserveAspectRatio='none' aria-hidden>
      <polyline points={line.join(' ')} />
    </svg>
  )
}

function Metric({label, unit, values, digits = 0, help}: {
  label: string
  unit: string
  values: (number | null)[]
  digits?: number
  help: string
}) {
  const {t} = useTranslation()
  const known = values.filter((value): value is number => value !== null)
  const latest = known.length ? known[known.length - 1]! : null
  const average = known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null
  const peak = known.length ? Math.max(...known) : null
  const format = (value: number | null) => value === null ? '–' : value.toFixed(digits)
  return (
    <div className={`${classes.metric} stf-monkey-metric`}>
      <Tooltip label={t(help)} multiline maw={260}>
        <Text size='xs' c='dimmed' fw={600} tt='uppercase'>{t(label)}</Text>
      </Tooltip>
      <Text className={classes.metricValue}>
        {format(latest)}<Text span size='sm' c='dimmed'> {unit}</Text>
      </Text>
      <Sparkline values={values} />
      <Text size='xs' c='dimmed'>
        {t('Average {{average}} · Peak {{peak}}', {average: format(average), peak: format(peak)})}
      </Text>
    </div>
  )
}

function PerformanceCard({samples, monitoring, running, canMonitor, onStart, onStop}: {
  samples: PerfSample[]
  monitoring: string | null
  running: boolean
  canMonitor: boolean
  onStart: () => void
  onStop: () => void
}) {
  const {t} = useTranslation()
  let toggle = null
  if (monitoring && !running) {
    toggle = (
      <Button size='compact-xs' variant='light' color='red' leftSection={<IconPlayerStop size={14} />}
        onClick={onStop}>
        {t('Stop monitoring')}
      </Button>
    )
  }
  else if (!monitoring) {
    toggle = (
      <Button size='compact-xs' variant='light' leftSection={<IconPlayerPlay size={14} />}
        disabled={!canMonitor} onClick={onStart}>
        {t('Monitor without monkey')}
      </Button>
    )
  }
  return (
    <WidgetCard
      className='stf-monkey-performance'
      icon={IconActivity}
      color='grape'
      title={monitoring ? t('Performance of {{app}}', {app: monitoring}) : t('Performance')}
      actions={(
        <Group gap={6} wrap='nowrap'>
          {toggle}
          <Button
            size='compact-xs'
            variant='subtle'
            leftSection={<IconFileTypeCsv size={14} />}
            disabled={!samples.length}
            onClick={() => saveAs(new Blob([samplesCsv(samples)], {type: 'text/csv'}), `performance-${fileStamp()}.csv`)}
          >
            {t('Export CSV')}
          </Button>
        </Group>
      )}
    >
      {samples.length ?
        <SimpleGrid type='container' cols={{base: 1, '520px': 2, '900px': 4}} spacing='sm'>
          <Metric label={gettext('CPU')} unit='%' values={samples.map(sample => sample.cpu)} digits={1}
            help={gettext('The app\'s share of all CPU cores between samples.')} />
          <Metric label={gettext('Memory (PSS)')} unit='MB' values={samples.map(sample => sample.memoryMb)}
            help={gettext('Proportional set size of the app\'s main process, from dumpsys meminfo.')} />
          <Metric label={gettext('Frames per second')} unit='fps' values={samples.map(sample => sample.fps)}
            digits={1}
            help={gettext('Frames the app rendered between samples. An idle screen renders none.')} />
          <Metric label={gettext('Janky frames')} unit='%' values={samples.map(sample => sample.jankyPercent)}
            digits={1}
            help={gettext('Share of frames that missed their deadline since monitoring started, from dumpsys gfxinfo.')} />
        </SimpleGrid> :
        <Text size='sm' c='dimmed'>
          {monitoring ?
            t('Collecting the first samples…') :
            t('Start a monkey test, or monitor an app while you use it, to see CPU, memory and frame stats every 3 seconds.')}
        </Text>}
    </WidgetCard>
  )
}

export default function MonkeyPane({device, control}: PaneProps) {
  const {t} = useTranslation()
  const {serial} = device
  const monkey = useMonkey(serial)
  const {options, run, foreground} = monkey
  const running = run !== null && run.endedAt === null
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    loadPackages(serial, control)
    resumeRun(serial, control)
  }, [serial, control])

  useEffect(() => {
    if (!running) {
      return undefined
    }
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])

  async function downloadLog() {
    try {
      saveAs(new Blob([await fetchLog(control)], {type: 'text/plain'}), `monkey-${fileStamp()}.log`)
    }
    catch (error) {
      notifyFailure(error)
    }
  }

  const status = run?.status
  const result = status ? results[status.result] : null
  const sent = status?.sent ?? 0

  return (
    <Stack gap='md' className='stf-monkey'>
      {monkey.error && (
        <Alert color='red' variant='light' className='stf-monkey-error' withCloseButton={false}>
          {t(monkey.error)}
        </Alert>
      )}
      <SimpleGrid type='container' cols={{base: 1, '720px': 2}} spacing='md' verticalSpacing='md'>
        <WidgetCard className='stf-monkey-setup' icon={IconBug} color='orange' title={t('Monkey test')}>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              startMonkey(serial, control)
            }}
          >
            <Stack gap='xs'>
              <Group gap='xs' align='flex-end' wrap='nowrap'>
                <Autocomplete
                  className={classes.grow}
                  size='xs'
                  label={t('Package')}
                  placeholder='com.example.app'
                  value={options.packageName}
                  data={monkey.packages}
                  disabled={running}
                  onChange={(packageName) => setOptions(serial, {packageName: packageName.trim()})}
                  limit={50}
                />
                <Tooltip label={t('Use the app on screen')}>
                  <ActionIcon size='lg' variant='light' aria-label={t('Use the app on screen')} disabled={running}
                    onClick={() => detectForeground(serial, control)}>
                    <IconFocus2 size={16} />
                  </ActionIcon>
                </Tooltip>
              </Group>
              {foreground && (
                <div className={`${classes.foreground} stf-monkey-foreground`}>
                  <Group gap={4} wrap='nowrap'>
                    <Text size='xs' c='dimmed' className={classes.foregroundLabel}>{t('Package')}</Text>
                    <Code className={classes.code}>{foreground.packageName}</Code>
                    <CopyButton value={foreground.packageName} />
                  </Group>
                  <Group gap={4} wrap='nowrap'>
                    <Text size='xs' c='dimmed' className={classes.foregroundLabel}>{t('Activity')}</Text>
                    <Code className={classes.code}>{foreground.activity}</Code>
                    <CopyButton value={foreground.activity} />
                  </Group>
                </div>
              )}
              <SimpleGrid cols={3} spacing='xs'>
                <NumberInput size='xs' label={t('Events')} min={1} max={1000000} step={100} allowDecimal={false}
                  thousandSeparator=',' value={options.events} disabled={running}
                  onChange={(value) => setOptions(serial, {events: Number(value) || 0})} />
                <NumberInput size='xs' label={t('Throttle (ms)')} min={0} max={10000} step={50} allowDecimal={false}
                  value={options.throttle} disabled={running}
                  onChange={(value) => setOptions(serial, {throttle: Number(value) || 0})} />
                <NumberInput size='xs' label={t('Seed')} placeholder={t('Random')} allowDecimal={false}
                  value={options.seed ?? ''} disabled={running}
                  onChange={(value) => setOptions(serial, {seed: value === '' ? null : Number(value)})} />
              </SimpleGrid>
              <Checkbox size='xs' label={t('Keep going after crashes and ANRs')} checked={options.ignoreErrors}
                disabled={running}
                onChange={(event) => setOptions(serial, {ignoreErrors: event.currentTarget.checked})} />
              <Group justify='flex-end' gap='xs'>
                {running ?
                  <Button size='xs' color='red' leftSection={<IconPlayerStop size={14} />}
                    onClick={() => stopMonkey(serial, control)}>
                    {t('Stop')}
                  </Button> :
                  <Button type='submit' size='xs' leftSection={<IconPlayerPlay size={14} />}
                    loading={monkey.starting} disabled={!options.packageName}>
                    {t('Start monkey')}
                  </Button>}
              </Group>
            </Stack>
          </form>
        </WidgetCard>

        <WidgetCard
          className='stf-monkey-result'
          icon={IconBug}
          color={result?.color ?? 'gray'}
          title={t('Result')}
          actions={(
            <Group gap={6} wrap='nowrap'>
              <Button size='compact-xs' variant='subtle' leftSection={<IconDownload size={14} />} disabled={!run}
                onClick={downloadLog}>
                {t('Download log')}
              </Button>
              <Button size='compact-xs' variant='subtle' color='red' leftSection={<IconTrash size={14} />}
                disabled={!run || running} onClick={() => clearRun(serial)}>
                {t('Clear')}
              </Button>
            </Group>
          )}
        >
          {run && status && result ?
            <Stack gap='xs'>
              <Group justify='space-between'>
                <Group gap='xs'>
                  <Badge color={result.color} variant='light' className='stf-monkey-status'>{t(result.label)}</Badge>
                  <Code>{run.packageName}</Code>
                </Group>
                <Text size='xs' c='dimmed'>{duration((run.endedAt ?? now) - run.startedAt)}</Text>
              </Group>
              <Progress value={Math.min(100, sent / run.events * 100)} color={result.color}
                animated={running} striped={running} />
              <Text size='xs' c='dimmed'>
                {t('{{sent}} of {{total}} events', {sent: sent.toLocaleString(), total: run.events.toLocaleString()})}
                {status.seed !== null && <> · {t('Seed {{seed}}', {seed: status.seed})}</>}
              </Text>
              {running && (
                <Text size='xs' c='dimmed'>{t('Monkey reports progress every 100 events.')}</Text>
              )}
              {status.issues.map(issue => (
                <Code block key={issue} className={`${classes.issue} stf-monkey-issue`}>{issue}</Code>
              ))}
              {status.result === 'passed' && !status.issues.length && (
                <Text size='sm' c='teal'>{t('No crashes or ANRs.')}</Text>
              )}
              {status.seed !== null && !running && (
                <Text size='xs' c='dimmed'>{t('Run again with the same seed to repeat these exact events.')}</Text>
              )}
            </Stack> :
            <Text size='sm' c='dimmed'>
              {t('Monkey sends random taps, swipes and key presses to one app and reports any crash or ANR.')}
            </Text>}
        </WidgetCard>
      </SimpleGrid>

      <PerformanceCard
        samples={monkey.samples}
        monitoring={monkey.monitoring}
        running={running}
        canMonitor={Boolean(options.packageName)}
        onStart={() => startMonitoring(serial, control)}
        onStop={() => stopMonitoring(serial)}
      />
    </Stack>
  )
}
