import assert from 'node:assert'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

var bin: string

// The programs that android-leg.sh runs. They are written once, as macOS can take long to check
// a program when it first runs, and use what the shell has built in, to start fewer processes.
function fakePrograms() {
  var scripts: Record<string, string> = {
    // Ends the command that is said to hang at once, if it has the time limit
    timeout: [
      'case "$*" in "-k 5 $ADB_TIMEOUT adb $SIM_TEST_HANGS"*)'
    , '  echo hang >> "$SIM_TEST_DIR/events"'
    , '  exit 124 ;;'
    , 'esac'
    , '[ "$1" != -k ] || shift 2'
    , 'shift'
    , 'exec "$@"'
    ].join('\n')
  , adb: [
      'case "$*" in'
    , '  *"shell getprop gsm.sim.state")'
    , '    count=0'
    , '    [ ! -f "$SIM_TEST_DIR/count" ] || read -r count < "$SIM_TEST_DIR/count"'
    , '    echo "$((count + 1))" > "$SIM_TEST_DIR/count"'
      // The last state stays
    , '    while read -r line; do'
    , '      state=$line'
    , '      [ "$count" -gt 0 ] || break'
    , '      count=$((count - 1))'
    , '    done < "$SIM_TEST_DIR/states"'
    , '    printf "sim:%s\\n" "$state" >> "$SIM_TEST_DIR/events"'
    , '    if [ "$state" = FAIL ]; then'
    , '      echo "getprop failed: device offline" >&2'
    , '      exit 1'
    , '    fi'
    , '    printf "%s\\n" "$state" > "$SIM_TEST_DIR/current"'
    , '    printf "%s\\n" "$state"'
    , '    ;;'
    , '  *"shell getprop sys.boot_completed") echo 1 ;;'
    , '  *"shell getprop ro.build.version.sdk") echo 34 ;;'
    , '  *"shell getprop ro.product.cpu.abi") echo x86_64 ;;'
    , '  *"shell echo adb-ok") echo adb-ok ;;'
      // As on the images that run adbd as root from boot. Without an answer open-input.sh asks
      // 30 times.
    , '  *"shell echo root="*) echo root= ;;'
    , '  *"shell id") echo "uid=0(root) gid=0(root)" ;;'
    , 'esac'
    ].join('\n')
  , bash: [
      'if [ "$1" = .github/scripts/start-stf.sh ]; then'
    , '  cp "$SIM_TEST_DIR/current" "$SIM_TEST_DIR/registered"'
    , '  echo start >> "$SIM_TEST_DIR/events"'
    , '  exit 0'
    , 'fi'
    , 'exec /bin/bash "$@"'
    ].join('\n')
  , node: [
      'case "${1:-}:${2:-}" in'
    , '  .github/scripts/stf-devices.mts:subscriber)'
    , '    echo subscriber >> "$SIM_TEST_DIR/events"'
    , '    state=$(cat "$SIM_TEST_DIR/registered")'
    , '    case ",$state," in'
    , '      *,READY,* | *,LOADED,*) exit 0 ;;'
    , '      *) exit 1 ;;'
    , '    esac'
    , '    ;;'
    , '  .github/scripts/stf-devices.mts:*) exit 0 ;;'
    , '  .github/scripts/playwright-checks.mts:*) exit 0 ;;'
    , '  .github/scripts/session-checks.mts:*) exit 0 ;;'
    , '  .github/scripts/merge-checks.mts:*) exit 0 ;;'
    , 'esac'
    , 'exec "$SIM_TEST_NODE" "$@"'
    ].join('\n')
  , sleep: 'exit 0'
  , npx: 'exit 0'
  }

  before(function() {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-sim-readiness-bin-'))
    Object.keys(scripts).forEach(function(name) {
      fs.writeFileSync(path.join(bin, name), scripts[name] + '\n', {mode: 0o755})
    })
  })

  after(function() {
    fs.rmSync(bin, {recursive: true, force: true})
  })
}

function runLeg(states: string[], env: Record<string, string> = {}) {
  var directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-sim-readiness-'))
  try {
    fs.writeFileSync(path.join(directory, 'states'), states.join('\n') + '\n')
    fs.writeFileSync(path.join(directory, 'current'), '')
    var checks = path.join(directory, 'checks.json')
    var result = childProcess.spawnSync('/bin/bash', ['.github/scripts/android-leg.sh'], {
      cwd: path.resolve(import.meta.dirname, '../..')
    , env: Object.assign({}, process.env, {
        PATH: bin + path.delimiter + process.env.PATH
      , SIM_TEST_DIR: directory
      , SIM_TEST_NODE: process.execPath
      , STF_DEVICE_SERIAL: 'sim-test'
      , STF_LOG_DIR: path.join(directory, 'logs')
      , CHECKS_FILE: checks
      , ADB_TIMEOUT: '60'
      , SIM_TEST_HANGS: 'nothing'
      }, env)
    , encoding: 'utf8'
    , timeout: 50000
    })
    assert.equal(result.status, 0, result.stderr)
    return {
      checks: JSON.parse(fs.readFileSync(checks, 'utf8'))
    , events: fs.readFileSync(path.join(directory, 'events'), 'utf8').trim().split('\n')
    , stderr: result.stderr
    }
  }
  finally {
    fs.rmSync(directory, {recursive: true, force: true})
  }
}

describe('Android leg SIM readiness', function() {
  // Each starts dozens of processes, which can take many seconds on a busy machine
  this.timeout(60000)
  fakePrograms()

  it('should wait for a delayed SIM before STF captures the device identity', function() {
    var run = runLeg(['NOT_READY', 'LOADED'])
    assert.equal(run.checks.subscriber_properties, 'pass')
    assert.deepEqual(run.events, ['sim:NOT_READY', 'sim:LOADED', 'start', 'subscriber'])
  })

  ;['READY', 'ABSENT,READY', 'NOT_READY,LOADED'].forEach(function(state) {
    it('should recognize a usable SIM before registration in state ' + state, function() {
      var run = runLeg([state])
      assert.equal(run.checks.subscriber_properties, 'pass')
      assert.deepEqual(run.events, ['sim:' + state, 'start', 'subscriber'])
    })
  })

  it('should not require subscriber fields when the SIM remains absent', function() {
    var run = runLeg(['ABSENT'])
    assert.equal(run.checks.subscriber_properties, 'pass')
    assert.equal(run.events.indexOf('subscriber'), -1)
    assert.equal(run.events[0], 'sim:ABSENT')
    assert.equal(run.events[run.events.length - 1], 'start')
  })

  it('should fail SIM validation when ADB cannot read the SIM state', function() {
    var run = runLeg(['FAIL'])
    assert.equal(run.checks.subscriber_properties, 'fail')
    assert.equal(run.events.indexOf('subscriber'), -1)
    assert.match(run.stderr, /getprop failed: device offline/)
  })

  it('should not reuse an earlier SIM read after ADB stops responding', function() {
    var run = runLeg(['ABSENT', 'FAIL'])
    assert.equal(run.checks.subscriber_properties, 'fail')
  })
})

describe('Android leg with an adbd that stopped answering', function() {
  this.timeout(60000)
  fakePrograms()

  it('should give up on diagnostics it cannot get', function() {
    var run = runLeg(['READY'], {
      ADB_TIMEOUT: '7'
    , SIM_TEST_HANGS: '-s sim-test logcat'
    })
    assert.equal(run.checks.subscriber_properties, 'pass')
    assert.equal(run.events.pop(), 'hang')
  })
})

describe('stop-attempt.sh', function() {
  this.timeout(20000)

  // `sleep` stands in for all of them. `detached` gives a process its own session, as
  // Playwright does with the browser.
  function start(env: Record<string, string>) {
    return childProcess.spawn('bash', ['-c', 'trap "" TERM; sleep 60 & sleep 60'], {
      env: Object.assign({}, process.env, env)
    , detached: true
    , stdio: 'ignore'
    })
  }

  function alive(session: number) {
    return childProcess.execFileSync('ps', ['-eo', 'pgid=,stat='], {encoding: 'utf8'})
      .split('\n').filter(function(line) {
        var fields = line.trim().split(/\s+/)
        return fields[0] === String(session) && fields[1]!.charAt(0) !== 'Z'
      }).length
  }

  it('should stop what an attempt started and nothing else', async function() {
    if (process.platform !== 'linux') {
      this.skip()
    }
    var attempt = start({STF_CI_ATTEMPT: '1'})
    var other = start({STF_CI_ATTEMPTS: '1', OTHER: 'STF_CI_ATTEMPT=1'})
    try {
      while (alive(attempt.pid!) < 3 || alive(other.pid!) < 3) {
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      // Async, so that node can reap the bash that is its own child
      var status = await new Promise(function(resolve) {
        childProcess.spawn('bash', ['.github/scripts/stop-attempt.sh'], {
          cwd: path.resolve(import.meta.dirname, '../..')
        , stdio: 'ignore'
        }).on('close', resolve)
      })
      assert.equal(status, 0)
      assert.equal(alive(attempt.pid!), 0)
      assert.equal(alive(other.pid!), 3)
    }
    finally {
      [attempt, other].forEach(function(child) {
        try {
          process.kill(-child.pid!, 'SIGKILL')
        }
        catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH')
        }
      })
    }
  })
})
