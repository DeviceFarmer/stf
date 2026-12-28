import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {after, before, beforeEach, describe, it} from 'node:test'
import {builtOnce} from '../built.mts'

describe('What the Mac iOS runtime builds on first use', () => {
  const home = process.env.HOME
  let dir: string
  let builds: number

  // A folder with a program, like a Python environment
  const build = (content: string, during = () => {}) => builtOnce('tool', content, output => {
    builds++
    fs.mkdirSync(output)
    during()
    fs.writeFileSync(path.join(output, 'program'), content)
  }, 'program')
  const kept = () => fs.readdirSync(path.join(dir, '.stf-ios-mac'))

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-ios-built-'))
    process.env.HOME = dir
  })
  after(() => {
    process.env.HOME = home
    fs.rmSync(dir, {recursive: true, force: true})
  })
  beforeEach(() => {
    builds = 0
    fs.rmSync(path.join(dir, '.stf-ios-mac'), {recursive: true, force: true})
  })

  it('is kept in the home folder until what it is made from changes', () => {
    const first = build('one')
    assert.equal(path.dirname(first), path.join(dir, '.stf-ios-mac'))
    assert.equal(build('one'), first)
    assert.equal(builds, 1)
    assert.notEqual(build('two'), first)
    assert.equal(builds, 2)
  })

  it('leaves nothing behind when building fails, and is built the next time', () => {
    assert.throws(() => build('one', () => {
      throw new Error('No network')
    }), /No network/)
    assert.deepEqual(kept(), [])
    assert.ok(fs.existsSync(path.join(build('one'), 'program')))
  })

  it('removes what a stopped runtime left half-finished, but not what is being built', () => {
    const {pid} = spawnSync(process.execPath, ['--version'])
    const stopped = `tool-1.${pid}.tmp`
    const running = `tool-1.${process.ppid}.tmp`
    for (const name of [stopped, running]) {
      fs.mkdirSync(path.join(dir, '.stf-ios-mac', name, 'part'), {recursive: true})
    }
    const target = build('one')
    assert.deepEqual(kept().sort(), [path.basename(target), running].sort())
  })

  it('uses what another runtime finished in the meantime', () => {
    let other = ''
    const target = build('one', () => {
      // Under another name, as each process has its own
      const own = kept()[0]!
      const parked = path.join(dir, 'parked')
      fs.renameSync(path.join(dir, '.stf-ios-mac', own), parked)
      other = build('one')
      fs.writeFileSync(path.join(other, 'other'), '')
      fs.renameSync(parked, path.join(dir, '.stf-ios-mac', own))
    })
    assert.equal(target, other)
    assert.ok(fs.existsSync(path.join(target, 'other')))
    assert.deepEqual(kept(), [path.basename(target)])
  })

  it('is built again when its program is gone', () => {
    // As after an upgrade of the Python that the environment links to
    const target = build('one')
    fs.rmSync(path.join(target, 'program'))
    fs.symlinkSync('/nowhere', path.join(target, 'program'))
    assert.equal(build('one'), target)
    assert.equal(fs.readFileSync(path.join(target, 'program'), 'utf8'), 'one')
  })
})
