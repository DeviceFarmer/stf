export interface UiElement {
  type: string
  id?: string
  text?: string
  description?: string
  clickable?: true
  bounds: {x: number, y: number, width: number, height: number}
}

export interface UiTree {
  screen: {width: number, height: number}
  elements: UiElement[]
  // Some elements or a part of a text were left out
  truncated: boolean
}

interface Size {
  width: number
  height: number
}

const maxElements = 1000
const maxTextLength = 1000
// Values can contain an unescaped ">". Android puts those with a double quote in single quotes.
const tagPattern = /<([A-Za-z][\w.:$-]*)((?:\s+[\w:.-]+=(?:"[^"]*"|'[^']*'))*)\s*\/?>/g
const attributePattern = /([\w:.-]+)=(?:"([^"]*)"|'([^']*)')/g
const entities: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"}

function unescape(value: string) {
  return value.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi
  , (whole, hex, decimal, name) => {
    if (name) {
      return entities[name.toLowerCase()]!
    }
    const code = hex ? parseInt(hex, 16) : Number(decimal)
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })
}

function attributesOf(source: string) {
  const attributes: Record<string, string> = {}
  for (const [, name, quoted, singleQuoted] of source.matchAll(attributePattern)) {
    attributes[name!] = unescape(quoted ?? singleQuoted!)
  }
  return attributes
}

// Without half of an emoji at the end
function shorten(text: string | undefined) {
  return text && text.length > maxTextLength ?
    text.slice(0, maxTextLength).replace(/[\ud800-\udbff]$/, '') : text
}

function turned({width, height}: Size, sideways: boolean): Size {
  return sideways ? {width: height, height: width} : {width, height}
}

/**
 * The elements a user can see, without the empty ones that only hold others. Takes the output of
 * "uiautomator dump" or the page source of WebDriverAgent, and the screen in its natural
 * orientation. All bounds are pixels of a screenshot in the current orientation. Null if the source
 * is not complete.
 */
export function readUiTree(source: string, ios: boolean, natural: Size): UiTree | null {
  if (!source.trimEnd().endsWith(ios ? '>' : '</hierarchy>')) {
    return null
  }
  const elements: UiElement[] = []
  let screen: Size | null = null
  let scale = 1
  let truncated = false

  for (const [, tag, rest] of source.matchAll(tagPattern)) {
    const attributes = attributesOf(rest!)
    let box: number[]
    if (ios) {
      box = ['x', 'y', 'width', 'height'].map(name => Number(attributes[name] ?? NaN))
      if (tag === 'XCUIElementTypeApplication' && !screen) {
        const [, , width, height] = box as [number, number, number, number]
        // WebDriverAgent counts in points
        screen = turned(natural, width > height)
        scale = screen.width / width
        if (!Number.isFinite(scale) || scale <= 0) {
          return null
        }
      }
    }
    else {
      if (tag === 'hierarchy') {
        screen = turned(natural, Number(attributes.rotation) % 2 === 1)
      }
      const [left, top, right, bottom] =
        (/^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attributes.bounds ?? '') ?? [])
          .slice(1).map(Number)
      box = [left!, top!, right! - left!, bottom! - top!]
    }
    if (!screen || !box.every(Number.isFinite) || ios && attributes.visible !== 'true') {
      continue
    }
    const [x, y, width, height] = box as [number, number, number, number]
    const left = Math.max(0, Math.round(x * scale))
    const top = Math.max(0, Math.round(y * scale))
    const right = Math.min(screen.width, Math.round((x + width) * scale))
    const bottom = Math.min(screen.height, Math.round((y + height) * scale))
    if (right <= left || bottom <= top) {
      continue
    }

    const texts = ios ?
      [attributes.name, attributes.value || attributes.label, attributes.label] :
      [attributes['resource-id'], attributes.text, attributes['content-desc']]
    const [id, text, description] = texts.map(shorten)
    const clickable = attributes.clickable === 'true'
    if (!id && !text && !description && !clickable) {
      continue
    }
    if (elements.length === maxElements) {
      truncated = true
      break
    }
    truncated ||= texts.some(value => value && value.length > maxTextLength)
    elements.push({
      type: ios ? tag! : attributes.class || tag!
    , ...id && {id}
    , ...text && {text}
    , ...description && description !== text && {description}
    , ...clickable && {clickable}
    , bounds: {x: left, y: top, width: right - left, height: bottom - top}
    })
  }
  return screen && {screen, elements, truncated}
}
