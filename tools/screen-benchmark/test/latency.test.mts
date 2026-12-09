import assert from 'node:assert/strict'
import {test} from 'node:test'

import {delayWebSockets} from '../latency.mts'

// Stands in for the browser WebSocket: records sends and lets the test play
// incoming messages.
class FakeSocket extends EventTarget {
  sent: [number, unknown][] = []

  send(data: unknown) {
    this.sent.push([Date.now(), data])
  }

  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', {data}))
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function install(oneWayMs: number) {
  const scope: any = {WebSocket: FakeSocket, MessageEvent, setTimeout, Date}
  delayWebSockets(scope, oneWayMs)
  return new scope.WebSocket('ws://x/') as FakeSocket
}

test('delayWebSockets holds sends back by the one-way delay, in order', async () => {
  const ws = install(40)
  const start = Date.now()
  ws.send('a')
  ws.send('b')
  assert.equal(ws.sent.length, 0)
  await sleep(80)
  assert.deepEqual(ws.sent.map(s => s[1]), ['a', 'b'])
  assert.ok(ws.sent[0]![0] - start >= 39, 'sent after the delay')
})

test('delayWebSockets delivers messages late, in order, to every listener', async () => {
  const ws = install(40)
  const seen: [string, unknown, number][] = []
  ws.addEventListener('message', e => seen.push(['listener', (e as MessageEvent).data, Date.now()]))
  ws.addEventListener('message', e => seen.push(['second', (e as MessageEvent).data, Date.now()]))
  const start = Date.now()
  ws.receive(1)
  await sleep(10)
  ws.receive(2)
  assert.equal(seen.length, 0, 'nothing is delivered right away')
  await sleep(80)
  assert.deepEqual(seen.map(s => s[0] + s[1]), ['listener1', 'second1', 'listener2', 'second2'])
  assert.ok(seen[0]![2] - start >= 39, 'delivered after the delay')
})
