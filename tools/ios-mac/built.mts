import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Folders of runtimes that were stopped while they were building
function removeUnfinished(directory: string) {
  for (const name of fs.readdirSync(directory)) {
    const pid = /\.(\d+)\.tmp$/.exec(name)?.[1]
    if (pid) {
      try {
        process.kill(Number(pid), 0)
      }
      catch {
        fs.rmSync(path.join(directory, name), {recursive: true, force: true})
      }
    }
  }
}

// What is built on first use is kept in the home folder, as the user may not be allowed to write to
// the folder STF is installed in. The name has a hash of what it is made from, so a change of that
// gives a new one. Returns the path of the file or folder; `check` is a file that a folder needs.
export function builtOnce(
  name: string, content: string | Buffer, build: (output: string) => void, check = ''
) {
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 12)
  const target = path.join(os.homedir(), '.stf-ios-mac', `${name}-${hash}`)
  const exists = () => fs.existsSync(path.join(target, check))
  if (exists()) {
    return target
  }
  fs.mkdirSync(path.dirname(target), {recursive: true, mode: 0o700})
  removeUnfinished(path.dirname(target))
  // Built under a name of our own and renamed when complete, so that runtimes that start together
  // never use or overwrite something half-finished.
  const output = `${target}.${process.pid}.tmp`
  try {
    build(output)
    try {
      fs.renameSync(output, target)
    }
    catch {
      // Another runtime was faster, or the folder there is not complete any more
      if (!exists()) {
        fs.rmSync(target, {recursive: true, force: true})
        fs.renameSync(output, target)
      }
    }
  }
  finally {
    fs.rmSync(output, {recursive: true, force: true})
  }
  return target
}
