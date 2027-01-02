import assert from 'node:assert/strict'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {it} from 'node:test'

it('exits after replying to a USB reboot and accepts input on a fresh runtime', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-ios-reboot-'))
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}))
  const tmp = path.join(dir, 'tmp')
  fs.mkdirSync(tmp)
  const token = 'a'.repeat(32)
  fs.writeFileSync(path.join(dir, 'token'), token)

  async function start(port = 0) {
    const child = fork(new URL('../main.mts', import.meta.url), [
      '--udid', 'test-phone', '--kind', 'real', '--port', String(port), '--token-file', 'token'
    , '--storage-url', 'http://storage.invalid'
    ], {
      cwd: dir
    , env: {HOME: dir, TMPDIR: tmp, TEMP: tmp, TMP: tmp, PATH: dir}
    , execArgv: ['--import', new URL('./fixtures/coredevice.mts', import.meta.url).href]
    , stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    , timeout: 10000, killSignal: 'SIGKILL'
    })
    const closed = once(child, 'close')
    t.after(() => { child.kill('SIGKILL') })
    const message = async() => (await Promise.race([once(child, 'message'), closed]))[0]
    const address = await message()
    assert.ok(address?.port, 'runtime exited before listening')
    const request = async(route: string, input?: object) => {
      const reply = await fetch('http://127.0.0.1:' + address.port + route, {
        headers: {Authorization: 'Bearer ' + token}
      , ...input && {method: 'POST', body: JSON.stringify(input)}
      })
      assert.equal(reply.status, 200)
      return reply.json()
    }
    const device = await request('/device') as {state: string, udid: string, instance: string}
    assert.equal(device.udid, 'test-phone')
    assert.equal(device.state, 'ready')
    return {child, closed, message, request, port: address.port, instance: device.instance}
  }

  const first = await start()
  // Ensure both operations have written temporary files before interrupting them.
  const capturing = first.message()
  const screenshot = first.request('/screenshot').catch((error: unknown) => error)
  assert.equal(await capturing, 'capture')
  const extracting = first.message()
  await first.request('/installations/start', {artifact: {id: 'test', name: 'app.ipa'}})
  assert.equal(await extracting, 'unzip')
  assert.deepEqual(await first.request('/power', {action: 'reboot'}), {action: 'reboot'})
  assert.deepEqual(await first.closed, [0, null])
  assert.ok((await screenshot) instanceof TypeError, 'the pending screenshot connection should close')
  assert.deepEqual(fs.readdirSync(tmp), [])
  assert.equal(fs.readFileSync(path.join(dir, 'rebooted'), 'utf8'), 'test-phone')

  // stf local reuses the same port and UDID once the old process exits.
  const next = await start(first.port)
  assert.equal(next.port, first.port)
  assert.notEqual(next.instance, first.instance)
  assert.deepEqual(await next.request('/tap', {x: 0.5, y: 0.5}), {success: true})
  next.child.kill()
  await next.closed
})
