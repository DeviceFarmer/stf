import intersection from 'lodash/intersection'
import maxBy from 'lodash/maxBy'
import union from 'lodash/union'
import xor from 'lodash/xor'
import {screenInches} from '../devices/display'
import {isIpad} from '../devices/ipad'
import type {Device} from '../devices/types'

// What Apple calls the models that a device reports, from the device_traits.db of Xcode
import appleModels from './apple-models.json'
import {libraryBodies, libraryBody, type LibraryBody} from './bodies'

// A screen that differs more doesn't look like the same device. Both are ratios.
const maxShapeDifference = Math.log(1.13)
const maxSizeDifference = Math.log(1.35)
const tabletInches = 7

// How much each part says about how alike two devices look
const weights = {shape: 35, size: 20, series: 25, variant: 12, generation: 13}

// Generations further apart than this are all the same
const maxGenerations = 10

interface ModelName {

  /** The words before the number, such as "galaxy" and "s" */
  series: string[]
  generation?: number

  /** The words after it, such as "ultra" */
  variant: string[]
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** The words of a name, without the brand and what doesn't change how a device looks. */
function wordsOf(name: string, brand: string): string[] {
  return name.toLowerCase()
    .replace(/\+/g, ' plus ')
    .replace(/[\d.]+-inch|\bgeneration\b|\b(5g|4g|lte|wi-?fi)\b/g, ' ')
    .replace(/(\d)(st|nd|rd|th)\b/g, '$1')
    .split(/[^a-z0-9]+/)
    .filter((word) => word && word !== squash(brand))
}

/** "Galaxy S25 Ultra" is number 25 of the series "galaxy s", in the variant "ultra". */
export function parseName(name: string, brand: string): ModelName {
  const parts = wordsOf(name, brand).flatMap((word) => word.match(/\d+|[a-z]+/g) ?? [])
  const at = parts.findIndex((part) => /^\d/.test(part))
  return at < 0 ? {series: parts, variant: []} : {
    series: parts.slice(0, at)
    , generation: Number(parts[at])
    , variant: parts.slice(at + 1)
  }
}

const overlap = (a: string[], b: string[]) => intersection(a, b).length / union(a, b).length

function nameScore(name: ModelName, other: ModelName): number {
  const series = name.series.length ? overlap(name.series, other.series) : 0

  // The number says nothing in another series
  if (!series) {
    return 0
  }
  const apart = name.generation === undefined || other.generation === undefined ? maxGenerations :
    Math.min(maxGenerations, Math.abs(name.generation - other.generation))
  return weights.series * series + weights.variant / (1 + xor(name.variant, other.variant).length) +
    weights.generation * (1 - apart / maxGenerations)
}

/** What the device may be called. The market name of an iPhone is the one that its owner gave it. */
function namesOf(device: Device): string[] {
  const names = device.platform === 'iOS' ?
    [(appleModels as Record<string, string>)[device.model ?? '']] : [device.marketName, device.model]
  return names.filter((name): name is string => !!name)
}

function isMadeBy(device: Device, brand: string): boolean {
  if (device.platform === 'iOS') {
    return brand === 'Apple'
  }
  const wanted = squash(brand)
  return [device.manufacturer, ...namesOf(device)].some((name) => (
    (name ?? '').split(/\s+/).some((word) => squash(word) === wanted)))
}

const shapeOf = ({width, height}: {width: number, height: number}) => (
  Math.log(Math.max(width, height) / Math.min(width, height)))

/** How much a body looks like the device, or undefined if it doesn't. */
function scoreOf(device: Device, body: LibraryBody): number | undefined {
  const {display} = device
  if (!display?.width || !display.height) {
    return undefined
  }
  const shape = Math.abs(shapeOf({width: display.width, height: display.height}) - shapeOf(body.screen))
  const inches = screenInches(device)
  const size = inches && body.inches ? Math.abs(Math.log(inches / body.inches)) : undefined
  if (shape > maxShapeDifference || size !== undefined && size > maxSizeDifference) {
    return undefined
  }

  // Without the sizes, a phone is at least no tablet
  if (size === undefined) {
    const tablet = isIpad(device) || (inches ?? 0) >= tabletInches
    if (body.type !== (tablet ? 'tablet' : 'phone')) {
      return undefined
    }
  }
  const model = parseName(body.label, body.brand)
  const names = namesOf(device).map((name) => nameScore(parseName(name, body.brand), model))
  return weights.shape * (1 - shape / maxShapeDifference) +
    weights.size * (size === undefined ? 0.5 : 1 - size / maxSizeDifference) +
    Math.max(0, ...names)
}

function findBody(device: Device): string | null {
  const candidates = libraryBodies.filter(({brand}) => isMadeBy(device, brand))
  const keys = namesOf(device)
  const exact = candidates.find(({label, brand}) => (
    keys.some((name) => fullName(name, brand) === fullName(label, brand))))
  if (exact) {
    return exact.id
  }
  const scored = candidates.flatMap((body) => {
    const score = scoreOf(device, body)
    return score === undefined ? [] : [{body, score}]
  })
  const best = maxBy(scored, 'score')?.score

  // Of the ones that are just as alike, the newest
  return maxBy(scored.filter(({score}) => score === best), ({body}) => body.year ?? 0)?.body.id ?? null
}

/** Unlike the words, it keeps the size, which tells one iPad Pro from the other. */
function fullName(name: string, brand: string): string {
  const full = squash(name.replace(/\+/g, ' plus ').replace(/\b(5g|4g|lte|wi-?fi)\b/gi, ' '))
  return full.startsWith(squash(brand)) ? full.slice(squash(brand).length) : full
}

const matches = new Map<string, string | null>()

/**
 * The body in the library that is the device, or else the one of the same brand that looks most like it.
 * There is none for a device that nothing in the library looks like.
 */
export function matchBody(device: Device): LibraryBody | undefined {
  const {platform, manufacturer, model, marketName, display} = device
  const key = JSON.stringify([
    platform, manufacturer, model, marketName, display?.width, display?.height, screenInches(device)
  ])
  if (!matches.has(key)) {
    matches.set(key, findBody(device))
  }
  return libraryBody(matches.get(key) ?? '')
}
