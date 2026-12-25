import cp from 'node:child_process'
import fs from 'node:fs/promises'
import {createRequire} from 'node:module'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'

import {expect} from 'chai'

var execFile = util.promisify(cp.execFile)
var requireFromHere = createRequire(import.meta.url)
var buildScript = requireFromHere.resolve('../../build.mts')

describe('Build translate', function() {
  // Each starts up to three processes, which can take many seconds on a busy machine
  this.timeout(60000)

  var directory: string

  async function runBuild(args: string[], extraEnv?: Record<string, string>) {
    return execFile(process.execPath, [buildScript].concat(args), {
      cwd: directory
    , env: Object.assign({}, process.env, extraEnv)
    })
  }

  beforeEach(async function() {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-translate-'))
    await fs.mkdir(path.join(directory, 'res', 'app', 'src', 'ui'), {recursive: true})
    await fs.mkdir(path.join(directory, 'res', 'common', 'lang', 'po'), {recursive: true})
    await fs.writeFile(
      path.join(directory, 'res', 'common', 'lang', 'langs.json')
    , JSON.stringify({en: 'English'})
    )
  })

  afterEach(async function() {
    await fs.rm(directory, {recursive: true, force: true})
  })

  it('sorts by code units across locales and writes deduplicated file-only references',
    async function() {
      await fs.writeFile(
        path.join(directory, 'res', 'app', 'src', 'ui', 'Zebra.tsx')
      , [
          'export function Zebra() {'
        , '  t(\'Take control to view and interact with the device.\')'
        , '  t(\'Charging\')'
        , '  t(\'iPhone status\')'
        , '  return t(\'Cancel\')'
        , '}'
        ].join('\n')
      )
      await fs.writeFile(
        path.join(directory, 'res', 'app', 'src', 'ui', 'Alpha.tsx')
      , [
          'export function Alpha() {'
        , '  t(\'Take Screenshot\')'
        , '  t(\'Class\')'
        , '  t(\'Items per page\')'
        , '  t(\'Cancel\')'
        , '  tn(2, \'One device\', \'{{count}} devices\')'
        , '  return t(\'Cancel\')'
        , '}'
        ].join('\n')
      )

      await runBuild(['translate-extract'], {LANG: 'cs_CZ.UTF-8', LC_ALL: 'cs_CZ.UTF-8'})
      var potCs = await fs.readFile(
        path.join(directory, 'res', 'common', 'lang', 'po', 'stf.pot')
      , 'utf8'
      )

      await runBuild(['translate-extract'], {LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8'})
      var potTr = await fs.readFile(
        path.join(directory, 'res', 'common', 'lang', 'po', 'stf.pot')
      , 'utf8'
      )

      expect(potCs).to.equal(potTr)
      expect(potCs).to.equal([
        'msgid ""'
      , 'msgstr ""'
      , '"Content-Type: text/plain; charset=UTF-8\\n"'
      , ''
      , '#: res/app/src/ui/Alpha.tsx'
      , '#: res/app/src/ui/Zebra.tsx'
      , 'msgid "Cancel"'
      , 'msgstr ""'
      , ''
      , '#: res/app/src/ui/Zebra.tsx'
      , 'msgid "Charging"'
      , 'msgstr ""'
      , ''
      , '#: res/app/src/ui/Alpha.tsx'
      , 'msgid "Class"'
      , 'msgstr ""'
      , ''
      , '#: res/app/src/ui/Alpha.tsx'
      , 'msgid "Items per page"'
      , 'msgstr ""'
      , ''
      , '#: res/app/src/ui/Alpha.tsx'
      , 'msgid "One device"'
      , 'msgid_plural "{{count}} devices"'
      , 'msgstr[0] ""'
      , 'msgstr[1] ""'
      , ''
      , '#: res/app/src/ui/Alpha.tsx'
      , 'msgid "Take Screenshot"'
      , 'msgstr ""'
      , ''
      , '#: res/app/src/ui/Zebra.tsx'
      , 'msgid "Take control to view and interact with the device."'
      , 'msgstr ""'
      , ''
      , '#: res/app/src/ui/Zebra.tsx'
      , 'msgid "iPhone status"'
      , 'msgstr ""'
      , ''
      ].join('\n'))

      // Shifting line numbers in a source file must not invalidate stf.pot
      await fs.writeFile(
        path.join(directory, 'res', 'app', 'src', 'ui', 'Alpha.tsx')
      , '\n\n\n' + await fs.readFile(
          path.join(directory, 'res', 'app', 'src', 'ui', 'Alpha.tsx')
        , 'utf8'
        )
      )
      await runBuild(['translate-check'])
    })

  it('fails translate-check when stf.pot order or references are hand-edited', async function() {
    await fs.writeFile(
      path.join(directory, 'res', 'app', 'src', 'ui', 'Panel.tsx')
    , 't(\'Beta\')\nt(\'Alpha\')\n'
    )

    var potPath = path.join(directory, 'res', 'common', 'lang', 'po', 'stf.pot')
    await fs.writeFile(potPath, [
      'msgid ""'
    , 'msgstr ""'
    , '"Content-Type: text/plain; charset=UTF-8\\n"'
    , ''
    , '#: res/app/src/ui/Panel.tsx'
    , 'msgid "Beta"'
    , 'msgstr ""'
    , ''
    , '#: res/app/src/ui/Panel.tsx'
    , 'msgid "Alpha"'
    , 'msgstr ""'
    , ''
    ].join('\n'))

    var failed = false
    try {
      await runBuild(['translate-check'])
    }
    catch (error) {
      failed = true
      var stderr = (error as {stderr?: string}).stderr || ''
      expect(stderr).to.include('entries, order or source file references do not match')
    }
    expect(failed).to.equal(true)
  })
  it('skips empty msgids and round-trips control characters through gettext-parser',
    async function() {
      await fs.writeFile(
        path.join(directory, 'res', 'app', 'src', 'ui', 'Panel.tsx')
      , 't(\'\')\nt(\'a\\u0007b\\tc\\u000bd\\fe\\bf\\r"g\\\\h\')\n'
      )
      await runBuild(['translate-extract'])

      var pot = await fs.readFile(
        path.join(directory, 'res', 'common', 'lang', 'po', 'stf.pot')
      , 'utf8'
      )
      expect(pot.match(/^msgid ""$/gm)).to.have.length(1)

      var gettextParser = await import('gettext-parser')
      var msgids = Object.keys(gettextParser.po.parse(pot).translations['']!)
        .filter(Boolean)
      expect(msgids).to.deep.equal(['a\u0007b\tc\u000bd\fe\bf\r"g\\h'])

      await runBuild(['translate-check'])
    })

  it('reports an unparseable stf.pot instead of crashing', async function() {
    await fs.writeFile(
      path.join(directory, 'res', 'app', 'src', 'ui', 'Panel.tsx')
    , 't(\'Alpha\')\n'
    )

    var potPath = path.join(directory, 'res', 'common', 'lang', 'po', 'stf.pot')
    await fs.writeFile(potPath, [
      '<<<<<<< HEAD'
    , 'msgid ""'
    , 'msgstr ""'
    , '"Content-Type: text/plain; charset=UTF-8\\n"'
    , ''
    , '#: res/app/src/ui/Panel.tsx'
    , 'msgid "Alpha"'
    , 'msgstr ""'
    , ''
    ].join('\n'))

    var failed = false
    try {
      await runBuild(['translate-check'])
    }
    catch (error) {
      failed = true
      var stderr = (error as {stderr?: string}).stderr || ''
      expect(stderr).to.include('stf.pot cannot be parsed')
    }
    expect(failed).to.equal(true)
  })
})
