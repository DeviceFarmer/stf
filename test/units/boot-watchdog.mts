import assert from 'node:assert'
import childProcess, {type ChildProcess} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')

describe('boot-watchdog.sh', function() {
  // They start processes, which can take seconds on a busy machine
  this.timeout(60000)

  let directory: string
    , env: NodeJS.ProcessEnv
    , action: ChildProcess | null

  beforeEach(function() {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-boot-watchdog-'))
    const bin = path.join(directory, 'bin')
    fs.mkdirSync(bin)
    const programs = {
      // Stands in for stop-emulator.mts, and tells whether the action was still there
      node: 'kill -0 "$(cat "$TEST_DIR/action")" && echo "$1" >> "$TEST_DIR/stopped"'
    , timeout: 'echo "emulator-5554 offline"'
      // LEG_STARTS: seconds of one wait of the watchdog, in which the leg starts
    , sleep: '[ -z "$LEG_STARTS" ] || mkdir "$RUNNER_TEMP/boot-watchdog/claimed"\n' +
        'exec /bin/sleep "${LEG_STARTS:-0.3}"'
    }
    for (const [name, script] of Object.entries(programs)) {
      fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${script}\n`, {mode: 0o755})
    }
    action = null
    env = {
      ...process.env
    , PATH: bin + path.delimiter + process.env.PATH
    , TEST_DIR: directory
    , RUNNER_TEMP: path.join(directory, 'temp')
    , STF_LOG_DIR: path.join(directory, 'logs')
    , LEG_STARTS: ''
    , BOOT_WATCHDOG_GRACE: '0'
    }
  })

  afterEach(function() {
    // The watchdog leaves once the action is gone
    action?.kill('SIGKILL')
    fs.rmSync(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
  })

  const stopped = () => fs.existsSync(path.join(directory, 'stopped'))

  function arm(limit: number) {
    // As the emulator action does it, with $PPID as its own pid
    const line = `bash .github/scripts/boot-watchdog.sh "$PPID" ${limit}`
    action = childProcess.spawn(process.execPath, ['-e', `
      require('fs').writeFileSync(process.env.TEST_DIR + '/action', String(process.pid))
      const {spawnSync} = require('child_process')
      const {status, stdout} = spawnSync('sh', ['-c', ${JSON.stringify(line)}])
      process.stdout.write('armed ' + status + stdout + '\\n')
      setInterval(() => {}, 1000)
    `], {cwd: root, env, stdio: ['ignore', 'pipe', 'inherit']})
    return once(action.stdout!, 'data').then(([data]) => String(data))
  }

  function leg() {
    return childProcess.spawnSync('bash'
    , ['.github/scripts/with-emulator-cleanup.sh', '-c', 'echo leg ran']
    , {cwd: root, env, encoding: 'utf8'})
  }

  const watching = () => childProcess.execFileSync('ps', ['-eo', 'args='], {encoding: 'utf8'})
    .includes(`boot-watchdog.sh ${action!.pid} `)

  async function until(done: () => boolean) {
    for (const end = Date.now() + 40000; !done();) {
      assert.ok(Date.now() < end, 'it takes too long')
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }

  it('stops the emulator and then the action when the emulator does not boot', async function() {
    // spawnSync() returning at all shows that the watchdog keeps no output of the action open
    assert.match(await arm(1), /^armed 0\n/)
    const [, signal] = await once(action!, 'exit')
    assert.equal(signal, 'SIGTERM')
    assert.equal(fs.readFileSync(path.join(directory, 'stopped'), 'utf8')
    , '.github/scripts/stop-emulator.mts\n')
    assert.match(fs.readFileSync(path.join(directory, 'logs/boot-watchdog.txt'), 'utf8')
    , /did not finish booting within 1 s[^]*emulator-5554 offline/)
  })

  it('leaves the emulator alone once the leg has started', async function() {
    await arm(1000)
    assert.equal(watching(), true)
    const run = leg()
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /leg ran/)
    fs.rmSync(path.join(directory, 'stopped'))
    await until(() => !watching())
    assert.equal(stopped(), false)
    // Nothing for the artifact of a leg that booted
    assert.equal(fs.existsSync(path.join(directory, 'logs')), false)
  })

  it('leaves the emulator alone when the leg starts just before the limit', async function() {
    env.LEG_STARTS = '4'
    await arm(4)
    await until(() => !watching())
    assert.equal(stopped(), false)
    assert.equal(action!.exitCode ?? action!.signalCode, null)
  })

  it('does not run the leg on an emulator that is being stopped', async function() {
    await arm(1)
    await until(stopped)
    const run = leg()
    assert.equal(run.status, 1)
    assert.equal(run.stdout, '')
    assert.match(run.stderr, /took too long to boot/)
  })

  it('leaves when the action ends by itself', async function() {
    await arm(1000)
    action!.kill('SIGKILL')
    await until(() => !watching())
    assert.equal(fs.existsSync(path.join(directory, 'temp/boot-watchdog/claimed')), false)
  })

  it('watches the second attempt after the first one was claimed', async function() {
    const claimed = path.join(directory, 'temp/boot-watchdog/claimed')
    fs.mkdirSync(claimed, {recursive: true})
    await arm(1)
    await once(action!, 'exit')
    assert.equal(stopped(), true)
  })

  it('does not fail the step when it can not watch', async function() {
    delete env.RUNNER_TEMP
    assert.match(await arm(1), /^armed 0::warning::/)
  })
})
