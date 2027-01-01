#!/usr/bin/env node

// Lists the bodies of html5-device-mockups for the UI, all of it read from the installed package:
//   npm run update:device-bodies
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageDir = path.join(root, 'node_modules/html5-device-mockups')
const output = path.join(root, 'res/app/src/core/device-bodies/bodies.json')

// The buttons in the photos of the older devices, measured, as the package doesn't have them
const measured = path.join(root, 'tools/device-body-buttons.json')

const millimetersPerInch = 25.4

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

interface BodyColor {
  name: string
  swatch: string

  /** The picture, in the folder device-mockups of the package. */
  art: string
}

interface Camera {
  kind: string
  width: number
  height: number

  /** From the top of the screen */
  top: number

  /** From the nearest side of the screen to the middle of a camera that is not centered */
  side?: number
}

interface Button extends Rect {

  /** What it does, such as "power", "volume-up" or "recents". A single "volume" is a rocker. */
  kind: string

  /** The edge that it is on, or "front" */
  side: string
}

export interface Body {
  id: string
  label: string
  brand: string
  type: string
  year?: number

  /** The diagonal of the screen, where the package draws to scale. */
  inches?: number
  width: number
  height: number
  screen: Rect

  /** The corners of the screen, in the unit of the size. */
  radius?: number

  /** The picture has a hole for the screen, so that it can cover the edges of the screen. */
  over: boolean
  mask?: string

  /** The camera in the screen, in the unit of the size. */
  camera?: Camera

  /** The ones that are drawn, in the unit of the size. */
  buttons?: Button[]
  colors: BodyColor[]
}

interface CatalogButton {
  side: string
  y: number
  height: number
}

interface CatalogCamera {
  kind?: string
  width: number
  height: number
  top: number

  /** From the left of the screen */
  centerX?: number
}

interface CatalogEntry {
  id: string
  label: string
  brand: string
  type?: string
  width: number
  height: number
  screen: Rect
  finishes: Record<string, string>
  geometry: {
    screenRadius?: number
    screenCorners?: string
    camera?: CatalogCamera
    buttons?: CatalogButton[]

    /** Its middle and radius */
    home?: {x: number, y: number, r: number}
  }
}

const round = (value: number) => Math.round(value * 100) / 100
const firstWord = (label: string) => label.toLowerCase().split(/\s/)[0]!
const finishKey = (name: string) => name.toLowerCase().replace('grey', 'gray').replace(/[^a-z]/g, '')

function fail(message: string): never {
  throw new Error(`html5-device-mockups: ${message}`)
}

function readEntries(dir: string): CatalogEntry[] {
  const catalog = path.join(dir, 'catalog')
  const files = ['large', 'tvs'].flatMap((folder) => (
    fs.readdirSync(path.join(catalog, folder)).filter((name) => name.endsWith('.json')).sort()
      .map((name) => path.join(catalog, folder, name))))
  return [path.join(catalog, 'modern.json'), ...files].flatMap((file) => (
    JSON.parse(fs.readFileSync(file, 'utf8')) as CatalogEntry[]))
}

/** The catalog draws in tenths of a millimeter and TVs in millimeters. Laptops are not to scale. */
function unitsPerMillimeter({type}: CatalogEntry): number | undefined {
  if (type === 'laptop') {
    return undefined
  }
  return type === 'tv' ? 1 : 10
}

/** Only the older entries leave out the kind. */
function readCamera({screen, geometry: {camera}}: CatalogEntry): Camera | undefined {
  if (!camera?.width || !camera.height) {
    return undefined
  }
  const {width, height, top, kind = width === height ? 'punch' : 'island'} = camera
  const {centerX = screen.width / 2} = camera

  // Some that are centered are a little off by their measures
  const centered = Math.abs(centerX - screen.width / 2) < width
  return {kind, width, height, top, ...(centered ? {} : {side: round(Math.min(centerX, screen.width - centerX))})}
}

/** What the buttons of one side do, from the top. The catalog doesn't say, but the makers have their order. */
function kindsOf({id, brand}: CatalogEntry, side: string, buttons: CatalogButton[], other: number): string[] {
  const count = buttons.length
  if (side === 'left' && (count === 2 || count === 3)) {
    return ['action', 'volume-up', 'volume-down'].slice(-count)
  }
  if (side === 'right' && count <= 2 && (brand === 'Apple' || other)) {
    return ['power', brand === 'Apple' ? 'camera' : 'assistant'].slice(0, count)
  }
  if (side === 'right' && count === 2) {
    // The rocker is the longer one
    const first = buttons[0]!.height > buttons[1]!.height
    return first ? ['volume', 'power'] : ['power', 'volume']
  }
  return fail(`${id} has buttons that are not as expected`)
}

/** How wide the buttons are is only in the pictures. */
function readButtons(dir: string, entry: CatalogEntry, art: string): Button[] {
  const {id, geometry: {buttons = [], home}} = entry
  const svg = buttons.length ? fs.readFileSync(path.join(dir, 'device-mockups', art), 'utf8') : ''
  const rects = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)]
    .map(([, ...numbers]) => numbers.map(Number) as [number, number, number, number])
  const onSide = (side: string) => buttons.filter((button) => button.side === side).sort((a, b) => a.y - b.y)
  const sides = ['left', 'right'].flatMap((side) => {
    const found = onSide(side)
    const kinds = found.length ? kindsOf(entry, side, found, buttons.length - found.length) : []
    return found.map(({y, height}, index): Button => {
      const rect = rects.find(([x, top, , length]) => (
        top === y && length === height && (x < entry.width / 2) === (side === 'left')))
      const [x, , width] = rect ?? fail(`${id} has a button that is not in its picture`)
      return {kind: kinds[index]!, side, x, y, width, height}
    })
  })
  return home ? [...sides, {
    kind: 'home', side: 'front', x: round(home.x - home.r), y: round(home.y - home.r), width: 2 * home.r, height: 2 * home.r
  }] : sides
}

/** One half of a rocker turns the volume up and the other one down. */
function splitRockers(buttons: Button[]): Button[] {
  return buttons.flatMap((button) => {
    const height = button.height / 2
    return button.kind === 'volume' ? [
      {...button, kind: 'volume-up', height}
      , {...button, kind: 'volume-down', y: button.y + height, height}
    ] : [button]
  })
}

const buttonsField = (buttons: Button[]) => (buttons.length ? {buttons: splitRockers(buttons)} : {})

function fromCatalog(dir: string, entry: CatalogEntry, year: number | undefined): Body {
  const {id, brand, type = 'phone', width, height, screen, finishes, geometry} = entry
  const units = unitsPerMillimeter(entry)
  const camera = readCamera(entry)
  const side = type === 'laptop' || type === 'tv' ? 'landscape' : 'portrait'
  const colors = Object.entries(finishes).map(([name, swatch]) => ({
    name, swatch, art: `${id}/${side}_${name}.svg`
  }))
  return {
    id
    , label: entry.label.replace(/ · \d+$/, '')
    , brand
    , type
    , ...(year ? {year} : {})
    , ...(units ? {inches: round(Math.hypot(screen.width, screen.height) / units / millimetersPerInch)} : {})
    , width
    , height
    , screen: {x: screen.x, y: screen.y, width: screen.width, height: screen.height}
    , ...(geometry.screenRadius && geometry.screenCorners !== 'top' ? {radius: geometry.screenRadius} : {})
    , over: true
    , ...(camera ? {camera} : {})
    , ...buttonsField(readButtons(dir, entry, colors[0]?.art ?? fail(`${id} has no colors`)))
    , colors
  }
}

/** The names of the devices, from the tables of the README. */
function readLabels(dir: string): Map<string, string> {
  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')
  return new Map([...readme.matchAll(/^\| ([^|]+) \| (\w+) \| (?:portrait|landscape)/gm)]
    .map(([, label, id]) => [id!, label!.trim()]))
}

function legacyType(label: string, width: number, height: number): string {
  if (/\btv\b/i.test(label)) {
    return 'tv'
  }
  if (width > height) {
    return 'laptop'
  }
  return /\b(tab|i?pad)\b/i.test(label) ? 'tablet' : 'phone'
}

/** The older devices, which are photos and only listed in the styles. */
function readLegacy(dir: string, modern: Body[], years: Record<string, number | null>): Body[] {
  const styles = fs.readFileSync(path.join(dir, 'src/scss/devices.scss'), 'utf8')
  const labels = readLabels(dir)
  const brands = new Map(modern.map(({label, brand}) => [firstWord(label), brand]))
  const swatches = new Map(modern.flatMap(({colors}) => colors).reverse()
    .map(({name, swatch}) => [finishKey(name), swatch]))
  const rows = [...styles.matchAll(/^\s*\((\w+),\s*(portrait|landscape),\s*'([\w-]+)',\s*(true|false),([\d,\s]+)\)/gm)]
  const measuredButtons = JSON.parse(fs.readFileSync(measured, 'utf8')) as Record<string, Button[]>
  const bodies = new Map<string, Body & {side: string}>()

  for (const [, id, side, color, overlay, numbers] of rows) {
    const [width, height, top, right, bottom, left, homeTop, homeRight, homeBottom, homeLeft] =
      numbers!.split(',').map(Number) as [number, number, number, number, number, number, number, number, number, number]
    const known = bodies.get(id!)
    const finish = {name: color!, swatch: swatches.get(finishKey(color!)) ?? color!, art: `${id}/${side}_${color}.png`}
    if (known) {
      if (known.side === side) {
        known.colors.push(finish)
      }
      continue
    }
    const label = labels.get(id!) ?? fail(`no name for ${id}`)
    const mask = `${id}/${side}_mask.png`
    const year = years[id!]
    const type = legacyType(label, width, height)
    const handheld = type === 'phone' || type === 'tablet'
    const home = homeTop && handheld ? [{
      kind: 'home', side: 'front', x: homeLeft, y: homeTop
      , width: width - homeLeft - homeRight, height: height - homeTop - homeBottom
    }] : []
    bodies.set(id!, {
      id: id!
      , label
      , brand: brands.get(firstWord(label)) ?? label.split(' ')[0]!
      , type
      , ...(year ? {year} : {})
      , width
      , height
      , screen: {x: left, y: top, width: width - left - right, height: height - top - bottom}
      , over: overlay === 'true'
      , ...(fs.existsSync(path.join(dir, 'device-mockups', mask)) ? {mask} : {})
      , ...buttonsField(measuredButtons[id!] ?? home)
      , colors: [finish]
      , side: side!
    })
  }
  const unknown = Object.keys(measuredButtons).find((id) => !bodies.has(id))
  if (unknown) {
    fail(`${unknown} has measured buttons, but is not in the list`)
  }
  return [...bodies.values()].map(({side: _side, ...body}) => body)
}

export function readDeviceBodies(dir = packageDir): Body[] {
  const years = JSON.parse(fs.readFileSync(path.join(dir, 'catalog/release-years.json'), 'utf8')) as
    Record<string, number | null>
  const modern = readEntries(dir).map((entry) => fromCatalog(dir, entry, years[entry.id] ?? undefined))
  const legacy = readLegacy(dir, modern, years)
  const bodies = [...modern, ...legacy]
  if (!modern.length || !legacy.length || new Set(bodies.map(({id}) => id)).size !== bodies.length) {
    fail('the list of devices is not as expected')
  }
  for (const {id, width, height, screen, colors, mask, buttons = []} of bodies) {
    if (!colors.length || !Object.values(screen).every((value) => Number.isFinite(value) && value > 0)) {
      fail(`${id} has no colors or no screen`)
    }
    if (buttons.some((button) => (
      button.x < 0 || button.y < 0 || button.x + button.width > width || button.y + button.height > height))) {
      fail(`${id} has a button outside of its picture`)
    }
    for (const art of [...colors.map((color) => color.art), ...(mask ? [mask] : [])]) {
      if (!fs.existsSync(path.join(dir, 'device-mockups', art))) {
        fail(`${art} is missing`)
      }
    }
  }
  return bodies
}

/** One line for each body, so that an update is easy to review. */
export function formatDeviceBodies(bodies: Body[]): string {
  return `[\n${bodies.map((body) => `  ${JSON.stringify(body)}`).join(',\n')}\n]\n`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bodies = readDeviceBodies()
  fs.writeFileSync(output, formatDeviceBodies(bodies))
  console.log(`${bodies.length} bodies in ${path.relative(root, output)}`)
}
