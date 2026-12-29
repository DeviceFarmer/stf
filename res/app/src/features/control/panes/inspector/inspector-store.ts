import {create} from 'zustand'
import type {Control} from '@/core/control'
import type {Device} from '@/core/devices/types'
import {extractXml, parseUiSource, type UiTree} from './ui-source'

export interface DeviceInspector {
  loading: boolean
  error: string | null
  tree: UiTree | null
  capturedAt: number | null
  selected: number | null
  hovered: number | null
  picking: boolean
}

export const emptyInspector: DeviceInspector = {
  loading: false, error: null, tree: null, capturedAt: null, selected: null, hovered: null
  , picking: false
}

interface InspectorState {
  devices: Record<string, DeviceInspector>
}

export const useInspectorStore = create<InspectorState>(() => ({devices: {}}))

export function useInspector(serial: string): DeviceInspector {
  return useInspectorStore(state => state.devices[serial]) || emptyInspector
}

function update(serial: string, change: (current: DeviceInspector) => Partial<DeviceInspector>) {
  useInspectorStore.setState(state => {
    const current = state.devices[serial] || emptyInspector
    return {devices: {...state.devices, [serial]: {...current, ...change(current)}}}
  })
}

// A failed dump leaves no file behind, so the error shows instead of an older screen.
const androidDump = 'rm -f /data/local/tmp/stf-ui.xml; ' +
  'uiautomator dump /data/local/tmp/stf-ui.xml >/dev/null 2>&1; cat /data/local/tmp/stf-ui.xml'

/** The Android screen in its current orientation, in the pixels uiautomator reports. */
function androidScreen(device: Device) {
  const display = device.display
  if (!display?.width || !display.height) {
    return null
  }
  const sideways = display.rotation === 90 || display.rotation === 270
  return sideways ?
    {width: display.height, height: display.width} : {width: display.width, height: display.height}
}

export async function loadSource(device: Device, control: Control): Promise<void> {
  const {serial} = device
  update(serial, () => ({loading: true, error: null}))
  try {
    let tree: UiTree
    if (device.platform === 'iOS') {
      const result = await control.iosSource()
      tree = parseUiSource(String(result.body?.source ?? ''), 'iOS')
    }
    else {
      const result = await control.shell(androidDump)
      const xml = extractXml(result.data.join(''))
      if (!xml) {
        throw new Error('uiautomator could not dump the screen. Try again when the screen is idle.')
      }
      tree = parseUiSource(xml, 'Android', androidScreen(device))
    }
    update(serial, current => {
      const previous = current.selected === null ? null : current.tree?.nodes[current.selected]
      const kept = previous ? tree.nodes.find(node =>
        node.type === previous.type && node.depth === previous.depth &&
        JSON.stringify(node.rect) === JSON.stringify(previous.rect)) : undefined
      return {loading: false, tree, capturedAt: Date.now(), selected: kept?.id ?? null, hovered: null}
    })
  }
  catch (error) {
    update(serial, () => ({loading: false, error: error instanceof Error ? error.message : String(error)}))
  }
}

export function selectNode(serial: string, id: number | null): void {
  update(serial, () => ({selected: id}))
}

export function hoverNode(serial: string, id: number | null): void {
  if ((useInspectorStore.getState().devices[serial]?.hovered ?? null) !== id) {
    update(serial, () => ({hovered: id}))
  }
}

export function setPicking(serial: string, picking: boolean): void {
  update(serial, () => ({picking, hovered: null}))
}

export function clearInspector(serial: string): void {
  update(serial, () => emptyInspector)
}
