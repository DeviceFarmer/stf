import {describe, expect, it} from 'vitest'
import {absoluteXpath, locatorsFor} from './locators'
import {extractXml, nodeAt, parseUiSource} from './ui-source'

const android = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.settings"
      content-desc="" bounds="[0,0][1080,2424]">
    <node index="0" text="Settings" resource-id="com.android.settings:id/title"
        class="android.widget.TextView" package="com.android.settings" content-desc="" bounds="[48,200][600,290]" />
    <node index="1" text="Search" resource-id="com.android.settings:id/search"
        class="android.widget.Button" package="com.android.settings" content-desc="Search settings"
        bounds="[48,320][1032,460]" />
    <node index="2" text="Network" resource-id="com.android.settings:id/title"
        class="android.widget.TextView" package="com.android.settings" content-desc="" bounds="[48,500][600,590]" />
    <node index="3" text="" resource-id="" class="android.widget.TextView" package="com.android.settings"
        content-desc="" bounds="[48,600][600,690]" />
  </node>
</hierarchy>`

const ios = `<?xml version="1.0" encoding="UTF-8"?>
<AppiumAUT>
  <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Settings" label="Settings"
      enabled="true" visible="true" x="0" y="0" width="402" height="874">
    <XCUIElementTypeButton type="XCUIElementTypeButton" name="General" label="General" enabled="true"
        visible="true" x="16" y="120" width="370" height="52"/>
    <XCUIElementTypeButton type="XCUIElementTypeButton" name="Back" label="Back" enabled="true"
        visible="true" x="16" y="60" width="80" height="44"/>
    <XCUIElementTypeButton type="XCUIElementTypeButton" name="Back" label="Previous" enabled="true"
        visible="true" x="300" y="60" width="80" height="44"/>
    <XCUIElementTypeStaticText type="XCUIElementTypeStaticText" value="Say &quot;hi&quot;" enabled="true"
        visible="false" x="16" y="200" width="370" height="20"/>
  </XCUIElementTypeApplication>
</AppiumAUT>`

describe('inspector UI source', () => {
  it('parses an Android dump with bounds and sibling positions', () => {
    const tree = parseUiSource(android, 'Android', {width: 1080, height: 2424})
    expect(tree.nodes).toHaveLength(5)
    expect(tree.rootTag).toBe('hierarchy')
    const search = tree.nodes[2]!
    expect(search.type).toBe('android.widget.Button')
    expect(search.rect).toEqual({x: 48, y: 320, width: 984, height: 140})
    expect(tree.nodes[3]!.position).toBe(2)
    expect(absoluteXpath(tree, tree.nodes[3]!))
      .toBe('/hierarchy/android.widget.FrameLayout[1]/android.widget.TextView[2]')
  })

  it('takes the iOS screen size from the application element', () => {
    const tree = parseUiSource(ios, 'iOS')
    expect([tree.width, tree.height]).toEqual([402, 874])
    expect(tree.nodes[1]!.rect).toEqual({x: 16, y: 120, width: 370, height: 52})
  })

  it('finds the smallest visible element under a point', () => {
    const tree = parseUiSource(android, 'Android', {width: 1080, height: 2424})
    expect(nodeAt(tree, 300 / 1080, 400 / 2424)?.attributes.text).toBe('Search')
    expect(nodeAt(tree, 900 / 1080, 2000 / 2424)?.type).toBe('android.widget.FrameLayout')
    const iosTree = parseUiSource(ios, 'iOS')
    expect(nodeAt(iosTree, 100 / 402, 210 / 874)?.type).toBe('XCUIElementTypeApplication')
  })

  it('prefers a named element close in size to the innermost one under a point', () => {
    const icon = (inner: string) => `<AppiumAUT>
      <XCUIElementTypeApplication name="SpringBoard" x="0" y="0" width="402" height="874">
        <XCUIElementTypeIcon name="Fitness" x="20" y="100" width="64" height="80">
          <XCUIElementTypeOther x="22" y="102" width="${inner}" height="${inner}"/>
        </XCUIElementTypeIcon>
      </XCUIElementTypeApplication>
    </AppiumAUT>`
    expect(nodeAt(parseUiSource(icon('60'), 'iOS'), 40 / 402, 120 / 874)?.attributes.name).toBe('Fitness')
    expect(nodeAt(parseUiSource(icon('20'), 'iOS'), 30 / 402, 110 / 874)?.type).toBe('XCUIElementTypeOther')
  })

  it('extracts the XML from shell output and rejects garbage', () => {
    expect(extractXml('UI hierchary dumped\n' + android + '\n')).toMatch(/^<\?xml[\s\S]*<\/hierarchy>$/)
    expect(extractXml('ERROR: could not get idle state.')).toBeNull()
    expect(() => parseUiSource('<hierarchy', 'Android')).toThrow()
  })
})

describe('inspector locators', () => {
  const strategies = (locators: {strategy: string, value: string, matches: number}[]) =>
    Object.fromEntries(locators.map(locator => [locator.strategy, [locator.value, locator.matches]]))

  it('offers Android locators with their match counts', () => {
    const tree = parseUiSource(android, 'Android', {width: 1080, height: 2424})
    expect(strategies(locatorsFor(tree, tree.nodes[2]!))).toEqual({
      id: ['com.android.settings:id/search', 1]
      , 'accessibility id': ['Search settings', 1]
      , '-android uiautomator': [
        'new UiSelector().className("android.widget.Button").resourceId("com.android.settings:id/search")', 1]
      , xpath: ['//android.widget.Button[@resource-id="com.android.settings:id/search"]', 1]
      , 'class name': ['android.widget.Button', 1]
    })
    const network = strategies(locatorsFor(tree, tree.nodes[3]!))
    expect(network.id).toEqual(['com.android.settings:id/title', 2])
    expect(network.xpath![0]).toBe('//android.widget.TextView[@text="Network"]')
    const blank = strategies(locatorsFor(tree, tree.nodes[4]!))
    expect(blank['-android uiautomator']![0])
      .toBe('new UiSelector().className("android.widget.TextView").instance(2)')
    expect(blank.xpath![0]).toBe('/hierarchy/android.widget.FrameLayout[1]/android.widget.TextView[3]')
  })

  it('offers iOS locators and combines attributes until one element matches', () => {
    const tree = parseUiSource(ios, 'iOS')
    expect(strategies(locatorsFor(tree, tree.nodes[1]!))).toEqual({
      'accessibility id': ['General', 1]
      , '-ios predicate string': ['type == "XCUIElementTypeButton" AND name == "General"', 1]
      , '-ios class chain': ['**/XCUIElementTypeButton[`name == "General"`]', 1]
      , xpath: ['//XCUIElementTypeButton[@name="General"]', 1]
      , 'class name': ['XCUIElementTypeButton', 3]
    })
    const previous = strategies(locatorsFor(tree, tree.nodes[3]!))
    expect(previous['accessibility id']).toEqual(['Back', 2])
    expect(previous['-ios predicate string']![0])
      .toBe('type == "XCUIElementTypeButton" AND label == "Previous"')
    const text = strategies(locatorsFor(tree, tree.nodes[4]!))
    expect(text['-ios predicate string']![0]).toBe('type == "XCUIElementTypeStaticText" AND value == "Say \\"hi\\""')
    expect(text.xpath![0]).toBe('//XCUIElementTypeStaticText[@value=\'Say "hi"\']')
  })
})
