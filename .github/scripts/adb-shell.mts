//
// adb calls for the checks. No Playwright types in here, session-checks.mts uses
// them too.
//

import {execFile} from 'child_process'

export interface Result {
  code: number | null
  stdout: string
  stderr: string
}

export function run(command: string, args: string[], timeout = 30000) {
  return new Promise<Result>(function(resolve) {
    execFile(command, args, {timeout, maxBuffer: 16 * 1024 * 1024}, function(err, stdout, stderr) {
      // A string code (ENOENT) or none (killed at the timeout) is no exit code.
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0
      resolve({
        code
      , stdout: stdout.replace(/\r/g, '')
      , stderr: stderr + (code === null ? ' [' + err!.message.split('\n')[0] + ']' : '')
      })
    })
  })
}

export function sleep(ms: number) {
  return new Promise<void>(function(resolve) {
    setTimeout(resolve, ms)
  })
}

// adbd on Android 7 and 8 sometimes ends a shell without its exit code, so
// setup and probes go by a marker in the output instead. The command can run
// more than once.
export async function shell(serial: string, command: string) {
  let last: Result | null = null
  for (let attempt = 0; attempt < 5; attempt++) {
    last = await run('adb', ['-s', serial, 'shell', command + '\necho stf-ci-done'])
    const end = last.stdout.lastIndexOf('stf-ci-done')
    if (end !== -1) {
      return last.stdout.slice(0, end).trim()
    }
    console.log('  adb shell did not finish (exit ' + last.code + '), trying again')
    await sleep(500)
  }
  throw new Error('adb shell on ' + serial + ' did not finish: ' + command + ': ' + last!.stderr)
}
