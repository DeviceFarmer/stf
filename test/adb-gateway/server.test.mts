import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {
  adbPorts, parseConfig, parseListen, parseProvider, resolveSettings
} from '../../lib/units/adb-gateway/settings.js'

test('derives the Remote ADB port of every device slot from a provider port range', () => {
  // Matches the provider's own allocation: groups of four, Remote ADB on the second port.
  assert.deepEqual(adbPorts(7400, 7403), [7401])
  assert.deepEqual(adbPorts(7400, 7410), [7401, 7405])
  assert.equal(adbPorts(7400, 7700).length, 75)
  assert.equal(adbPorts(7400, 7700).at(-1), 7697)
  assert.throws(() => adbPorts(7400, 7402), /at least one device/)
  assert.throws(() => adbPorts(7403, 7400), /ends before it starts/)
})

test('parses a provider given on the command line', () => {
  assert.deepEqual(parseProvider('compose=provider:7400-7407'),
    ['compose', {host: 'provider', adbPorts: [7401, 7405]}])
  assert.deepEqual(parseProvider('lab.1=[fd00::5]:7400-7403'),
    ['lab.1', {host: 'fd00::5', adbPorts: [7401]}])
  for (const spec of ['compose=provider:7400', 'provider:7400-7403', 'bad name=provider:7400-7403'
    , 'compose=provider:0-3', 'compose=provider:7400-99999']) {
    assert.throws(() => parseProvider(spec), spec)
  }
})

test('accepts a port range or explicit ports per provider in the config file', () => {
  assert.deepEqual(parseConfig({
    stfUrl: 'https://stf.example.test', publicUrl: 'https://stf.example.test', allowHttpStfUrl: false
    , providers: {
      ranged: {host: 'a.internal', minPort: 7400, maxPort: 7407}
      , listed: {host: 'b.internal', adbPorts: [7401]}
    }
    , sessionTtlMs: 600000, maxSessions: 4, pollMs: 5000
  }), {
    stfUrl: 'https://stf.example.test', publicUrl: 'https://stf.example.test', allowHttpStfUrl: false
    , providers: {
      ranged: {host: 'a.internal', adbPorts: [7401, 7405]}
      , listed: {host: 'b.internal', adbPorts: [7401]}
    }
    , sessionTtlMs: 600000, maxSessions: 4, pollMs: 5000
  })
  assert.throws(() => parseConfig({
    providers: {both: {host: 'a', minPort: 7400, maxPort: 7403, adbPorts: [7401]}}
  }), /either/)
  assert.throws(() => parseConfig({providers: {none: {host: 'a'}}}), /either/)
  assert.throws(() => parseConfig({maxSessions: 0}), /positive integer/)
  assert.throws(() => parseConfig({sessionTtlMs: 2 ** 31}), /up to 2147483647/)
  assert.throws(() => parseConfig({pollMs: 60001}), /up to 60000/)
  assert.throws(() => parseConfig({allowHttpStfUrl: 'yes'}), /true or false/)
  assert.throws(() => parseConfig([]), /object/)
})

test('lets command line options override the config file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'adb-gateway-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const config = join(directory, 'gateway.json')
  await writeFile(config, JSON.stringify({
    stfUrl: 'https://stf.example.test', publicUrl: 'https://stf.example.test'
    , providers: {file: {host: 'file.internal', adbPorts: [7401]}}, pollMs: 5000, maxSessions: 8
  }))
  assert.deepEqual(await resolveSettings({config}), {
    stfUrl: 'https://stf.example.test', publicUrl: 'https://stf.example.test', allowHttpStfUrl: false
    , providers: {file: {host: 'file.internal', adbPorts: [7401]}}, pollMs: 5000, maxSessions: 8
  })
  assert.deepEqual(await resolveSettings({
    config, stfUrl: 'http://proxy:7100', allowHttpStfUrl: true, providers: ['cli=provider:7400-7403']
    , pollMs: 1000
  }), {
    stfUrl: 'http://proxy:7100', publicUrl: 'https://stf.example.test', allowHttpStfUrl: true
    , providers: {cli: {host: 'provider', adbPorts: [7401]}}, pollMs: 1000, maxSessions: 8
  })
  await writeFile(config, JSON.stringify({
    stfUrl: 'http://proxy:7100', publicUrl: 'https://stf.example.test', allowHttpStfUrl: true
    , providers: {file: {host: 'file.internal', adbPorts: [7401]}}
  }))
  assert.equal((await resolveSettings({config})).allowHttpStfUrl, true)
  assert.equal((await resolveSettings({config, allowHttpStfUrl: false})).allowHttpStfUrl, false)
  await assert.rejects(resolveSettings({publicUrl: 'https://stf.example.test', providers: ['a=b:1-4']}),
    /STF URL/)
  await assert.rejects(resolveSettings({stfUrl: 'https://stf.example.test', publicUrl: 'https://stf.example.test'}),
    /at least one provider/)
})

test('parses the listen address', () => {
  assert.deepEqual(parseListen('0.0.0.0:8080'), {host: '0.0.0.0', port: 8080})
  assert.deepEqual(parseListen('[::1]:8080'), {host: '::1', port: 8080})
  assert.throws(() => parseListen('8080'), /HOST:PORT/)
  assert.throws(() => parseListen('localhost:0'), /TCP port/)
})
