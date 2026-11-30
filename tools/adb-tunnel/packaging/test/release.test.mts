import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, readFile, rm, writeFile, mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {after, before, test} from 'node:test'
import {buildRelease} from '../build-release.mts'
import {generateFormula} from '../generate-formula.mts'
import {stageRelease} from '../stage-release.mts'
import {archiveFiles, sha256, unpackRelease} from '../archive.mts'

let directory: string
let artifact: string
let version: string
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'stc-release-test-'))
  const first = await buildRelease({out: join(directory, 'first'), offline: true})
  version = first.version
  artifact = join(directory, 'first', first.artifact)
})
after(async () => {if (directory) await rm(directory, {recursive: true, force: true})})

test('release contains only portable client runtime and the pinned ws dependency', async() => {
  const bytes = await readFile(artifact)
  const files = unpackRelease(bytes, `stc-${version}`)
  const names = files.map(file => file.path)
  assert.ok(names.includes('node_modules/ws/lib/websocket.js'))
  assert.ok(names.includes('node_modules/ws/LICENSE'))
  assert.ok(names.includes('package-lock.json'))
  assert.ok(files.find(file => file.path === 'stc.mts')?.executable)
  assert.ok(names.includes('auth.mts'))
  assert.ok(names.includes('keychain.mts'))
  assert.ok(names.includes('token-input.mts'))
  assert.ok(!names.some(name => !name.startsWith('node_modules/ws/') &&
    /(?:gateway|server|access|guard|test|\.node$|\.npmrc|\.env)/.test(name)))
  assert.equal(JSON.parse(files.find(file => file.path === 'node_modules/ws/package.json')!.data.toString()).version, '8.22.0')
  const checksum = await readFile(artifact + '.sha256', 'utf8')
  assert.equal(checksum, `${sha256(bytes)}  stc-${version}.tar.gz\n`)
})

test('identical locked inputs produce byte-identical release archives', async() => {
  const second = await buildRelease({out: join(directory, 'second'), offline: true})
  assert.deepEqual(await readFile(join(directory, 'second', second.artifact)), await readFile(artifact))
})

test('staged client works outside the checkout with no npm, SDK, or credentials', async() => {
  const executable = await stageRelease({artifact, prefix: join(directory, 'installed')})
  const env = {...process.env, HOME: join(directory, 'home'), XDG_CONFIG_HOME: join(directory, 'config'),
    NODE_PATH: '', STF_ACCESS_TOKEN: '', ANDROID_SDK_ROOT: '', ANDROID_HOME: ''}
  const run = (args: string[]) => execFileSync(executable, args, {cwd: directory, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']})
  assert.match(run(['--version']), new RegExp(version.replaceAll('.', '\\.')))
  assert.match(run(['auth', 'login', '--help']), /--server/)
  assert.match(run(['adb', 'list', '--help']), /stc adb list/)
  assert.match(run(['adb', 'connect', '--help']), /connect|serial/i)
  execFileSync(process.execPath, ['--input-type=module', '-e',
    `await import(${JSON.stringify(pathToFileURL(join(directory, 'installed/libexec/client.mts')).href)})`], {cwd: directory, env})
  assert.throws(() => run(['adb', 'connect']))
})

test('staging preserves the existing server prefix and uses a separate stc command', async() => {
  const prefix = join(directory, 'occupied')
  await mkdir(join(prefix, 'bin'), {recursive: true})
  await writeFile(join(prefix, 'bin/stf'), 'existing server command\n')
  await assert.rejects(stageRelease({artifact, prefix}), {code: 'EEXIST'})
  const stcPrefix = join(directory, 'stc')
  const executable = await stageRelease({artifact, prefix: stcPrefix})
  assert.equal(executable, join(stcPrefix, 'bin/stc'))
  const launcher = await readFile(executable, 'utf8')
  await assert.rejects(stageRelease({artifact, prefix: stcPrefix}), {code: 'EEXIST'})
  assert.equal(await readFile(join(prefix, 'bin/stf'), 'utf8'), 'existing server command\n')
  assert.equal(await readFile(executable, 'utf8'), launcher)
})

test('formula derives its checksum and version from the actual artifact', async() => {
  const formula = await generateFormula({artifact, out: join(directory, 'Formula/stc.rb')})
  assert.match(formula, /^class Stc < Formula/m)
  assert.ok(formula.includes(JSON.stringify(pathToFileURL(artifact).href)))
  assert.ok(formula.includes(`sha256 "${sha256(await readFile(artifact))}"`))
  assert.match(formula, /depends_on :macos/)
  assert.match(formula, /depends_on "node@24"/)
  assert.doesNotMatch(formula, /system "npm"|link_overwrite/)
  execFileSync('ruby', ['-c', join(directory, 'Formula/stc.rb')], {stdio: 'pipe'})
})

test('formula generation refuses a modified archive without an updated manifest', async() => {
  const copy = join(directory, 'tampered')
  await mkdir(copy)
  const original = await readFile(artifact)
  await writeFile(join(copy, `stc-${version}.tar.gz`), Buffer.concat([original, Buffer.from('changed')]))
  await writeFile(join(copy, `stc-${version}.manifest.json`), await readFile(join(directory, 'first', `stc-${version}.manifest.json`)))
  await assert.rejects(generateFormula({artifact: join(copy, `stc-${version}.tar.gz`), out: join(copy, 'stc.rb')}), /do not match/)
})

test('archive reader rejects traversal and writer normalizes file order and metadata', () => {
  const files = [{path: 'two', data: Buffer.from('2')}, {path: 'one', data: Buffer.from('1')}]
  assert.deepEqual(archiveFiles('package', files), archiveFiles('package', [...files].reverse()))
  assert.throws(() => unpackRelease(archiveFiles('package', [{path: '../escape', data: Buffer.from('bad')}]), 'package'), /Unsafe/)
})
