import assert from 'node:assert/strict'
import {test} from 'node:test'

import {assertCodec, changed, percentile, summarize} from '../stats.mts'

test('percentile uses the nearest-rank method', () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3)
  assert.equal(percentile([...Array(20).keys()].map(i => i + 1), 95), 19)
  assert.equal(percentile([7], 95), 7)
})

test('summarize reports median, p95, max and count', () => {
  assert.deepEqual(summarize([]), {median: 0, p95: 0, max: 0, count: 0})
  const summary = summarize([...Array(20).keys()].map(i => i + 1))
  assert.deepEqual(summary, {median: 10, p95: 19, max: 20, count: 20})
})

test('changed detects a real shift but not +-1 noise', () => {
  const prev = new Uint8ClampedArray(1000).fill(100)
  const shifted = new Uint8ClampedArray(1000).fill(110)
  const noisy = prev.map((v, i) => v + (i % 2 ? 1 : -1))
  assert.equal(changed(prev, shifted, 3), true)
  assert.equal(changed(prev, noisy, 3), false)
})

test('changed looks only at the central 60 percent', () => {
  const prev = new Uint8ClampedArray(1000).fill(100)
  const edge = prev.slice()
  edge.fill(200, 0, 150)
  edge.fill(200, 850)
  assert.equal(changed(prev, edge, 3), false)
})

test('assertCodec rejects a forced mode that did not run', () => {
  assert.throws(() => assertCodec('h264', 'jpeg'), /h264.*jpeg/)
  assert.throws(() => assertCodec('jpeg', 'h264'), /jpeg.*h264/)
  assert.doesNotThrow(() => assertCodec('auto', 'jpeg'))
  assert.doesNotThrow(() => assertCodec('h264', 'h264'))
})
