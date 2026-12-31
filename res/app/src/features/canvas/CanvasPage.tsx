import {useState, type ReactNode} from 'react'
import {Outlet} from 'react-router'
import xor from 'lodash/xor'
import {ArrangeFields} from '@/components/composite/workspace/arrange-fields'
import {CanvasProvider, useCanvasView, WorkspaceCanvas} from '@/components/composite/workspace/canvas'
import type {FrameBoxes} from '@/components/composite/workspace/frame-box'
import {PanelSection} from '@/components/composite/workspace/panel-section'
import {
  SidePanel
  , SidePanelContent
  , SidePanelHeader
  , sidePanelInset
  , SidePanelTrigger
  , useSidePanel
  , type SidePanelState
} from '@/components/composite/workspace/side-panel'
import {Toolbar} from '@/components/composite/workspace/toolbar'
import {Workspace} from '@/components/composite/workspace/workspace'
import {ZoomMenu} from '@/components/composite/workspace/zoom-menu'
import {Menu, MenuContent, MenuContextTrigger, MenuItem} from '@/components/ui/menu'
import {Tabs, TabsList, TabsTrigger} from '@/components/ui/tabs'
import type {Device} from '@/core/devices/types'
import {useTranslation} from '@/core/i18n'
import {CanvasMenu, CanvasSidebar} from './CanvasSidebar'
import {DeviceFrame} from './DeviceFrame'
import {FramePanel} from './FramePanel'
import {useCanvasDevices} from './use-canvas-devices'
import {maxScale, minScale, useCanvasFrames} from './use-canvas-frames'
import {useDeviceSessions} from './use-device-sessions'
import classes from './CanvasPage.module.css'

const leftPanelWidth = 240

/** One side of the canvas: its panel, or a toolbar in the corner while that is closed. */
function CanvasSide({side, label, panel, header, tools, children}: {
  side: 'left' | 'right'
  label: string
  panel: SidePanelState
  header?: ReactNode

  /** Stays in reach while the panel is closed. */
  tools?: ReactNode
  children: ReactNode
}) {
  const {t} = useTranslation()
  const {open, width, onWidthChange, toggled, toggle} = panel
  const trigger = (
    <SidePanelTrigger side={side} open={open} label={open ? t('Close panel') : t('Open panel')}
      autoFocus={toggled} onClick={toggle} />
  )

  if (!open) {
    return <Toolbar position={`top-${side}`} aria-label={label}>{tools}{trigger}</Toolbar>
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

/** What the right panel shows above the details of one of several selected frames. */
function SelectionPanel({devices, active, onActiveChange, boxes, onBoxesChange}: {
  devices: Device[]
  active: string
  onActiveChange: (serial: string) => void
  boxes: FrameBoxes
  onBoxesChange: (boxes: FrameBoxes) => void
}) {
  const {t} = useTranslation()
  return (
    <>
      <PanelSection title={t('{{count}} selected', {count: devices.length})}>
        <ArrangeFields
          key={Object.keys(boxes).sort().join()}
          boxes={boxes}
          onBoxesChange={onBoxesChange}
          labels={{
            left: t('Align left'), center: t('Align center'), right: t('Align right')
            , top: t('Align top'), middle: t('Align middle'), bottom: t('Align bottom')
            , distributeAcross: t('Distribute horizontally'), distributeDown: t('Distribute vertically')
            , layout: t('Auto layout'), free: t('Free'), row: t('Row'), column: t('Column'), grid: t('Grid')
            , align: t('Align'), justify: t('Justify'), start: t('Start'), end: t('End')
            , between: t('Space between'), gap: t('Gap'), columns: t('Columns')
            , width: t('Width'), height: t('Height')
          }}
        />
      </PanelSection>
      <div className={classes.tabs}>
        <Tabs value={active} onValueChange={onActiveChange}>
          <TabsList aria-label={t('Devices')}>
            {devices.map(({serial, enhancedName}) => (
              <TabsTrigger key={serial} value={serial}>{enhancedName || serial}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
    </>
  )
}

function Canvas() {
  const {t} = useTranslation()
  const {onShowAll, ...devices} = useCanvasDevices()
  const [dotGrid, setDotGrid] = useState(true)
  const [selected, setSelected] = useState<string[]>([])
  const [entered, setEntered] = useState<string | null>(null)
  const [tab, setTab] = useState<string | null>(null)
  const {frameOf, setBoxes} = useCanvasFrames(devices.devices)
  const {pending, onUse, onStop} = useDeviceSessions()
  const view = useCanvasView()
  const leftPanel = useSidePanel(leftPanelWidth)
  const rightPanel = useSidePanel()

  const deviceOf = (serial: string | null) => devices.devices.find((device) => device.serial === serial)
  const selectedDevices = devices.devices.filter(({serial}) => selected.includes(serial))
  const shown = selectedDevices.filter(({serial}) => !devices.hidden.includes(serial))
  const active = selectedDevices.find(({serial}) => serial === tab) ?? selectedDevices[0]

  function select(serials: string[]) {
    setSelected(serials)
    if (serials.length !== 1 || serials[0] !== entered) {
      setEntered(null)
    }
  }

  function selectLayer(serial: string, additive: boolean) {
    select(additive ? xor(selected, [serial]) : [serial])
    if (!additive && !devices.hidden.includes(serial)) {
      view.show([serial])
    }
  }

  function enter(serial: string | null) {
    const device = deviceOf(serial)
    setEntered(device?.using ? device.serial : null)
    if (device && !device.using && device.usable) {
      onUse(device)
    }
  }

  return (
    <Workspace>
      <Menu>
        <MenuContextTrigger>
          <WorkspaceCanvas
            frames={devices.devices.filter(({serial}) => !devices.hidden.includes(serial)).map((device) => {
              const {box, scale, original} = frameOf(device)
              return {
                id: device.serial
                , label: device.enhancedName || device.serial
                , box
                , minWidth: original.width * minScale
                , maxWidth: original.width * maxScale
                , content: <DeviceFrame device={device} scale={scale} pending={pending.includes(device.serial)} />
              }
            })}
            onBoxesChange={setBoxes}
            selected={selected}
            onSelectedChange={select}
            entered={deviceOf(entered)?.using ? entered : null}
            onEnteredChange={enter}
            dotGrid={dotGrid}
            insets={{left: sidePanelInset(leftPanel), right: sidePanelInset(rightPanel)}}
          />
        </MenuContextTrigger>
        <MenuContent>
          <MenuItem onSelect={() => view.fit()}>{t('Zoom to fit')}</MenuItem>
          <MenuItem disabled={!shown.length} onSelect={() => view.fit(shown.map(({serial}) => serial))}>
            {t('Zoom to selection')}
          </MenuItem>
          <MenuItem onSelect={() => setDotGrid(!dotGrid)}>
            {dotGrid ? t('Hide dot grid') : t('Show dot grid')}
          </MenuItem>
          <MenuItem disabled={!devices.hidden.length} onSelect={onShowAll}>{t('Show all devices')}</MenuItem>
        </MenuContent>
      </Menu>
      <CanvasSide side='left' label={t('Left panel')} panel={leftPanel} header={<CanvasMenu />}>
        <CanvasSidebar {...devices} selected={selected} onSelect={selectLayer} />
      </CanvasSide>
      <CanvasSide side='right' label={t('Details')} panel={rightPanel} tools={(
        <ZoomMenu selected={shown.map(({serial}) => serial)} labels={{
          zoom: t('Zoom'), zoomIn: t('Zoom in'), zoomOut: t('Zoom out')
          , fit: t('Zoom to fit'), fitSelection: t('Zoom to selection')
        }} />
      )}>
        <SidePanelContent>
          {active && selectedDevices.length > 1 && (
            <SelectionPanel
              devices={selectedDevices}
              active={active.serial}
              onActiveChange={setTab}
              boxes={Object.fromEntries(selectedDevices.map((device) => (
                [device.serial, frameOf(device).box])))}
              onBoxesChange={setBoxes}
            />
          )}
          {active && (
            <FramePanel
              key={active.serial}
              device={active}
              frame={frameOf(active)}
              onBoxChange={(box) => setBoxes({[active.serial]: box})}
              pending={pending.includes(active.serial)}
              onUse={() => onUse(active)}
              onStop={() => onStop(active)}
            />
          )}
        </SidePanelContent>
      </CanvasSide>
      <Toolbar aria-label={t('Tools')} />
      <Outlet />
    </Workspace>
  )
}

export default function CanvasPage() {
  return <CanvasProvider><Canvas /></CanvasProvider>
}
