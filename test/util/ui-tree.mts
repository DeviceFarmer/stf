import assert from 'node:assert/strict'

import {readUiTree} from '../../lib/util/ui-tree.js'

const phone = {width: 1080, height: 2400}
const android = (nodes: string, rotation = 0) =>
  readUiTree(`<?xml version='1.0'?><hierarchy rotation="${rotation}">${nodes}</hierarchy>`, false
  , phone)

describe('UI tree', function() {
  it('lists what has a meaning and is on the screen', function() {
    assert.deepEqual(android(`
      <node index="0" text="" resource-id="" class="android.widget.FrameLayout" content-desc=""
        clickable="false" bounds="[0,0][1080,2400]">
        <node text="1 > 0 &amp;amp; &#10;&#x1F600;" resource-id="app:id/title" class="a.TextView"
          content-desc="Title" clickable="false" bounds="[10,20][110,70]" />
        <node text="" resource-id="" class="a.ImageView" content-desc="" clickable="true"
          bounds="[-20,2350][60,2500]" />
        <node text="Below" class="a.TextView" bounds="[0,2400][100,2500]" />
        <node text="Flat" class="a.TextView" bounds="[0,100][100,100]" />
        <node text="No bounds" class="a.TextView" />
      </node>`), {
      screen: phone
    , elements: [
        {type: 'a.TextView', id: 'app:id/title', text: '1 > 0 &amp; \n\u{1F600}'
          , description: 'Title', bounds: {x: 10, y: 20, width: 100, height: 50}}
      , {type: 'a.ImageView', clickable: true, bounds: {x: 0, y: 2350, width: 60, height: 50}}
      ]
    , truncated: false
    })
  })

  it('reads both kinds of quotes', function() {
    const {elements} = android('<node text=\'say "a>b" text="no" &apos;\' class="b" ' +
      'content-desc="it\'s" bounds="[0,0][9,9]" />')!
    assert.deepEqual([elements[0]!.text, elements[0]!.description, elements[0]!.type]
    , ['say "a>b" text="no" \'', "it's", 'b'])
  })

  it('uses the orientation of the dump', function() {
    const node = '<node text="a" class="b" bounds="[2000,0][2500,100]" />'
    assert.deepEqual(android(node, 3)!.screen, {width: 2400, height: 1080})
    assert.equal(android(node, 3)!.elements[0]!.bounds.width, 400)
    assert.deepEqual(android(node, 2)!.elements, [])
  })

  it('limits the answer', function() {
    const node = (text: string) => `<node text="${text}" class="b" bounds="[0,0][9,9]" />`
    const many = android(node('a').repeat(1001))!
    assert.deepEqual([many.elements.length, many.truncated], [1000, true])
    const long = android(node('a'.repeat(1001)))!
    assert.deepEqual([long.elements[0]!.text!.length, long.truncated], [1000, true])
    assert.equal(android(node('a').repeat(1000))!.truncated, false)
    const emoji = android(node('a'.repeat(999) + '\u{1F600}'))!
    assert.deepEqual([emoji.elements[0]!.text, emoji.truncated], ['a'.repeat(999), true])
  })

  it('needs a complete source', function() {
    assert.equal(readUiTree('', false, phone), null)
    assert.equal(readUiTree('ERROR: could not get idle state.', false, phone), null)
    assert.equal(readUiTree('<hierarchy rotation="0"><node text="a"', false, phone), null)
    assert.equal(readUiTree('undefined', true, phone), null)
    assert.equal(readUiTree('<html></html>', true, phone), null)
    assert.equal(readUiTree('<AppiumAUT><XCUIElementTypeApplication visible="true" x="0" y="0" ' +
      'width="0" height="0"/></AppiumAUT>', true, phone), null)
  })

  it('turns the points of an iPhone into pixels', function() {
    const source = `<?xml version="1.0" encoding="UTF-8"?><AppiumAUT>
      <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Settings" label="Settings"
        visible="true" x="0" y="0" width="874" height="402">
        <XCUIElementTypeSwitch name="wifi" label="Wi-Fi" value="1" visible="true"
          x="100" y="50.5" width="20" height="10"/>
        <XCUIElementTypeButton name="Hidden" label="Hidden" visible="false"
          x="1" y="1" width="20" height="10"/>
      </XCUIElementTypeApplication></AppiumAUT>`
    assert.deepEqual(readUiTree(source, true, {width: 1206, height: 2622}), {
      screen: {width: 2622, height: 1206}
    , elements: [
        {type: 'XCUIElementTypeApplication', id: 'Settings', text: 'Settings'
          , bounds: {x: 0, y: 0, width: 2622, height: 1206}}
      , {type: 'XCUIElementTypeSwitch', id: 'wifi', text: '1', description: 'Wi-Fi'
          , bounds: {x: 300, y: 152, width: 60, height: 30}}
      ]
    , truncated: false
    })
  })
})
