import {beforeEach, describe, expect, it, vi} from 'vitest'

const handlers = new Map<string, Set<(...args: any[]) => void>>()
const emitted: unknown[][] = []

vi.mock('./socket', () => ({
  getSocket: () => ({
    on: (event: string, handler: (...args: any[]) => void) => {
      if (!handlers.has(event)) {
        handlers.set(event, new Set())
      }
      handlers.get(event)?.add(handler)
    }
    , off: (event: string, handler: (...args: any[]) => void) => {
      handlers.get(event)?.delete(handler)
    }
  })
  , emit: (...args: unknown[]) => {
    emitted.push(args)
  }
}))

const {createMultiTransaction, createTransaction, TransactionError} = await import('./transaction')

function fire(event: string, ...args: unknown[]) {
  handlers.get(event)?.forEach((handler) => handler(...args))
}

describe('createTransaction', () => {
  beforeEach(() => {
    handlers.clear()
    emitted.length = 0
  })

  it('resolves with ordered progress data and the final body', async() => {
    const tx = createTransaction({serial: 'a'})
    const progress: unknown[] = []
    tx.promise.progressed((result) => progress.push(result.lastData))

    fire('tx.progress', tx.channel, {seq: 1, source: 'a', data: 'second', progress: 50})
    fire('tx.progress', tx.channel, {seq: 0, source: 'a', data: 'first'})
    fire('tx.done', tx.channel, {seq: 2, source: 'a', success: true, data: 'done', body: '{"ok":1}'})

    const result = await tx.promise
    expect(result.success).toBe(true)
    expect(result.data).toEqual(['first', 'second', 'done'])
    expect(result.body).toEqual({ok: 1})
    expect(result.settled).toBe(true)
    expect(result.progress).toBe(100)
    expect(progress).toEqual(['second'])
    expect(emitted).toContainEqual(['tx.cleanup', tx.channel])
    expect(handlers.get('tx.done')?.size).toBe(0)
  })

  it('waits for output that arrives after the done message', async() => {
    const tx = createTransaction({serial: 'a'})
    fire('tx.done', tx.channel, {seq: 2, source: 'a', success: true, data: 'done'})
    fire('tx.progress', tx.channel, {seq: 1, source: 'a', data: 'second'})
    expect(tx.result.data).toEqual([])
    fire('tx.progress', tx.channel, {seq: 0, source: 'a', data: 'first'})
    expect((await tx.promise).data).toEqual(['first', 'second', 'done'])
  })

  it('ignores messages for other channels and rejects with TransactionError on failure', async() => {
    const tx = createTransaction({serial: 'a'})
    fire('tx.done', 'tx.other', {seq: 0, source: 'a', success: true})
    fire('tx.done', tx.channel, {seq: 0, source: 'a', success: false, data: 'fail_reason'})

    const error = await tx.promise.catch((caught) => caught)
    expect(error).toBeInstanceOf(TransactionError)
    expect(error.code).toBe('fail_reason')
  })

  it('settles every target of a multi transaction even when one fails', async() => {
    const tx = createMultiTransaction([{serial: 'a'}, {serial: 'b'}])
    fire('tx.done', tx.channel, {seq: 0, source: 'b', success: false, data: 'nope'})
    fire('tx.done', tx.channel, {seq: 0, source: 'a', success: true, data: 'yes'})

    const results = await tx.promise
    expect(results.map((result) => [result.source.serial, result.success])).toEqual([['a', true], ['b', false]])
    expect(results[1]!.error).toBe('nope')
  })

  it('bounds iOS status transactions and removes listeners on timeout', async() => {
    vi.useFakeTimers()
    try {
      const tx = createTransaction({serial: 'ios'}, 1000)
      const error = tx.promise.catch(caught => caught)
      await vi.advanceTimersByTimeAsync(1000)
      expect((await error).code).toBe('IOS_INSTALL_STATUS_UNAVAILABLE')
      expect(handlers.get('tx.done')?.size).toBe(0)
      expect(emitted).toContainEqual(['tx.cleanup', tx.channel])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('restarts an idle timeout on progress and fires only once the device goes quiet', async() => {
    vi.useFakeTimers()
    try {
      const tx = createTransaction({serial: 'a'}, 1000, 'NO_RESPONSE', true)
      let settled = false
      const error = tx.promise.catch(caught => caught).finally(() => {
        settled = true
      })
      for (let seq = 0; seq < 3; seq++) {
        await vi.advanceTimersByTimeAsync(900)
        fire('tx.progress', tx.channel, {seq, source: 'a', data: 'pushing_file', progress: seq * 10})
      }
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      expect((await error).code).toBe('NO_RESPONSE')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each(['Device access denied', 'Device access unavailable'])(
    'settles denied socket transactions immediately: %s', async(reason) => {
      const tx = createTransaction({serial: 'iphone'})
      const result = tx.promise.catch(error => error)
      fire('tx.cancel', tx.channel, {source: 'iphone', seq: 0, success: false, data: reason})
      expect((await result).code).toBe(reason)
      expect(handlers.get('tx.cancel')?.size).toBe(0)
      expect(handlers.get('tx.done')?.size).toBe(0)
      expect(emitted).toContainEqual(['tx.cleanup', tx.channel])
    })
})
