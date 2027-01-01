import list from './bodies.json'

export interface BodyColor {
  name: string

  /** In CSS */
  swatch: string
  art: string
}

export type CameraKind = 'punch' | 'island' | 'notch'

export interface BodyCamera {
  kind: CameraKind
  width: number
  height: number

  /** From the top of its screen */
  top: number

  /** From the nearest side of its screen to the middle of a camera that is not centered */
  side?: number
}

export type ButtonKind = 'power' | 'volume-up' | 'volume-down' | 'home' | 'back' | 'recents' | 'menu' | 'camera' |
  'action' | 'assistant'

export type ButtonSide = 'left' | 'right' | 'top' | 'bottom' | 'front'

export interface BodyButton {
  kind: ButtonKind

  /** The edge that it is on while the body is upright. Front is next to the screen. */
  side: ButtonSide
  x: number
  y: number
  width: number
  height: number
}

export interface LibraryBody {
  id: string
  label: string
  brand: string
  type: 'phone' | 'tablet' | 'laptop' | 'tv'
  year?: number

  /** The diagonal of its screen, if it is known. */
  inches?: number
  width: number
  height: number
  screen: {x: number, y: number, width: number, height: number}

  /** The corners of its screen, in the unit of the size. */
  radius?: number

  /** Its picture covers the edges of the screen. An older one has no hole and goes below. */
  over: boolean
  mask?: string

  /** In the unit of the size. */
  camera?: BodyCamera

  /** The ones that can be seen, in the unit of the size. */
  buttons?: BodyButton[]
  colors: BodyColor[]
}

/** The bodies of html5-device-mockups. tools/device-bodies.mts makes the list from the installed package. */
export const libraryBodies: LibraryBody[] = list as LibraryBody[]

const byId = new Map(libraryBodies.map((body) => [body.id, body]))

export const libraryBody = (id: string): LibraryBody | undefined => byId.get(id)

/** Where the server has the pictures, which the build puts next to the bundles. */
export const artUrl = (art: string) => `/static/app/build/device-bodies/${art}`

/** The color with that name, or else the one that the body is listed with first. */
export function colorOf(body: LibraryBody, name?: string | null): BodyColor {
  return body.colors.find((color) => color.name === name) ?? body.colors[0]!
}

/** Such as "Product red" for "product-red". */
export function colorLabel(name: string): string {
  const words = name.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
