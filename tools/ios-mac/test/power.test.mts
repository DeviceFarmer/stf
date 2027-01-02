import assert from 'node:assert/strict'
import {once} from 'node:events'
import type {ServerResponse} from 'node:http'
import type {AddressInfo} from 'node:net'
import {it, type TestContext} from 'node:test'
import {realHid} from '../real-hid.mts'
import {MacIosRuntime} from '../runtime.mts'
import {createMacServer} from '../server.mts'

async function fixture(t: TestContext, kind: 'real' | 'simulator' = 'real') {
  const runtime = new MacIosRuntime('test-device', kind)
  runtime.state = 'ready'
  runtime.power = async action => ({action})
  let response: ServerResponse
  const finishedAtStop: boolean[] = []
  const server = createMacServer(runtime, 'test', () => finishedAtStop.push(response.writableFinished))
  server.prependOnceListener('request', (_req, res) => {
    response = res
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const {port} = server.address() as AddressInfo
  const power = (action: string) => fetch('http://127.0.0.1:' + port + '/power', {
    method: 'POST', headers: {Authorization: 'Bearer test'}, body: JSON.stringify({action})
  })
  const disconnect = async() => {
    const closed = once(response, 'close')
    response.destroy()
    await closed
  }
  return {runtime, power, finishedAtStop, disconnect}
}

it('lets stf local restart the USB runtime after sending the reboot response', async t => {
  const f = await fixture(t)
  const response = await f.power('reboot')
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {action: 'reboot'})
  assert.deepEqual(f.finishedAtStop, [true])
})

it('still restarts when the caller disconnected while devicectl was rebooting the device', async t => {
  const f = await fixture(t)
  f.runtime.power = async action => {
    await f.disconnect()
    return {action}
  }
  await assert.rejects(f.power('reboot'))
  assert.deepEqual(f.finishedAtStop, [false])
})

it('keeps the runtime running when devicectl rejects the reboot', async t => {
  const f = await fixture(t)
  f.runtime.power = async() => {
    throw new Error('Reboot failed')
  }
  const response = await f.power('reboot')
  assert.equal(response.status, 502)
  assert.deepEqual(f.finishedAtStop, [])
})

it('leaves simulator reboots and the physical lock action to the current runtime', async t => {
  for (const [kind, action] of [['simulator', 'reboot'], ['real', 'shutdown']] as const) {
    const f = await fixture(t, kind)
    const response = await f.power(action)
    assert.equal(response.status, 200)
    assert.deepEqual(f.finishedAtStop, [])
  }
})

it('drops the old HID session before a late display query can restart it', async t => {
  const runtime = new MacIosRuntime('test-device', 'real')
  const launch = t.mock.method(realHid, 'launch', () => assert.fail('Unexpected HID helper launch'))
  const ping = t.mock.method(realHid, 'run', async() => '')
  await realHid.start(runtime.udid)
  ping.mock.restore()
  runtime.state = 'unavailable'
  assert.equal(runtime.snapshot().ios.reason, 'unavailable')
  runtime.close()
  await assert.rejects(realHid.run({op: 'display'}), /CoreDevice HID is not running/)
  assert.equal(launch.mock.callCount(), 0)
})
