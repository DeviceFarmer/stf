import {lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type RefObject} from 'react'
import {useNavigate, useParams, useSearchParams} from 'react-router'
import {
  Alert
  , Box
  , Button
  , Center
  , Group
  , Loader
  , Modal
  , ScrollArea
  , Stack
  , Tabs
  , Text
  , Title
} from '@mantine/core'
import {
  IconBolt
  , IconCamera
  , IconFolderOpen
  , IconGauge
  , IconInfoCircle
  , IconListDetails
  , IconLogout
  , IconRefresh
  , IconRoute
  , IconScanEye
  , IconSitemap
} from '@tabler/icons-react'
import {createControl, type Control} from '@/core/control'
import {getTrackerConnectionId, onTrackersReloaded, useDevice} from '@/core/devices/store'
import {canReleaseWithoutWorker, hasControlAccess, isAutomated, leftByItself, likelyLeaveReason} from '@/core/devices/enhance'
import type {Device, DeviceOwner} from '@/core/devices/types'
import {inviteDevice, releaseDevice} from '@/core/group'
import {currentUser} from '@/core/user'
import {gettext, translate, useTranslation} from '@/core/i18n'
import {setSetting, useSetting} from '@/core/settings'
import {useSocketConnected} from '@/core/socket'
import {basicMode, useStandalone} from '@/ui/modes'
import {usePageTitle} from '@/ui/page-title'
import {stateColor} from '@/ui/device-state'
import {DeviceImage} from '@/ui/DeviceImage'
import {notifyFailure} from '@/ui/notify'
import {confirmReleaseReservation} from '@/ui/release-reservation'
import {ChunkLoadBoundary} from '@/ui/version-update'
import {reportStandaloneSession} from '../device-list/standalone-session'
import {ControlRedirect} from './ControlRedirect'
import {useRebootRestore} from './use-reboot-restore'
import DeviceControlPanel from './device-control/DeviceControlPanel'
import {useDeviceActions} from './device-control/use-device-actions'
import type {PaneProps} from './types'
import classes from './ControlPage.module.css'

interface PaneDefinition {
  id: string
  title: string
  icon: ComponentType<{size?: number}>
  component: ComponentType<PaneProps>
  fill?: boolean
}

export const panes: PaneDefinition[] = [
  {
    id: 'dashboard'
    , title: gettext('Dashboard')
    , icon: IconGauge
    , component: lazy(() => import('./panes/dashboard/DashboardPane'))
  }
  , {
    id: 'logs'
    , title: gettext('Logs')
    , icon: IconListDetails
    , component: lazy(() => import('./panes/logs/LogsPane'))
    , fill: true
  }
  , {
    id: 'screenshots'
    , title: gettext('Screenshots')
    , icon: IconCamera
    , component: lazy(() => import('./panes/screenshots/ScreenshotsPane'))
  }
  , {
    id: 'inspector'
    , title: gettext('Inspector')
    , icon: IconScanEye
    , component: lazy(() => import('./panes/inspector/InspectorPane'))
    , fill: true
  }
  , {
    id: 'automation'
    , title: gettext('Automation')
    , icon: IconRoute
    , component: lazy(() => import('./panes/automation/AutomationPane'))
  }
  , {
    id: 'advanced'
    , title: gettext('Advanced')
    , icon: IconBolt
    , component: lazy(() => import('./panes/advanced/AdvancedPane'))
  }
  , {
    id: 'explorer'
    , title: gettext('File Explorer')
    , icon: IconFolderOpen
    , component: lazy(() => import('./panes/explorer/ExplorerPane'))
  }
  , {
    id: 'info'
    , title: gettext('Info')
    , icon: IconInfoCircle
    , component: lazy(() => import('./panes/info/InfoPane'))
  }
]

export function panesFor(device: Device): PaneDefinition[] {
  if (device.platform !== 'iOS') {
    return panes
  }
  return panes.filter(pane => ['dashboard', 'screenshots', 'info'].includes(pane.id) ||
    (pane.id === 'logs' && device.ios?.logs === true) ||
    (pane.id === 'inspector' && device.ios?.inspectable === true))
}

function DeviceLostModal({device, control, reconnecting, onReconnect, onStop, onLeave, onDismiss}: {
  device: Device
  control: Control
  reconnecting?: boolean
  onReconnect: () => void
  onStop: () => void
  onLeave: () => void
  onDismiss: () => void
}) {
  const {t} = useTranslation()
  const {stopUsing} = useDeviceActions(device, control)
  const connected = useSocketConnected()
  // Still this user's own device, or kept for them until it is back
  const canStop = connected && !isAutomated(device) &&
    ((device.using && !control.readOnly) || canReleaseWithoutWorker(device))
  return (
    <Modal
      opened
      onClose={onDismiss}
      centered
      title={<Text fw={600} c='red'>{t('Device was disconnected')}</Text>}
    >
      <Stack align='center' gap='sm' className='stf-fatal-message'>
        <Text fw={500} ta='center'>{likelyLeaveReason(device.likelyLeaveReason)}</Text>
        <DeviceImage src={device.enhancedImage120} w={96} h={96} alt='' />
        <Text fw={600}>{device.enhancedName}</Text>
        <Text c={stateColor(device.state)} fw={500}>{t(device.enhancedStatePassive)}</Text>
        <Group justify='space-between' w='100%' mt='md'>
          <Button
            leftSection={<IconRefresh size={16} />}
            loading={Boolean(reconnecting)}
            disabled={!connected || !(device.usable || device.adminAccess) || isAutomated(device)}
            onClick={onReconnect}
          >
            {t('Try to reconnect')}
          </Button>
          <Button variant='default' leftSection={<IconSitemap size={16} />} onClick={onLeave}>
            {t('Go to Device List')}
          </Button>
          {canStop && (
            <Button
              variant='light'
              color='red'
              fullWidth
              leftSection={<IconLogout size={16} />}
              onClick={() => {
                onStop()
                stopUsing(device)
              }}
            >
              {t('Stop Using')}
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  )
}

function ControlWorkspace({device, control}: PaneProps) {
  const {t} = useTranslation()
  const [activePane, setActivePane] = useSetting<string>('controlActivePane', 'dashboard')
  const screen = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState<number>()
  const visiblePanes = panesFor(device)
  const selectedPane = visiblePanes.some((pane) => pane.id === activePane) ? activePane : 'dashboard'
  const current = control.readOnly ? 'info' : selectedPane

  return (
    <div className={classes.workspace}>
      <div ref={screen} className={classes.screen} style={{flexBasis: width}}>
        <DeviceControlPanel device={device} control={control} />
      </div>
      <div
        className={classes.handle}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (screen.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
            setWidth(Math.max(0, event.clientX - screen.current.getBoundingClientRect().left))
          }
        }}
        role='separator'
        aria-orientation='vertical'
      />
      <Tabs
        value={current}
        onChange={(value) => value && setActivePane(value)}
        keepMounted={false}
        className={classes.tabs}
        variant='outline'
      >
        <Tabs.List className={classes.tabList}>
          {visiblePanes.map(({id, title, icon: Icon}) => (
            <Tabs.Tab key={id} value={id} disabled={control.readOnly && id !== 'info'} leftSection={<Icon size={16} />}>
              {t(title)}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {visiblePanes.map(({id, component: Pane, fill}) => {
          const content = (
            <ChunkLoadBoundary>
              <Suspense fallback={<Center p='xl'><Loader /></Center>}>
                <Pane device={device} control={control} />
              </Suspense>
            </ChunkLoadBoundary>
          )
          return (
            <Tabs.Panel key={id} value={id} className={classes.panel}>
              {fill ?
                <Box p='md' className={classes.fill}>{content}</Box> :
                <ScrollArea h='100%' type='auto'>
                  <Box p='md'>{content}</Box>
                </ScrollArea>}
            </Tabs.Panel>
          )
        })}
      </Tabs>
    </div>
  )
}

export default function ControlPage() {
  const {serial} = useParams()
  return <ControlSession key={serial} />
}

interface Recovery {
  connection: number
  channel: string
  reservationId: string | undefined
  controller: AbortController
  restoringSocket: boolean
  pending: boolean
  refusedWhileFree?: boolean
  acknowledgedId?: string
}

function cancelRecovery(recovery: RefObject<Recovery | null>) {
  recovery.current?.controller.abort()
  recovery.current = null
}

function manualSession(device?: Device): {channel: string, reservationId: string, owner: DeviceOwner} | null {
  return device?.owner?.reservationId ? {
    channel: device.channel
    , reservationId: device.owner.reservationId
    , owner: device.owner
  } : null
}

function isOnline(device: Device | undefined): device is Device {
  return Boolean(device?.present && device.status === 3 && device.ready)
}

function isMine(device: Device): boolean {
  return Boolean(device.owner && device.owner.email === currentUser.email)
}

/**
 * The session was lost because the device went away, as in a reboot or a provider restart, rather
 * than because someone kicked, released or took it. As in useRebootRestore, a reboot can look
 * online by the time it is seen, from a background tab.
 */
function wentAway(device: Device | undefined, joined: Device | null): boolean {
  return !isOnline(device) || leftByItself(device.likelyLeaveReason) ||
    Boolean(device.claimedByYou) || Boolean(joined && device.channel !== joined.channel)
}

/** The same user still holds the device that a session was opened on. */
function sameOwner(device: Device, joined: Device | null): boolean {
  return Boolean(device.owner && joined?.owner && device.owner.email === joined.owner.email)
}

const initialConnectTimeoutMs = 20000

function ControlSession() {
  const {serial} = useParams()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const watchMode = searchParams.get('mode') === 'watch'
  const sessionActive = useRef(false)
  const {t} = useTranslation()
  const standalone = useStandalone()
  const {device, loading, error} = useDevice(serial)
  const connected = useSocketConnected()
  const currentDevice = useRef(device)
  const [joined, setJoined] = useState<Device | null>(null)
  const [lost, setLost] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const [recoveryEpoch, setRecoveryEpoch] = useState(0)
  const needsSocketRecovery = useRef(false)
  // The phone may reload before the list, or both may trigger recovery in the same commit.
  const recovery = useRef<Recovery | null>(null)
  // This tab controls someone else's device as an administrator, without holding it. Such a
  // session is only ever rebound, never turned into an invite that would claim the device, and it
  // ends for good when it is lost.
  const [adminHeld, setAdminHeld] = useState(false)
  // The same as last committed, for effects that must know it at the moment a session is lost
  const adminHeldRef = useRef(false)
  useLayoutEffect(() => {
    adminHeldRef.current = adminHeld
  }, [adminHeld])
  // This tab lost its session and nobody clicked to recover it since; stays set when the lost
  // dialog is dismissed
  const sessionLost = useRef(false)
  // Whether recovery without a click is still allowed. A session lost while the device stayed
  // (kicked, released, taken by someone else) turns it off until the user clicks Use or Try to
  // reconnect. One lost because the device went away (a reboot, a provider restart) keeps it, so
  // that the device is taken back once it returns, unless someone else is seen holding it.
  const silentRecovery = useRef(true)
  const automated = Boolean(device && isAutomated(device))
  const watching = watchMode || automated
  useLayoutEffect(() => {
    const previous = currentDevice.current
    currentDevice.current = device
    // A reboot claim can be released from another tab while the worker is down.
    if (!watching && device && !device.owner && previous?.claimedByYou && !device.claimed) {
      silentRecovery.current = false
    }
    const attempt = recovery.current
    if (!attempt) {
      return
    }
    const departed = !isOnline(device) || device.channel !== attempt.channel
    if (!connected || watching || departed || (device.owner && !isMine(device)) ||
        attempt.connection !== getTrackerConnectionId()) {
      // A new worker may come back free. Continue the interrupted socket recovery,
      // but never repeat a refusal or take a device from a new owner.
      if (attempt.restoringSocket && departed && !watching && (!device?.owner || isMine(device))) {
        needsSocketRecovery.current = true
      }
      cancelRecovery(recovery)
      setReconnecting(false)
      return
    }
    const currentId = device.owner?.reservationId
    if (currentId && attempt.acknowledgedId === currentId && attempt.reservationId !== currentId) {
      // The reply named the next lease before the tracker caught up.
      attempt.reservationId = currentId
      attempt.restoringSocket = false
      finishRecovery(device)
    }
    else if (attempt.reservationId && attempt.reservationId !== currentId &&
        (!currentId || !attempt.pending)) {
      cancelRecovery(recovery)
      setReconnecting(false)
    }
    else {
      // Track ownership even when the tracker beats the reply so a release cancels this attempt.
      attempt.reservationId = currentId
    }
  }, [device, watching, connected])
  const [observedAutomation, setObservedAutomation] = useState(false)
  const [takingControl, setTakingControl] = useState(false)
  const [releasing, setReleasing] = useState(false)
  const [acceptedManual, setAcceptedManual] = useState<ReturnType<typeof manualSession>>(null)
  const observedManual = useRef<string | null>(null)
  const previousState = useRef<string | null>(null)
  const loadedSerial = device?.serial
  // Only wait before sending the first invite. A later socket change must not restart it.
  const connectDeadline = useRef<number | null>(null)
  const [initialInviteStarted, setInitialInviteStarted] = useState(false)
  const waitingForSocket = !connected && !initialInviteStarted
  // An administrator controlling someone else's Busy device has a session to lose just like a user
  // who holds theirs: it reads as Using while the same owner holds it. Losing one's own device to
  // someone else, or the owner changing under an admin session, still reads as Busy.
  const deviceState = adminHeld && device?.adminAccess && device.state === 'busy' &&
    sameOwner(device, joined) ?
    'using' :
    device?.state
  const latestDevice = useEffectEvent(() => device)
  const leaveToDeviceList = useEffectEvent((reason: unknown) => {
    notifyFailure(reason, t('Error'))
    navigate('/', {replace: true})
  })
  const watch = useEffectEvent(() => {
    if (!watchMode) {
      setSearchParams((current) => {
        const next = new URLSearchParams(current)
        next.set('mode', 'watch')
        return next
      }, {replace: true})
    }
  })

  useEffect(() => {
    sessionActive.current = true
    return () => {
      sessionActive.current = false
      cancelRecovery(recovery)
    }
  }, [])

  usePageTitle(joined ? device?.enhancedName || joined.enhancedName : null)

  useEffect(() => {
    if (error) {
      navigate('/', {replace: true})
    }
  }, [error, navigate])

  useEffect(() => {
    const target = latestDevice()
    if (!target || joined) {
      return
    }
    if (watchMode || isAutomated(target)) {
      watch()
      setJoined(target)
      return
    }
    // An administrator controls someone else's device without taking it from them
    if (target.adminAccess) {
      setAdminHeld(true)
      setJoined(target)
      return
    }
    const onTimeout = () => leaveToDeviceList(new Error(translate('Device was disconnected')))
    // On wake the socket can connect before the suspended timer fires.
    if (connectDeadline.current !== null && Date.now() >= connectDeadline.current) {
      onTimeout()
      return
    }
    if (waitingForSocket) {
      connectDeadline.current ??= Date.now() + initialConnectTimeoutMs
      const timer = setTimeout(onTimeout, connectDeadline.current - Date.now())
      return () => clearTimeout(timer)
    }
    setInitialInviteStarted(true)
    const controller = new AbortController()
    inviteDevice(target, controller.signal)
      .then((accepted) => {
        if (!controller.signal.aborted) {
          setAdminHeld(false)
          setJoined(target)
          setAcceptedManual(manualSession(accepted))
          setSetting('lastUsedDevice', target.serial)
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          leaveToDeviceList(err)
        }
      })
    return () => controller.abort()
  }, [loadedSerial, joined, watchMode, waitingForSocket])

  useEffect(() => {
    if (automated) {
      setObservedAutomation(true)
    }
    if (device && (watchMode || automated)) {
      watch()
    }
  }, [device, deviceState, watchMode, automated])

  useEffect(() => {
    // A new explicit watch session must not inherit another run's completion.
    // Reset only once navigation really leaves watch mode: a delayed Use reply
    // must not clear the banner for a newer automation.
    if (!watching) {
      setObservedAutomation(false)
    }
    else {
      setAcceptedManual(null)
    }
  }, [watching])

  useEffect(() => {
    if (!standalone || !device) {
      return
    }
    const accepted = acceptedManual && !watching && acceptedManual.channel === device.channel
    // The reservation stays while the device waits for a worker, so closing still has to end it
    if (accepted && (device.using || !isOnline(device)) && !isAutomated(device) &&
        acceptedManual.reservationId === device.owner?.reservationId) {
      observedManual.current = acceptedManual.reservationId
      reportStandaloneSession(device, true)
    }
    else if (accepted && !device.owner && observedManual.current !== acceptedManual.reservationId) {
      // The provider ACK can arrive before its first ownership notification.
      // Preserve that exact lease so closing immediately after Use is safe.
      reportStandaloneSession({...device, owner: acceptedManual.owner}, true)
    }
    else if (!device.owner?.reservationId || recovery.current?.acknowledgedId !== device.owner.reservationId) {
      // A matching reply just confirmed in the layout effect is reported on the next render.
      reportStandaloneSession(device, false)
    }
  }, [standalone, device, acceptedManual, watching])

  useEffect(() => {
    if (!deviceState || !joined) {
      return
    }
    const previous = previousState.current
    previousState.current = deviceState
    if (!watching && deviceState !== 'automation' && previous && previous !== deviceState &&
        previous === 'using') {
      setLost(true)
      sessionLost.current = true
      // An ended admin session continues only on a click, whatever ended it: the device was never
      // this administrator's to take back
      if (adminHeldRef.current || !wentAway(latestDevice(), joined)) {
        silentRecovery.current = false
      }
      setAdminHeld(false)
    }
  }, [deviceState, joined, watching])

  useEffect(() => {
    // An explicit release or a change of owner can arrive while a worker is offline.
    if (sessionLost.current && device && (device.owner ? !isMine(device) :
      device.likelyLeaveReason && !leftByItself(device.likelyLeaveReason))) {
      silentRecovery.current = false
    }
  }, [device])

  function rebindAdminSession(target: Device) {
    setAdminHeld(true)
    sessionLost.current = false
    silentRecovery.current = true
    needsSocketRecovery.current = false
    cancelRecovery(recovery)
    // previousState is kept: the device was Busy all along, and the owner letting go of it later
    // must still end this session
    setJoined(target)
    setSessionEpoch((epoch) => epoch + 1)
    setLost(false)
  }

  function finishRecovery(resolved: Device) {
    setAdminHeld(false)
    sessionLost.current = false
    silentRecovery.current = true
    previousState.current = null
    setAcceptedManual(manualSession(resolved))
    setJoined(resolved)
    setSessionEpoch((epoch) => epoch + 1)
    setLost(false)
    setSetting('lastUsedDevice', resolved.serial)
  }

  /** Returns whether it did anything. Silent: only ever recover what this tab still held. */
  function reconnectSession(silent = false): boolean {
    const target = currentDevice.current
    if (!connected || !target || reconnecting || watching || isAutomated(target) ||
        (silent && !silentRecovery.current)) {
      return false
    }
    // Admin control goes on without an invite: silently only while the same owner holds it
    if (target.adminAccess && isOnline(target) &&
        (!silent || (adminHeldRef.current && sameOwner(target, joined)))) {
      rebindAdminSession(target)
      return true
    }
    // Only an explicit request may take a device that an administrator was merely controlling.
    // Whose device it is comes from its owner: `using` is false while it is not ready.
    if (!target.usable || (silent && adminHeldRef.current && !isMine(target))) {
      return false
    }
    const connection = getTrackerConnectionId()
    const reservationId = target.owner?.reservationId
    const previous = recovery.current
    const restoringSocket = silent && needsSocketRecovery.current
    needsSocketRecovery.current = false
    // A refused invite sent while free did not try the reservation restored by the processor.
    const restoredAfterRefusal = previous?.refusedWhileFree && reservationId && isMine(target)
    if (silent && previous?.connection === connection && previous.channel === target.channel &&
        previous.reservationId === reservationId && !restoredAfterRefusal) {
      return false
    }
    cancelRecovery(recovery)
    const attempt: Recovery = {
      connection, channel: target.channel, reservationId, restoringSocket, pending: true
      , controller: new AbortController()
    }
    recovery.current = attempt
    const stillCurrent = () => sessionActive.current && recovery.current === attempt &&
      getTrackerConnectionId() === connection
    setReconnecting(true)
    inviteDevice(target, attempt.controller.signal)
      .then((accepted) => {
        if (!stillCurrent()) {
          return
        }
        const current = currentDevice.current
        if (!current || current.serial !== target.serial || current.channel !== target.channel ||
            !current.present || current.status !== 3 || !current.ready ||
            isAutomated(current) || (current.owner && !isMine(current)) ||
            (accepted?.owner && !isMine(accepted))) {
          return
        }
        const acceptedId = accepted?.owner?.reservationId
        const currentId = current.owner?.reservationId
        if (reservationId && currentId !== reservationId && acceptedId !== currentId) {
          // The tracker changed leases first. Only an exact acknowledgement can confirm it.
          return
        }
        if (acceptedId && currentId && currentId !== acceptedId) {
          if (currentId === reservationId) {
            attempt.acknowledgedId = acceptedId
          }
          return
        }
        finishRecovery(accepted?.owner ? {...current, owner: accepted.owner} : current)
      })
      .catch((err) => {
        if (!stillCurrent() || (reservationId && attempt.reservationId !== reservationId)) {
          return
        }
        attempt.refusedWhileFree = silent && !target.owner
        if (!silent) {
          notifyFailure(err, t('Error'))
        }
        else if (!sessionLost.current && currentDevice.current?.using) {
          // A socket outage need not change Using, so there may be no dialog to retry from.
          sessionLost.current = true
          setLost(true)
        }
      })
      .finally(() => {
        attempt.pending = false
        if (!attempt.acknowledgedId) {
          attempt.restoringSocket = false
        }
        if (sessionActive.current && recovery.current === attempt) {
          setReconnecting(false)
        }
      })
    return true
  }

  const autoReconnect = useEffectEvent(() => reconnectSession(true))

  useEffect(() => onTrackersReloaded(() => {
    if (!joined) {
      return
    }
    const attempt = recovery.current
    if (attempt?.connection === getTrackerConnectionId()) {
      // A phone can start restoring before the other trackers finish reloading.
      if (attempt.pending || (attempt.acknowledgedId && attempt.reservationId !== attempt.acknowledgedId)) {
        attempt.restoringSocket = true
      }
      return
    }
    // The old socket may never answer. Its invite must not block or replace the new one.
    cancelRecovery(recovery)
    setReconnecting(false)
    needsSocketRecovery.current = true
    setRecoveryEpoch((epoch) => epoch + 1)
  }), [joined])

  useEffect(() => {
    if (!needsSocketRecovery.current || !joined || !device) {
      return
    }
    if (watching) {
      if (device.present && device.status === 3 && device.ready) {
        needsSocketRecovery.current = false
        setJoined(device)
        setSessionEpoch((epoch) => epoch + 1)
      }
      return
    }
    if (!silentRecovery.current) {
      needsSocketRecovery.current = false
      return
    }
    // Decided from what the device says now and what this tab held, so that an armed recovery
    // never ends in an invite that takes a device nobody asked for
    if (device.owner && !isMine(device)) {
      if (isOnline(device)) {
        if (adminHeld && device.adminAccess && sameOwner(device, joined)) {
          rebindAdminSession(device)
        }
        else {
          // Someone else holds it now: the session is lost (the state went from Using to Busy),
          // and once they let go of it the device is not taken back unasked
          needsSocketRecovery.current = false
          silentRecovery.current = false
        }
      }
      return
    }
    if (adminHeld && !isMine(device)) {
      if (isOnline(device)) {
        // The owner let go meanwhile: the device was never this administrator's to claim
        needsSocketRecovery.current = false
      }
      return
    }
    // This user's own device, possibly not ready yet, or free again after it went away
    if (device.usable && !isAutomated(device)) {
      autoReconnect()
    }
  }, [
    joined
    , device
    , watching
    , device?.present
    , device?.status
    , device?.ready
    , device?.usable
    , device?.using
    , device?.adminAccess
    , device?.owner?.email
    , recoveryEpoch
    , reconnecting
    , connected
    , adminHeld
  ])

  useEffect(() => {
    if (!adminHeld || !device || !joined) {
      return
    }
    if (isMine(device)) {
      // The administrator took the device themselves meanwhile, from another tab or the API
      setAdminHeld(false)
    }
    else if (!watching && !lost && silentRecovery.current && device.adminAccess &&
        isOnline(device) && sameOwner(device, joined) && device.channel !== joined.channel) {
      // A new device worker for the same owner, such as after a reboot coalesced in a background
      // tab
      rebindAdminSession(device)
    }
  }, [adminHeld, device, joined, watching, lost])

  useRebootRestore({
    device, joined, acceptedManual, lost, watching, reconnecting, automated
  , reconnect: () => reconnectSession(true)
  })

  // Someone else's device is controlled only in a session opened for that; losing one's own device
  // to someone else does not quietly carry on as admin control
  const readOnly = watching || !device ||
    !(device.using || (device.adminAccess && adminHeld && sameOwner(device, joined)))
  // Manual access already held, by the owner or by an administrator, or a free device to take
  const canTakeControl = Boolean(device && !automated &&
    (device.owner ? hasControlAccess(device) : device.usable))
  const control: Control | null = useMemo(
    () => (joined ? createControl(joined, joined.channel, () => readOnly) : null)
    , [joined, readOnly]
  )

  function takeControl() {
    if (!device || takingControl || !canTakeControl) {
      return
    }
    const target = device
    setTakingControl(true)
    // Existing manual access (including the established admin policy) needs
    // only an explicit mode transition, not another ownership request.
    const held = Boolean(target.owner && hasControlAccess(target))
    const acquire = held ? Promise.resolve(target) : inviteDevice(target)
    acquire
      .then((accepted) => {
        if (!sessionActive.current) {
          return
        }
        const current = currentDevice.current
        // Checked against the device as it is now: an invite must have made it this user's, and
        // admin control goes on only while the same owner holds it
        const adminControl = held && !isMine(current ?? target)
        if (!current || current.serial !== target.serial || current.channel !== target.channel ||
            isAutomated(current) ||
            (adminControl ?
              !(current.adminAccess && sameOwner(current, target)) :
              Boolean(current.owner && !isMine(current)))) {
          return
        }
        previousState.current = null
        sessionLost.current = false
        silentRecovery.current = true
        setLost(false)
        setAdminHeld(adminControl)
        setAcceptedManual(manualSession(accepted))
        setJoined(target)
        setSetting('lastUsedDevice', target.serial)
        setSearchParams((current) => {
          const next = new URLSearchParams(current)
          next.delete('mode')
          return next
        }, {replace: true})
      })
      .catch((error) => {
        if (sessionActive.current) {
          notifyFailure(error, t('Error'))
        }
      })
      .finally(() => {
        if (sessionActive.current) {
          setTakingControl(false)
        }
      })
  }

  async function releaseReservation() {
    if (!device || !isAutomated(device) || device.automationLeaseId ||
        currentUser.privilege !== 'admin' || releasing) {
      return
    }
    const target = {...device, owner: device.owner ? {...device.owner} : null}
    setReleasing(true)
    try {
      const confirmed = await confirmReleaseReservation()
      if (confirmed && sessionActive.current) {
        await releaseDevice(target)
      }
    }
    catch (error) {
      if (sessionActive.current) {
        notifyFailure(error, t('Error'))
      }
    }
    finally {
      if (sessionActive.current) {
        setReleasing(false)
      }
    }
  }

  if (!serial) {
    return <ControlRedirect />
  }

  if (loading || !device || !joined || !control) {
    return (
      <Center className='fill-height'>
        <Stack align='center' gap='xs'>
          <Loader />
          <Title order={5} c='dimmed'>{t('Preparing')}</Title>
        </Stack>
      </Center>
    )
  }

  const watchTitle = observedAutomation ? t('Automation finished') : t('View only')
  const watchDescription = observedAutomation ?
    t('The test has finished. Take control to interact with the device.') :
    t('Take control to view and interact with the device.')

  return (
    <Stack h='100%' gap={0}>
      {watching && (
        <Alert color='violet' title={automated ? t('Automated') : watchTitle}>
          {automated ? (
            <Group justify='space-between'>
              <Text size='sm'>{t('View only. Controls are disabled while the test is running.')}</Text>
              {currentUser.privilege === 'admin' && (device.automationLeaseId ? (
                <Text size='sm'>{t('Stop this automation from its test runner.')}</Text>
              ) : (
                <Button color='red' variant='light' loading={releasing} onClick={releaseReservation}>
                  {t('Release reservation')}
                </Button>
              ))}
            </Group>
          ) : (
            <Group justify='space-between'>
              <Text size='sm'>{watchDescription}</Text>
              <Button
                disabled={!canTakeControl}
                loading={takingControl}
                onClick={takeControl}
              >
                {t('Use')}
              </Button>
            </Group>
          )}
        </Alert>
      )}
      {device.maintenance && !watching && (
        <Alert color='red' className='device-maintenance-alert' title={t('Maintenance')}>
          <Text size='sm'>
            {t('{{name}} put this device into maintenance: {{reason}}. You can keep using it, but once you stop or it restarts, only an administrator can use it.', {
              name: device.maintenance.name || device.maintenance.email
              , reason: device.maintenance.reason
            })}
          </Text>
        </Alert>
      )}
      <Box style={{flex: '1 1 0%', minHeight: 0}}>
        {basicMode || standalone ?
          <Box className='fill-height'>
            <DeviceControlPanel key={sessionEpoch} device={device} control={control} standalone />
          </Box> :
          <ControlWorkspace key={sessionEpoch} device={device} control={control} />}
      </Box>
      {lost && !watching && (
        <DeviceLostModal
          device={device}
          control={control}
          reconnecting={reconnecting}
          onReconnect={() => reconnectSession(false)}
          onStop={() => {
            // This page can outlive the click for a moment: it must not take the device back
            silentRecovery.current = false
            cancelRecovery(recovery)
            setReconnecting(false)
            setLost(false)
          }}
          onLeave={() => {
            setLost(false)
            navigate('/devices')
          }}
          onDismiss={() => setLost(false)}
        />
      )}
    </Stack>
  )
}
