import {useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref} from 'react'
import {Button, Loader} from '@mantine/core'
import {IconEyeOff, IconRefresh} from '@tabler/icons-react'
import debounce from 'lodash/debounce'
import type {Control} from '@/core/control'
import {canViewDevice, hasControlAccess, isAutomated} from '@/core/devices/enhance'
import {useDeviceTranslation} from '@/core/devices/ipad'
import type {Device} from '@/core/devices/types'
import {scalingCoordinator} from '@/core/scaling'
import {NothingToShow} from '@/ui/NothingToShow'
import {iosUsesWdaScreen} from '../../../../../../lib/util/ios-device-status'
import {InspectorOverlay} from '../panes/inspector/InspectorOverlay'
import {bindScreenKeyboard} from './screen-keyboard'
import {startScreenStream, type AndroidDisplayState, type AndroidScreenCodec, type DisplayError,
  type FoldSwitchScreen, type RecordableScreen, type ScreenGeometry, type ScreenStream, type ScreenStreamStatus} from './screen-stream'
import {bindScreenTouch} from './screen-touch'
import {useGuestOrientation} from './use-guest-orientation'
import './DeviceScreen.css'

const FINGER_COUNT = 10
const BOUNDS_DEBOUNCE_MS = 1000
const fingerIndexes = Array.from({length: FINGER_COUNT}, (_, index) => index)

export interface DeviceScreenProps {
  device: Device
  control: Control
  showScreen: boolean

  /** Stops the stream for now. The last frame stays, blurred, until a new one comes after it. */
  paused?: boolean

  /** Whether Alt adds a second finger to the mouse, as it does by default. */
  altPinches?: boolean
  androidDisplay?: AndroidDisplayState | null
  posturePending?: boolean
  onAndroidDisplayChange?: (state: AndroidDisplayState | null) => void
  onAndroidInputReady?: (revision: string | null) => void
  onFoldSwitchInterrupted?: () => void
  foldSwitchRef?: Ref<FoldSwitchScreen>
  onAndroidCodecChange?: (codec: AndroidScreenCodec) => void
  onAndroidAudioChange?: (available: boolean) => void
  recordingRef?: Ref<RecordableScreen>
}

export function DeviceScreen({
  device, control, showScreen, paused = false, altPinches = true, androidDisplay = null, posturePending = false
  , onAndroidDisplayChange, onAndroidInputReady, onFoldSwitchInterrupted, foldSwitchRef, onAndroidCodecChange
  , onAndroidAudioChange, recordingRef
}: DeviceScreenProps) {
  const {t} = useDeviceTranslation(device)
  const streamStatusMessages = {
    reconnecting: t('Reconnecting…')
    , offline: t('Device offline')
    , disconnected: t('Screen disconnected')
  }
  const displayErrorMessages = {
    'hevc-unsupported': t('This browser cannot decode the iPhone screen.')
    , 'hevc-insecure': t('The iPhone screen requires HTTPS or localhost.')
    , 'coredevice-unsupported': t('The iPhone screen requires iOS 27 or later and a compatible connection.')
    , 'hevc-unavailable': t('The iPhone screen could not be opened.')
    , 'hevc-locked': t('The iPhone is still locked. Unlock it on the device.')
    , 'hevc-automation': t('The iPhone screen is unavailable during automation.')
  }
  const rootRef = useRef<HTMLDivElement>(null)
  const positionerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fingerRefs = useRef<HTMLSpanElement[]>([])
  const streamRef = useRef<ScreenStream | null>(null)
  const deviceRef = useRef(device)
  const showScreenRef = useRef(showScreen)
  const pausedRef = useRef(paused)
  const altPinchesRef = useRef(altPinches)
  const readOnlyRef = useRef(control.readOnly)
  const screenRef = useRef<ScreenGeometry>({rotation: 0, bounds: {x: 0, y: 0, w: 0, h: 0}})
  const [displayError, setDisplayError] = useState<DisplayError>(false)
  const [hasFrame, setHasFrame] = useState(false)
  const [iosScreenSessionId, setIosScreenSessionId] = useState<string | null>(null)
  const [wdaInputReady, setWdaInputReady] = useState(false)
  const [streamStatus, setStreamStatus] = useState<ScreenStreamStatus>(null)
  const [androidInputRevision, setAndroidInputRevision] = useState<string | null>(null)

  const readOnly = control.readOnly
  const iphone = device.platform === 'iOS'
  const wdaScreen = iphone && (iosUsesWdaScreen(device.version) || device.ios?.screen === 'mjpeg')
  const singleTouch = iphone || androidDisplay?.singleTouch === true
  const androidReady = streamStatus === null &&
    (androidDisplay ? androidInputRevision === androidDisplay.selected.revision : hasFrame)
  const iosInputReady = wdaScreen ? wdaInputReady : iosScreenSessionId !== null && device.ios?.locked !== true
  const touchEnabled = !readOnly && !paused && (iphone ?
    showScreen && iosInputReady && hasControlAccess(device) && canViewDevice(device) &&
      !isAutomated(device) :
    showScreen && androidReady && !posturePending)
  const url = device.display?.url
  const displayWidth = device.display?.width || 0
  const displayHeight = device.display?.height || 0
  const scaler = useMemo(
    () => scalingCoordinator(displayWidth, displayHeight)
    , [displayWidth, displayHeight]
  )

  useLayoutEffect(() => {
    deviceRef.current = device
    showScreenRef.current = showScreen
    pausedRef.current = paused
    altPinchesRef.current = altPinches
    readOnlyRef.current = readOnly
  })

  useImperativeHandle(foldSwitchRef, () => ({
    prepareFoldSwitch: mode => streamRef.current?.prepareFoldSwitch(mode) ?? false
  , acceptFoldSwitch: revision => streamRef.current?.acceptFoldSwitch(revision)
  , cancelFoldSwitch: () => streamRef.current?.cancelFoldSwitch()
  }), [])

  useImperativeHandle(recordingRef, () => ({
    startRecording: callbacks => streamRef.current?.startRecording(callbacks) ?? false
  , stopRecording: () => streamRef.current?.stopRecording()
  }), [])

  useEffect(() => {
    const root = rootRef.current
    const positioner = positionerRef.current
    const canvas = canvasRef.current
    const screen = screenRef.current
    if (!url || !root || !positioner || !canvas) {
      return undefined
    }

    const stream = startScreenStream({
      url
      , root
      , positioner
      , canvas
      , screen
      , wdaScreen
      , getDevice: () => deviceRef.current
      , isShown: () => showScreenRef.current && !pausedRef.current
      , isPaused: () => showScreenRef.current && pausedRef.current
      , canControl: () => !readOnlyRef.current
      , onDisplayError: setDisplayError
      , onFirstFrame: () => setHasFrame(true)
      , onInputReady: setIosScreenSessionId
      , onWdaInputReady: setWdaInputReady
      , onStatusChange: setStreamStatus
      , ...(onAndroidDisplayChange ? {onAndroidDisplay: onAndroidDisplayChange} : {})
      , ...(onFoldSwitchInterrupted ? {onFoldSwitchInterrupted} : {})
      , ...(onAndroidCodecChange ? {onAndroidCodec: onAndroidCodecChange} : {})
      , ...(onAndroidAudioChange ? {onAndroidAudio: onAndroidAudioChange} : {})
      , onAndroidInputReady: revision => {
        setAndroidInputRevision(revision)
        setHasFrame(revision !== null)
        onAndroidInputReady?.(revision)
      }
    })
    streamRef.current = stream

    const debouncedCheck = debounce(() => stream.checkEnabled(), BOUNDS_DEBOUNCE_MS)
    const observer = new ResizeObserver(() => {
      stream.resize()
      debouncedCheck()
    })
    observer.observe(root)

    function visibilityListener() {
      stream.checkEnabled()
    }
    document.addEventListener('visibilitychange', visibilityListener, false)

    return () => {
      observer.disconnect()
      debouncedCheck.cancel()
      document.removeEventListener('visibilitychange', visibilityListener, false)
      stream.stop()
      streamRef.current = null
      root.classList.remove('has-frame', 'stale')
      setHasFrame(false)
      setStreamStatus(null)
      setDisplayError(false)
      onAndroidDisplayChange?.(null)
      onAndroidAudioChange?.(false)
      setAndroidInputRevision(null)
      onAndroidInputReady?.(null)
      delete screen.inputScaler
    }
  }, [url, wdaScreen, onAndroidDisplayChange, onAndroidInputReady, onFoldSwitchInterrupted
    , onAndroidCodecChange, onAndroidAudioChange])

  useEffect(() => {
    streamRef.current?.checkEnabled()
  }, [device.using, device.adminAccess, device.usage, device.owner?.email, device.owner?.reservationId
    , device.present, device.ready, device.status, device.display?.rotation
    , device.ios?.locked, readOnly, showScreen, paused, url])

  useEffect(() => {
    const root = rootRef.current
    const input = inputRef.current
    if (!touchEnabled || !root || !input) {
      return undefined
    }
    return bindScreenTouch({
      root
      , input
      , fingers: fingerRefs.current
      , screen: screenRef.current
      , scaler
      , control
      , singleTouch
      , canPinch: () => altPinchesRef.current
      , screenSessionId: wdaScreen ? null : iosScreenSessionId
      , ...(androidInputRevision ? {displayRevision: androidInputRevision} : {})
    })
  }, [control, touchEnabled, scaler, singleTouch, iosScreenSessionId, wdaScreen
    , androidInputRevision])

  useEffect(() => {
    const input = inputRef.current
    return !control.readOnly && input ? bindScreenKeyboard(input, control) : undefined
  }, [control, readOnly])

  useGuestOrientation(control, control.readOnly)

  function retryLoadingScreen() {
    streamRef.current?.retry()
  }

  return (
    <div ref={rootRef} className={`device-screen${iphone ? ' iphone' : ''}`}>
      <div ref={positionerRef} className='positioner'>
        <canvas ref={canvasRef} className='screen' />
        <canvas className='hacky-stretcher' width={1} height={1} />
      </div>
      <div className='screen-stale' aria-hidden='true' />
      {showScreen && hasFrame && <InspectorOverlay serial={device.serial} rootRef={rootRef} canvasRef={canvasRef} />}
      {!hasFrame && showScreen && !displayError && !streamStatus && (
        <div className='screen-placeholder screen-loading'>
          <Loader color='gray' type='dots' />
        </div>
      )}
      {!showScreen && (
        <div className='screen-placeholder'>
          <IconEyeOff size={40} stroke={1.3} />
        </div>
      )}
      {showScreen && streamStatus && !displayError && (
        <div className='screen-error screen-stream-status' role='status'>
          <div className='screen-error-message'>
            {streamStatus === 'reconnecting' ? <Loader color='gray' type='dots' /> : <IconEyeOff size={30} />}
            <p>{streamStatusMessages[streamStatus]}</p>
            {streamStatus === 'disconnected' && (
              <Button fullWidth leftSection={<IconRefresh size={16} />} onClick={retryLoadingScreen}>
                {t('Retry')}
              </Button>
            )}
          </div>
        </div>
      )}
      {fingerIndexes.map((index) => (
        <span
          key={index}
          ref={(element) => {
            if (element) {
              fingerRefs.current[index] = element
            }
          }}
          className={`finger finger-${index}`}
        />
      ))}
      {showScreen && displayError && (
        <div className='screen-error' role='alert'>
          <div className='screen-error-message'>
            <NothingToShow message={t('No device screen')} icon={<IconEyeOff size={30} />} />
            <div className='screen-error-alert'>{displayErrorMessages[displayError]}</div>
            {displayError === 'hevc-unavailable' && (
              <Button fullWidth leftSection={<IconRefresh size={16} />} onClick={retryLoadingScreen}>
                {t('Retry')}
              </Button>
            )}
          </div>
        </div>
      )}
      <input
        ref={inputRef}
        type='password'
        className='stf-screen-keyboard'
        disabled={control.readOnly}
        tabIndex={control.readOnly ? -1 : 40}
        accessKey='C'
        autoCorrect='off'
        autoCapitalize='off'
        autoComplete='off'
        aria-label={t('Keyboard')}
      />
    </div>
  )
}
