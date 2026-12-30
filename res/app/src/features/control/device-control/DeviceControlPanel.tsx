import {useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent} from 'react'
import {ActionIcon, Tooltip} from '@mantine/core'
import {
  IconAngle
  , IconCircle
  , IconMenu2
  , IconSquare
  , IconTriangle
  , IconViewportNarrow
  , IconViewportWide
} from '@tabler/icons-react'
import {isIpad} from '@/core/devices/ipad'
import {useTranslation} from '@/core/i18n'
import {notifyFailure} from '@/ui/notify'
import type {FoldablePostureMode} from '../../../../../../lib/types/android-display'
import {DeviceScreen} from '../screen/DeviceScreen'
import type {AndroidDisplayState, FoldSwitchScreen} from '../screen/screen-stream'
import type {PaneProps} from '../types'
import {DeviceContextMenu} from './DeviceContextMenu'
import {DeviceControlKey} from './DeviceControlKey'
import {DeviceToolbar} from './DeviceToolbar'
import {RecordButton} from './RecordButton'
import {SoundButton} from './SoundButton'
import {installDroppedFiles} from './install-file'
import {useControlHotkeys} from './use-control-hotkeys'
import {useDeviceAudio} from './use-device-audio'
import {useDeviceActions} from './use-device-actions'
import {useScreenRecording} from './use-screen-recording'
import {useStandaloneWindow} from './use-standalone-window'
import classes from './DeviceControlPanel.module.css'

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files')
}

const FOLD_FRAME_TIMEOUT_MS = 5000

interface PostureRequest {
  control: PaneProps['control']
  mode: FoldablePostureMode
  expectedRevision?: string
  timer?: ReturnType<typeof setTimeout>
}

export default function DeviceControlPanel({device, control, standalone}: PaneProps & {standalone?: boolean}) {
  const {t} = useTranslation()
  const [showScreen, setShowScreen] = useState(true)
  const [dragOver, setDragOver] = useState(false)
  const [androidDisplay, setAndroidDisplay] = useState<AndroidDisplayState | null>(null)
  const [androidInputRevision, setAndroidInputRevision] = useState<string | null>(null)
  const [streamRotationSupported, setStreamRotationSupported] = useState(false)
  const [postureRequest, setPostureRequest] = useState<PostureRequest | null>(null)
  const activeRequest = useRef(postureRequest)
  const foldSwitchRef = useRef<FoldSwitchScreen>(null)
  const ios = device.platform === 'iOS'
  const recording = useScreenRecording(device.serial)
  const sound = useDeviceAudio(device)
  const isRecording = recording.state !== 'idle'
  const posturePending = postureRequest?.control === control
  const postureReady = androidInputRevision === androidDisplay?.selected.revision
  const actions = useDeviceActions(device, control, !ios && streamRotationSupported ? {
    angle: androidDisplay?.selected.rotation ?? null
  , revision: androidInputRevision
  , ready: showScreen && postureReady && !!androidDisplay?.posture && !posturePending
  } : undefined)
  useStandaloneWindow(device, actions.rotation)
  const finishPostureRequest = useCallback(() => {
    clearTimeout(activeRequest.current?.timer)
    activeRequest.current = null
    setPostureRequest(null)
  }, [])
  const updateAndroidDisplay = useCallback((state: AndroidDisplayState | null) => {
    setAndroidDisplay(state)
    if (state?.posture || state?.projection) {
      setStreamRotationSupported(true)
    }
    if (!state) {
      setAndroidInputRevision(null)
      finishPostureRequest()
    }
  }, [finishPostureRequest])
  const updateAndroidInput = useCallback((revision: string | null) => {
    setAndroidInputRevision(revision)
    const request = activeRequest.current
    if (revision && request?.expectedRevision &&
      (request.expectedRevision === revision || request.mode === 'sensor')) {
      finishPostureRequest()
    }
  }, [finishPostureRequest])

  useEffect(() => () => {
    clearTimeout(activeRequest.current?.timer)
    activeRequest.current = null
  }, [])

  useEffect(() => {
    if (!standalone || !isRecording) {
      return undefined
    }
    // Closing the window loses the recording, and nothing can be saved by then. In the capture
    // phase, so that other listeners see that the user may stay.
    function askBeforeClosing(event: BeforeUnloadEvent) {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', askBeforeClosing, true)
    return () => window.removeEventListener('beforeunload', askBeforeClosing, true)
  }, [standalone, isRecording])

  useControlHotkeys(control, actions, ios, control.readOnly, !ios || device.ios?.rotatable === true)
  const iosRotation = ios ? device.display?.rotation : undefined
  const ipad = isIpad(device)
  const chassisClass = [
    classes.iphoneChassis
  , ipad ? classes.ipadChassis : ''
  , iosRotation === 90 || iosRotation === 270 ? classes.iphoneLandscape : ''
  , iosRotation === 270 ? classes.iphoneLandscapeRight : ''
  ].join(' ')
  // The record keeps the size of the upright panel.
  const panel = device.display
  const chassisStyle = panel?.width && panel.height ?
    {'--panel-width': panel.width, '--panel-height': panel.height} as CSSProperties : undefined

  function onDragOver(event: DragEvent) {
    if (!control.readOnly && hasFiles(event)) {
      event.preventDefault()
      setDragOver(true)
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    setDragOver(false)
    if (control.readOnly) {
      return
    }
    const files = Array.from(event.dataTransfer.files)
    if (files.length) {
      installDroppedFiles(control, files)
    }
  }

  async function setFoldablePosture(mode: FoldablePostureMode) {
    const posture = androidDisplay?.posture
    if (!posture || posture === mode || !postureReady || activeRequest.current ||
      control.readOnly || actions.rotationDisabled || !foldSwitchRef.current?.prepareFoldSwitch(mode)) {
      return
    }
    const request: PostureRequest = {control, mode}
    const {revision} = androidDisplay.selected
    activeRequest.current = request
    setPostureRequest(request)
    try {
      const result = await control.setFoldablePosture(mode, revision)
      if (activeRequest.current !== request) {
        return
      }
      const expected = result.body?.revision
      if (result.body?.mode !== mode || typeof expected !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(expected)) {
        throw new Error('Foldable posture response did not confirm the screen revision')
      }
      request.expectedRevision = expected
      request.timer = setTimeout(() => {
        if (activeRequest.current === request) {
          finishPostureRequest()
          foldSwitchRef.current?.cancelFoldSwitch()
          notifyFailure(new Error('Foldable screen did not become ready'), t('Foldable posture'))
        }
      }, FOLD_FRAME_TIMEOUT_MS)
      foldSwitchRef.current?.acceptFoldSwitch(expected)
    }
    catch (error) {
      if (activeRequest.current === request) {
        finishPostureRequest()
        foldSwitchRef.current?.cancelFoldSwitch()
        notifyFailure(error, t('Foldable posture'))
      }
    }
  }

  const postureOptions = [
    {mode: 'folded', label: t('Fold'), Icon: IconViewportNarrow}
    , {mode: 'unfolded', label: t('Unfold'), Icon: IconViewportWide}
    , {mode: 'sensor', label: t('Follow hinge'), Icon: IconAngle}
  ] as const
  const postureButtons = !ios && showScreen && androidDisplay?.posture && (
    <ActionIcon.Group className={classes.postureControls} aria-label={t('Foldable posture')} aria-busy={posturePending}>
      {postureOptions.map(({mode, label, Icon}) => {
        const selected = mode === androidDisplay.posture
        return (
          <Tooltip key={mode} label={label} position='bottom' events={{hover: true, focus: true, touch: true}}>
            <ActionIcon
              className={classes.postureButton}
              size='md'
              variant={selected ? 'filled' : 'default'}
              aria-label={label}
              aria-pressed={selected}
              data-pending={posturePending && !selected && postureRequest?.mode === mode ? true : undefined}
              disabled={!control.readOnly && (posturePending || !postureReady || actions.rotationDisabled)}
              {...(control.readOnly ? {'data-disabled': true, 'aria-disabled': true} : {})}
              onClick={control.readOnly ? undefined : () => setFoldablePosture(mode)}
            >
              <Icon size={16} aria-hidden='true' />
            </ActionIcon>
          </Tooltip>
        )
      })}
    </ActionIcon.Group>
  )

  const screen = (
    <DeviceScreen
      device={device}
      control={control}
      showScreen={showScreen}
      androidDisplay={androidDisplay}
      posturePending={posturePending}
      onAndroidDisplayChange={updateAndroidDisplay}
      onAndroidInputReady={updateAndroidInput}
      onFoldSwitchInterrupted={finishPostureRequest}
      foldSwitchRef={foldSwitchRef}
      onAndroidCodecChange={recording.setCodec}
      onAndroidAudioChange={sound.setOffered}
      recordingRef={recording.screenRef}
    />
  )

  const stage = (
    <DeviceContextMenu device={device} control={control} rotationActions={actions}
      onStopUsing={() => actions.stopUsing(device)} recording={standalone && !ios ? recording : undefined}
      sound={standalone ? sound : undefined}>
      <div
        className={`${classes.stage} ${ios ? classes.iosStage : ''} ${dragOver ? `${classes.dragover} dragover` : ''}`}
        onDragOver={onDragOver}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {ios ?
          <div className={chassisClass} style={chassisStyle}>
            {!ipad && <>
              <span className={`${classes.iphoneButton} ${classes.iphoneSilent}`} aria-hidden='true' />
              <span className={`${classes.iphoneButton} ${classes.iphoneVolUp}`} aria-hidden='true' />
              <span className={`${classes.iphoneButton} ${classes.iphoneVolDown}`} aria-hidden='true' />
              <span className={`${classes.iphoneButton} ${classes.iphonePower}`} aria-hidden='true' />
            </>}
            <div className={classes.iphoneScreen}>
              {screen}
            </div>
          </div> :
          screen}
        {/* Over the screen: next to it, it would resize the screen, which starts another file. */}
        {standalone && isRecording && (
          <div className={classes.recording}>
            <RecordButton recording={recording} size='compact-xs' />
          </div>
        )}
      </div>
    </DeviceContextMenu>
  )

  if (standalone) {
    return (
      <div className={`${classes.panel} ${classes.standalone} interact-control stf-device-control`}>
        {stage}
      </div>
    )
  }

  return (
    <div className={`${classes.panel} interact-control stf-device-control`}>
      <DeviceToolbar
        device={device}
        actions={actions}
        readOnly={control.readOnly}
        showScreen={showScreen}
        soundButton={<SoundButton sound={sound} />}
        recordButton={!ios && <RecordButton recording={recording} />}
        postureButtons={postureButtons}
        onToggleScreen={() => setShowScreen((value) => !value)}
      />
      {stage}
      <div className={`${classes.bottom} stf-vnc-bottom`}>
        <div className={`${classes.navPill} controls`}>
          {!ios && <><DeviceControlKey control={control} deviceKey='menu' title={t('Menu')}>
            <IconMenu2 size={18} className={classes.navMenuKey} />
          </DeviceControlKey>
          <DeviceControlKey control={control} deviceKey='back' title={t('Back')}>
            <IconTriangle size={18} style={{transform: 'rotate(-90deg)'}} />
          </DeviceControlKey>
          </>}
          <DeviceControlKey control={control} deviceKey='home' title={t('Home')}>
            <IconCircle size={20} />
          </DeviceControlKey>
          {!ios && <DeviceControlKey control={control} deviceKey='app_switch' title={t('App switch')}>
            <IconSquare size={17} />
          </DeviceControlKey>}
        </div>
      </div>
    </div>
  )
}
