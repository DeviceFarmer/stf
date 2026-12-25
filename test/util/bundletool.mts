import assert from 'node:assert/strict'
import fsCallbacks from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {Writable} from 'node:stream'

import sinon from 'sinon'

import bundletool from '../../lib/util/bundletool.js'

// Stands in for `java`. The bundle says what to do: which entries to put into the archive, how
// many copies of its marker the APK gets, and the exit status.
const JAVA = `#!${process.execPath}
const fs = require('node:fs')
const zlib = require('node:zlib')
if (process.argv[2] === '-version') {
  console.error('openjdk version "17.0.1"')
  process.exit()
}
const option = name => process.argv.find(arg => arg.startsWith('--' + name + '=')).split('=')[1]
fs.accessSync(option('ks'))
const {marker, copies = 1, entries = ['toc.pb', 'universal.apk'], status = 0} =
  JSON.parse(fs.readFileSync(option('bundle')))
const locals = [], centrals = []
let offset = 0
for (const entry of entries) {
  const name = Buffer.from(entry), data = Buffer.from(marker.repeat(copies))
  const common = Buffer.alloc(26)
  common.writeUInt16LE(20, 0)
  common.writeUInt32LE(zlib.crc32(data), 10)
  common.writeUInt32LE(data.length, 14)
  common.writeUInt32LE(data.length, 18)
  common.writeUInt16LE(name.length, 22)
  const local = Buffer.concat([Buffer.from('PK\\x03\\x04'), common, name, data])
  const tail = Buffer.alloc(14)
  tail.writeUInt32LE(offset, 10)
  centrals.push(Buffer.from('PK\\x01\\x02\\x14\\x00'), common, tail, name)
  locals.push(local)
  offset += local.length
}
const central = Buffer.concat(centrals), end = Buffer.alloc(22)
end.write('PK\\x05\\x06')
end.writeUInt16LE(entries.length, 8)
end.writeUInt16LE(entries.length, 10)
end.writeUInt32LE(central.length, 12)
end.writeUInt32LE(offset, 16)
fs.writeFileSync(option('output'), Buffer.concat([...locals, central, end]))
process.exit(status)
`

const KEYTOOL = `#!${process.execPath}
const fs = require('node:fs')
fs.writeFileSync(process.argv[process.argv.indexOf('-keystore') + 1], '')
process.exit(process.env.KEYTOOL_STATUS)
`

describe('bundletool', function() {
  // Every conversion starts several processes
  this.timeout(20000)

  let root: string, uploads: string, ksPath: string
  const {PATH} = process.env

  beforeEach(async() => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'stf-bundletool-'))
    uploads = path.join(root, 'uploads')
    ksPath = path.join(root, 'keys', 'test.keystore')
    for (const folder of ['bin', 'keys', 'uploads']) {
      await fs.mkdir(path.join(root, folder))
    }
    await fs.writeFile(path.join(root, 'bin', 'java'), JAVA, {mode: 0o755})
    await fs.writeFile(path.join(root, 'bin', 'keytool'), KEYTOOL, {mode: 0o755})
    await fs.writeFile(path.join(root, 'bundletool.jar'), '')
    process.env.PATH = path.join(root, 'bin') + path.delimiter + PATH
    process.env.KEYTOOL_STATUS = '0'
  })

  afterEach(async() => {
    process.env.PATH = PATH
    delete process.env.KEYTOOL_STATUS
    await fs.rm(root, {recursive: true, force: true})
  })

  async function convert(name: string, bundle: object) {
    const file = {path: path.join(uploads, name), isAab: true}
    await fs.writeFile(file.path, JSON.stringify(bundle))
    const result = await bundletool({
      bundletoolPath: path.join(root, 'bundletool.jar')
    , file
    , keystore: {
        ksPath, ksKeyAlias: 'test', ksPass: 'test', ksKeyPass: 'test', ksKeyalg: 'RSA'
      , ksValidity: 1, ksKeysize: 2048, ksDname: 'CN=test'
      }
    })
    assert.equal(result, file)
    return fs.readFile(file.path, 'utf8')
  }

  it('gives each of several bundles converted at once its own APK', async() => {
    const markers = ['a', 'b', 'c', 'd']
    const apks = await Promise.all(
      markers.map(marker => convert(marker, {marker, copies: 5000000})))
    // Not equal(), which would print the whole APK
    assert.ok(apks.every((apk, i) => apk === markers[i]!.repeat(5000000)))
    assert.deepEqual((await fs.readdir(uploads)).sort(), markers)
    assert.deepEqual(await fs.readdir(path.dirname(ksPath)), ['test.keystore'])
  })

  ;[
    {title: 'bundletool fails', bundle: {status: 1}, error: /Exited with status 1/}
  , {title: 'there is no universal.apk', bundle: {entries: ['toc.pb']}, error: /no universal\.apk/}
  , {
      title: 'an entry points out of the folder'
    , bundle: {entries: ['../escaped', 'universal.apk']}
    , error: /invalid relative path/
    }
  ].forEach(({title, bundle, error}) => {
    it('rejects and leaves only the upload when ' + title, async() => {
      await assert.rejects(convert('upload', {marker: 'a', ...bundle}), error)
      assert.deepEqual(await fs.readdir(uploads), ['upload'])
    })
  })

  it('rejects and leaves only the upload when the APK cannot be written', async() => {
    const stub = sinon.stub(fsCallbacks, 'createWriteStream').callsFake(() => new Writable({
      write(chunk, encoding, callback) {
        callback(new Error('no space left'))
      }
    }) as unknown as fsCallbacks.WriteStream)
    try {
      await assert.rejects(convert('upload', {marker: 'a'}), /no space left/)
    }
    finally {
      stub.restore()
    }
    assert.deepEqual(await fs.readdir(uploads), ['upload'])
  })

  it('writes no entry but universal.apk', async() => {
    assert.equal(await convert('upload', {marker: 'a', entries: ['x/y', 'universal.apk']}), 'a')
    assert.deepEqual(await fs.readdir(uploads), ['upload'])
  })

  it('does not keep the keystore of a failed keytool', async() => {
    process.env.KEYTOOL_STATUS = '1'
    await assert.rejects(convert('upload', {marker: 'a'}), /Keystore not found/)
    assert.deepEqual(await fs.readdir(path.dirname(ksPath)), [])
    process.env.KEYTOOL_STATUS = '0'
    assert.equal(await convert('upload', {marker: 'a'}), 'a')
  })
})
