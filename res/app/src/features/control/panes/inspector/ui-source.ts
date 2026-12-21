export type UiPlatform = 'Android' | 'iOS'

export interface UiRect {
  x: number
  y: number
  width: number
  height: number
}

export interface UiNode {
  id: number
  type: string
  attributes: Record<string, string>
  rect: UiRect | null
  depth: number
  parent: UiNode | null
  children: UiNode[]
  // 1-based position among siblings of the same type, as XPath counts it.
  position: number
}

export interface UiTree {
  platform: UiPlatform
  // The source's own root tag: hierarchy on Android, AppiumAUT on iOS.
  rootTag: string
  roots: UiNode[]
  nodes: UiNode[]
  // The coordinate space of every rect: the screen in its current orientation.
  width: number
  height: number
}

const androidBounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/

function androidRect(bounds: string | undefined): UiRect | null {
  const match = bounds ? androidBounds.exec(bounds) : null
  if (!match) {
    return null
  }
  const [x1, y1, x2, y2] = match.slice(1).map(Number) as [number, number, number, number]
  return {x: x1, y: y1, width: x2 - x1, height: y2 - y1}
}

function iosRect(attributes: Record<string, string>): UiRect | null {
  const values = ['x', 'y', 'width', 'height'].map(key => Number(attributes[key]))
  if (values.some(value => !Number.isFinite(value)) || !('width' in attributes)) {
    return null
  }
  const [x, y, width, height] = values as [number, number, number, number]
  return {x, y, width, height}
}

function attributesOf(element: Element) {
  const attributes: Record<string, string> = {}
  for (const attribute of Array.from(element.attributes)) {
    attributes[attribute.name] = attribute.value
  }
  return attributes
}

/** Extracts the XML document from shell output that may carry other text around it. */
export function extractXml(output: string): string | null {
  const start = output.search(/<\?xml|<hierarchy|<AppiumAUT/)
  if (start === -1) {
    return null
  }
  const end = Math.max(output.lastIndexOf('</hierarchy>'), output.lastIndexOf('</AppiumAUT>'))
  return end === -1 ? output.slice(start) : output.slice(start, output.indexOf('>', end) + 1)
}

/**
 * Parses an Android `uiautomator dump` or an Appium XCUITest page source. `screen` gives
 * the current-orientation screen size in source units when the caller knows it better
 * than the source does.
 */
export function parseUiSource(
  xml: string, platform: UiPlatform, screen?: {width: number, height: number} | null
): UiTree {
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  const root = document.documentElement
  if (!root || root.getElementsByTagName('parsererror').length || root.nodeName === 'parsererror') {
    throw new Error('The UI hierarchy is not valid XML')
  }
  const nodes: UiNode[] = []

  function visit(element: Element, depth: number, parent: UiNode | null): UiNode[] {
    const children: UiNode[] = []
    const seen = new Map<string, number>()
    for (const child of Array.from(element.children)) {
      const attributes = attributesOf(child)
      const type = platform === 'Android' ? attributes.class || child.nodeName : child.nodeName
      const position = (seen.get(type) || 0) + 1
      seen.set(type, position)
      const node: UiNode = {
        id: nodes.length
        , type
        , attributes
        , rect: platform === 'Android' ? androidRect(attributes.bounds) : iosRect(attributes)
        , depth
        , parent
        , children: []
        , position
      }
      nodes.push(node)
      node.children = visit(child, depth + 1, node)
      children.push(node)
    }
    return children
  }

  const roots = visit(root, 0, null)
  if (!nodes.length) {
    throw new Error('The UI hierarchy is empty')
  }
  let width = screen?.width || 0
  let height = screen?.height || 0
  if (!width || !height) {
    const application = platform === 'iOS' ?
      nodes.find(node => node.type === 'XCUIElementTypeApplication' && node.rect) : undefined
    const rects = application ? [application.rect!] : roots.flatMap(node => node.rect ? [node.rect] : [])
    width = Math.max(0, ...rects.map(rect => rect.x + rect.width))
    height = Math.max(0, ...rects.map(rect => rect.y + rect.height))
  }
  return {platform, rootTag: root.nodeName, roots, nodes, width, height}
}

// How much larger than the innermost element a named one may be and still win a click.
const namedAreaRatio = 4

/**
 * The element under a point given in fractions of the screen: the smallest one, unless a
 * named element around it is nearly as small, since names make stable locators.
 */
export function nodeAt(tree: UiTree, u: number, v: number): UiNode | null {
  const x = u * tree.width
  const y = v * tree.height
  let smallest: {node: UiNode, area: number} | null = null
  let named: {node: UiNode, area: number} | null = null
  for (const node of tree.nodes) {
    const rect = node.rect
    const shown = rect && rect.width > 0 && rect.height > 0 && node.attributes.visible !== 'false'
    if (shown && x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) {
      const area = rect.width * rect.height
      // Later nodes are drawn above earlier ones of the same size.
      if (!smallest || area <= smallest.area) {
        smallest = {node, area}
      }
      if (nodeLabel(node) && (!named || area <= named.area)) {
        named = {node, area}
      }
    }
  }
  return named && smallest && named.area <= smallest.area * namedAreaRatio ?
    named.node : smallest?.node ?? null
}

export function nodeLabel(node: UiNode): string {
  const {attributes} = node
  const label = node.type.startsWith('XCUIElementType') ?
    attributes.name || attributes.label || attributes.value :
    attributes['resource-id']?.replace(/^.*:id\//, '') || attributes.text || attributes['content-desc']
  return label?.trim() || ''
}

export function shortType(node: UiNode): string {
  return node.type.replace(/^XCUIElementType/, '').replace(/^.*\./, '')
}
