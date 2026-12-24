import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {shell} from '../../.github/scripts/adb-shell.mts'
import {LAYERS, merge, notApplicable, reasonOf, statusOf} from '../../.github/scripts/checks.mts'

const root = path.resolve(import.meta.dirname, '../..')

describe('CI checks', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-ci-checks-'))
  })

  afterEach(() => {
    fs.rmSync(dir, {recursive: true, force: true})
  })

  function node(script: string, args: string[], env: Record<string, string> = {}) {
    const result = childProcess.spawnSync(process.execPath, [
      path.join(root, '.github/scripts', script), ...args
    ], {encoding: 'utf8', env: {...process.env, GITHUB_OUTPUT: '', ...env}})
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }

  function verdict(changes: Record<string, string>) {
    const checks: Record<string, string> = {}
    LAYERS.forEach(layer => {
      checks[layer.key] = 'pass'
    })
    const file = path.join(dir, 'checks.json')
    fs.writeFileSync(file, JSON.stringify({...checks, ...changes}))
    return node('android-verdict.mts', [], {CHECKS_FILE: file, EMULATOR_OUTCOME: 'success'})
  }

  it('does not take a missing reason for a result', () => {
    assert.throws(() => notApplicable(' '))
    assert.equal(statusOf('na: '), 'na: ')
    assert.equal(statusOf('na: no encoder'), 'na')
    assert.equal(reasonOf('na: no encoder'), 'no encoder')
    assert.equal(reasonOf('pass'), null)
  })

  it('lets a failure win over everything and not applicable win over a pass', () => {
    const na = notApplicable('no encoder')
    assert.equal(merge('skip', na), na)
    assert.equal(merge(na, 'skip'), na)
    assert.equal(merge(na, 'pass'), na)
    assert.equal(merge('pass', na), na)
    assert.equal(merge(na, 'fail'), 'fail')
  })

  it('passes a leg with a check that does not apply and says why', () => {
    const out = verdict({screen_stream: "na: can't encode"})
    assert.match(out, /^status=pass$/m)
    // the workflow puts the details between single quotes
    assert.match(out, /^details=.*not applicable: Screen \(cant encode\)$/m)
  })

  it('fails a leg with a gating check that was skipped or has no reason', () => {
    const skipped = verdict({screen_stream: 'skip'})
    assert.match(skipped, /^status=fail\ndetails=stopped before: screen_stream$/m)
    assert.match(verdict({screen_stream: 'na: '}), /^status=fail$/m)
    assert.match(verdict({touch_roundtrip: 'fail'}), /^status=fail$/m)
  })

  it('reads the reason from a passed Playwright test only', () => {
    const annotations = [{type: 'not-applicable', description: 'no encoder'}]
    const report = path.join(dir, 'report.json')
    const out = path.join(dir, 'out.json')
    function checksOf(status: string) {
      fs.writeFileSync(report, JSON.stringify({specs: [{
        title: '[check:screen_stream] frames', tests: [{status, annotations}]
      }]}))
      node('playwright-checks.mts', [report, out])
      return JSON.parse(fs.readFileSync(out, 'utf8')).checks
    }
    assert.deepEqual(checksOf('expected'), {screen_stream: 'na: no encoder'})
    assert.deepEqual(checksOf('unexpected'), {screen_stream: 'fail'})
    assert.deepEqual(checksOf('skipped'), {screen_stream: 'skip'})
  })

  it('runs an adb shell again if it ended before the marker', async() => {
    const calls = path.join(dir, 'calls')
    fs.writeFileSync(path.join(dir, 'adb'), `#!/bin/sh
echo call >> '${calls}'
echo file
[ "$(wc -l < '${calls}')" -lt 2 ] && exit 255
echo stf-ci-done
`, {mode: 0o755})
    const before = process.env.PATH
    process.env.PATH = dir + path.delimiter + before
    try {
      assert.equal(await shell('serial', 'ls'), 'file')
    }
    finally {
      process.env.PATH = before
    }
    assert.equal(fs.readFileSync(calls, 'utf8'), 'call\ncall\n')
  })
})
// They start processes, which can take seconds on a busy machine.
.timeout(10000)
