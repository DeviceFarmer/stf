import {useEffect, useState, type ReactNode} from 'react'
import {Outlet} from 'react-router'
import pick from 'lodash/pick'
import xor from 'lodash/xor'
import {Tooltip} from '@mantine/core'
import {IconEyeOff, IconHandFinger, IconMaximize, IconPointer, IconSection} from '@tabler/icons-react'
import {CanvasProvider, useCanvasHotkeys, useCanvasView, WorkspaceCanvas} from '@/components/composite/workspace/canvas'
import type {FrameBox, FrameBoxes} from '@/components/composite/workspace/frame-box'
import {childrenOf, withContents, wrapBox} from '@/components/composite/workspace/section-box'
import {
  SidePanel
  , SidePanelContent
  , SidePanelHeader
  , sidePanelInset
  , SidePanelTrigger
  , useSidePanel
  , type SidePanelState
} from '@/components/composite/workspace/side-panel'
import {StreamButton} from '@/components/composite/workspace/stream-button'
import {Toolbar, ToolbarButton} from '@/components/composite/workspace/toolbar'
import {useWhenReleased} from '@/components/composite/workspace/use-when-released'
import {Workspace} from '@/components/composite/workspace/workspace'
import {ZoomMenu} from '@/components/composite/workspace/zoom-menu'
import {Button} from '@/components/ui/button'
import {Menu, MenuContent, MenuContextTrigger, MenuItem} from '@/components/ui/menu'
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs'
import {canViewDevice} from '@/core/devices/enhance'
import {useTranslation} from '@/core/i18n'
import {ArrangeSection} from './ArrangeSection'
import {CanvasMenu, CanvasSidebar} from './CanvasSidebar'
import {DeviceFrame} from './DeviceFrame'
import {FramePanel} from './FramePanel'
import {SectionPanel} from './SectionPanel'
import {useCanvasDevices} from './use-canvas-devices'
import {maxScale, minScale, useCanvasFrames} from './use-canvas-frames'
import {useCanvasSections} from './use-canvas-sections'
import {useCanvasTools, type CanvasTool} from './use-canvas-tools'
import {useDeviceSessions} from './use-device-sessions'
import classes from './CanvasPage.module.css'

const leftPanelWidth = 240

// A click with the section tool, or a box too small to be meant, makes a section of this size
const defaultSection = {width: 640, height: 480}
const smallestDrawn = 10

interface CanvasToolButton {
  name: CanvasTool
  label: string
  keys: string

  /** The key that switches to it for as long as it is held. */
  hint: string
  Icon: typeof IconPointer
}

/** One side of the canvas: its panel, or a toolbar in the corner while that is closed. */
function CanvasSide({side, label, panel, empty = false, header, tools, corner, children}: {
  side: 'left' | 'right'
  label: string
  panel: SidePanelState

  /** Keeps the panel closed for as long as it has nothing to show. */
  empty?: boolean
  header?: ReactNode

  /** Stays in reach while the panel is closed. */
  tools?: ReactNode

  /** More of them, for which only the toolbar has the room. */
  corner?: ReactNode
  children: ReactNode
}) {
  const {t} = useTranslation()
  const {open, width, onWidthChange, toggled, toggle} = panel
  const trigger = (
    <SidePanelTrigger side={side} open={open} label={open ? t('Close panel') : t('Open panel')}
      autoFocus={toggled} onClick={toggle} />
  )

  if (!open || empty) {
    return <Toolbar position={`top-${side}`} aria-label={label}>{corner}{tools}{!empty && trigger}</Toolbar>
  }
  return (
    <SidePanel side={side} aria-label={label} resizeLabel={t('Resize panel')}
      width={width} onWidthChange={onWidthChange}>
      <SidePanelHeader>
        {header}
        {trigger}
        {tools && <div className={classes.tools}>{tools}</div>}
      </SidePanelHeader>
      {children}
    </SidePanel>
  )
}

function Canvas() {
  const {t} = useTranslation()
  const {onShowAll, ...devices} = useCanvasDevices()
  const [dotGrid, setDotGrid] = useState(true)

  // Without it, only the canvas and what is on it are left
  const [uiShown, setUiShown] = useState(true)
  const [selected, setSelected] = useState<string[]>([])
  const {tool, choose, entered, setEntered, altPinches} = useCanvasTools()
  const [tab, setTab] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const {frameOf, setBoxes: setFrameBoxes, setBody, setColor, setCamera} = useCanvasFrames(devices.devices)
  const {sections, ...sectionActions} = useCanvasSections()
  const {pending, onUse, onStop} = useDeviceSessions()
  const view = useCanvasView()
  const leftPanel = useSidePanel(leftPanelWidth)
  const rightPanel = useSidePanel()
  const [streaming, setStreaming] = useState(true)

  // A panel that opened during a drag would get in its way
  const nothingSelected = useWhenReleased(!selected.length)
  const detailsOpen = uiShown && rightPanel.open && !nothingSelected

  // The view goes there once the panel has taken its place
  const [destination, setDestination] = useState<{id: string} | null>(null)

  const deviceOf = (serial: string | null) => devices.devices.find((device) => device.serial === serial)
  const sectionBoxes: FrameBoxes = Object.fromEntries(sections.map(({id, box}) => [id, box]))
  const frameBoxes: FrameBoxes = Object.fromEntries(devices.devices.map((device) => (
    [device.serial, frameOf(device).box])))
  const boxes = {...frameBoxes, ...sectionBoxes}

  // Everything selected, in the order of the list
  const selectedItems = [
    ...sections.map(({id, label}) => ({id, label}))
    , ...devices.devices.map(({serial, enhancedName}) => ({id: serial, label: enhancedName || serial}))
  ].filter(({id}) => selected.includes(id))
  const shown = selectedItems.map(({id}) => id).filter((id) => !devices.hidden.includes(id))
  const active = (selectedItems.find(({id}) => id === tab) ?? selectedItems[0])?.id ?? null
  const activeDevice = deviceOf(active)
  const activeSection = sections.find(({id}) => id === active)

  const live = devices.devices.filter((device) => device.using && canViewDevice(device))

  function setBoxes(changed: FrameBoxes) {
    setFrameBoxes(changed)
    sectionActions.setBoxes(changed)
  }

  const moveBoxes = (changed: FrameBoxes) => setBoxes(withContents(changed, sectionBoxes, frameBoxes))

  function select(serials: string[]) {
    setSelected(serials)
    if (serials.length !== 1 || serials[0] !== entered) {
      setEntered(null)
    }
  }

  function addSection(box: FrameBox) {
    select([sectionActions.add(box, (number) => t('Section {{number}}', {number}))])
  }

  function onDraw(box: FrameBox) {
    choose('select')
    addSection(box.width < smallestDrawn || box.height < smallestDrawn ? {...box, ...defaultSection} : box)
  }

  /** Only sections can be deleted. What is in them stays. */
  function deleteSections(ids: string[]) {
    sectionActions.remove(ids)
    select(selected.filter((id) => !ids.includes(id) || !sectionBoxes[id]))
  }

  function onReorder(ids: string[]) {
    devices.onReorder(ids.filter((id) => !sectionBoxes[id]))
    sectionActions.reorder(ids)
  }

  const toggleUi = () => setUiShown(!uiShown)

  useCanvasHotkeys({
    KeyV: () => choose('select')
    , KeyU: () => choose('touch')
    , 'shift+KeyS': () => choose('section')
    , Escape: () => choose('select')
    , Backslash: toggleUi
    , 'mod+Backslash': toggleUi
    , 'shift+KeyP': () => (live.length || !streaming) && setStreaming(!streaming)
  })

  useEffect(() => {
    if (detailsOpen && shown.length) {
      view.uncover(shown)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailsOpen])

  useEffect(() => {
    if (destination) {
      view.show([destination.id])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destination])

  function selectLayer(serial: string, additive: boolean) {
    select(additive ? xor(selected, [serial]) : [serial])
    if (!additive && !devices.hidden.includes(serial)) {
      setDestination({id: serial})
    }
  }

  function enter(serial: string | null) {
    const device = deviceOf(serial)
    if (tool === 'touch' && !device) {
      choose('select')
    }

    // A device that can't be touched is no reason to leave the one before
    if (device?.using || tool !== 'touch') {
      setEntered(device?.using ? device.serial : null)
    }

    // Its toolbars need some room, but a view that moves under a touch is in the way
    if (device?.using && tool !== 'touch') {
      view.uncover([device.serial])
    }
    if (device && !device.using && device.usable) {
      onUse(device)
    }
  }

  return (
    <Workspace>
      <Menu>
        <MenuContextTrigger>
          <WorkspaceCanvas
            frames={devices.devices.map((device) => {
              const {box, scale, body, color, camera, original} = frameOf(device)
              return {
                id: device.serial
                , label: device.enhancedName || device.serial
                , box
                , hidden: devices.hidden.includes(device.serial)
                , minWidth: original.width * minScale
                , maxWidth: original.width * maxScale
                , usable: device.using === true
                , content: (
                  <DeviceFrame device={device} body={body} color={color} camera={camera} scale={scale}
                    pending={pending.includes(device.serial)} paused={!streaming}
                    altPinches={altPinches(device.serial)} onStop={() => onStop(device)} />
                )
              }
            })}
            highlighted={hovered}
            onHover={setHovered}
            sections={sections}
            onSectionRename={sectionActions.rename}
            onDelete={deleteSections}
            drawing={tool === 'section'}
            touching={tool === 'touch'}
            onDraw={onDraw}
            onBoxesChange={setBoxes}
            selected={selected}
            onSelectedChange={select}
            entered={deviceOf(entered)?.using ? entered : null}
            onEnteredChange={enter}
            dotGrid={dotGrid}
            insets={{
              left: sidePanelInset({...leftPanel, open: uiShown && leftPanel.open})
              , right: sidePanelInset({...rightPanel, open: detailsOpen})
            }}
          />
        </MenuContextTrigger>
        <MenuContent>
          <MenuItem shortcut='Shift+1' onSelect={() => view.fit()}>{t('Zoom to fit')}</MenuItem>
          <MenuItem shortcut='Shift+2' disabled={!shown.length} onSelect={() => view.fit(shown)}>
            {t('Zoom to selection')}
          </MenuItem>
          <MenuItem disabled={!shown.length} onSelect={() => addSection(wrapBox(Object.values(pick(boxes, shown))))}>
            {t('Wrap in section')}
          </MenuItem>
          <MenuItem shortcut='\' onSelect={toggleUi}>{uiShown ? t('Hide UI') : t('Show UI')}</MenuItem>
          <MenuItem onSelect={() => setDotGrid(!dotGrid)}>
            {dotGrid ? t('Hide dot grid') : t('Show dot grid')}
          </MenuItem>
          <MenuItem disabled={!devices.hidden.length} onSelect={onShowAll}>{t('Show all devices')}</MenuItem>
        </MenuContent>
      </Menu>
      {uiShown && (
        <>
          <CanvasSide side='left' label={t('Left panel')} panel={leftPanel} header={<CanvasMenu />}>
            <CanvasSidebar {...devices} onReorder={onReorder} sections={sections} frameBoxes={frameBoxes}
              selected={selected} onSelect={selectLayer} highlighted={hovered} onHover={setHovered} />
          </CanvasSide>
          <CanvasSide side='right' label={t('Details')} panel={rightPanel} empty={nothingSelected} tools={(
            <>
            <ZoomMenu selected={shown} labels={{
              zoom: t('Zoom'), zoomIn: t('Zoom in'), zoomOut: t('Zoom out')
              , fit: t('Zoom to fit'), fitSelection: t('Zoom to selection')
            }} />
              <StreamButton streaming={streaming} onStreamingChange={setStreaming} disabled={streaming && !live.length}
                aria-keyshortcuts='Shift+P' labels={{
                  streaming: t('Streaming'), paused: t('Paused')
                  , pause: `${t('Pause all screens')} (Shift+P)`, play: `${t('Play all screens')} (Shift+P)`
                }} />
            </>
          )} corner={(
            <>
              {devices.hidden.length > 0 && (
                <Tooltip label={t('Show all devices')}>
                  <Button variant='ghost' aria-label={t('Show all devices')} onClick={onShowAll}>
                    <IconEyeOff />{devices.hidden.length}
                  </Button>
                </Tooltip>
              )}
              <Tooltip label={`${t('Zoom to fit')} (Shift+1)`}>
                <Button variant='ghost' size='icon' aria-label={t('Zoom to fit')} aria-keyshortcuts='Shift+1'
                  onClick={() => view.fit()}>
                  <IconMaximize />
                </Button>
              </Tooltip>
            </>
          )}>
            <SidePanelContent>
              {active && selectedItems.length > 1 && (
                <>
                  <ArrangeSection title={t('{{count}} selected', {count: selectedItems.length})}
                    boxes={pick(boxes, selected)} onBoxesChange={moveBoxes} />
                  <div className={classes.tabs}>
                    <Tabs value={active} onValueChange={setTab}>
                      <TabsList aria-label={t('Selection')}>
                        {selectedItems.map(({id, label}) => <TabsTrigger key={id} value={id}>{label}</TabsTrigger>)}
                      </TabsList>
                    </Tabs>
                  </div>
                </>
              )}
              {activeSection && (
                <SectionPanel
                  section={activeSection}
                  contents={pick(boxes, childrenOf(activeSection.id, sectionBoxes, frameBoxes))}
                  onMove={moveBoxes}
                  onResize={(box) => setBoxes({[activeSection.id]: box})}
                  onDelete={() => deleteSections([activeSection.id])}
                />
              )}
              {activeDevice && (
                <FramePanel
                  key={activeDevice.serial}
                  device={activeDevice}
                  frame={frameOf(activeDevice)}
                  onBoxChange={(box) => setBoxes({[activeDevice.serial]: box})}
                  onBodyChange={(body) => setBody(activeDevice.serial, body)}
                  onColorChange={(color) => setColor(activeDevice.serial, color)}
                  onCameraChange={(camera) => setCamera(activeDevice.serial, camera)}
                  pending={pending.includes(activeDevice.serial)}
                  onUse={() => onUse(activeDevice)}
                  onStop={() => onStop(activeDevice)}
                />
              )}
            </SidePanelContent>
          </CanvasSide>
          <Toolbar aria-label={t('Tools')}>
            {([
              {name: 'select', label: t('Select'), keys: 'V', hint: tool === 'touch' ? ' / Alt' : '', Icon: IconPointer}
              , {name: 'touch', label: t('Touch'), keys: 'U', hint: tool === 'select' ? ' / Alt' : '', Icon: IconHandFinger}
              , {name: 'section', label: t('Section'), keys: 'Shift+S', hint: '', Icon: IconSection}
            ] satisfies CanvasToolButton[]).map(({name, label, keys, hint, Icon}) => (
              <Tooltip key={name} label={`${label} (${keys}${hint})`}>
                <ToolbarButton aria-label={label} aria-keyshortcuts={keys} aria-pressed={tool === name}
                  onClick={() => choose(name)}>
                  <Icon />
                </ToolbarButton>
              </Tooltip>
            ))}
          </Toolbar>
        </>
      )}
      <Outlet />
    </Workspace>
  )
}

export default function CanvasPage() {
  return <CanvasProvider><Canvas /></CanvasProvider>
}
