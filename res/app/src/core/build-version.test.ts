import {describe, expect, it, vi} from 'vitest'
import {buildUrl, createBuildCheck, fetchServedBuild, isChunkLoadError} from './build-version'

function respond(body: string, init: {status?: number, type?: string} = {}) {
  return vi.fn(async() => new Response(body, {
    status: init.status ?? 200
    , headers: {'Content-Type': init.type ?? 'application/json; charset=utf-8'}
  }))
}

describe('fetchServedBuild', () => {
  it('asks the app unit uncached and returns the hash', async() => {
    const fetchImpl = respond('{"hash":"abc"}')
    expect(await fetchServedBuild(fetchImpl)).toBe('abc')
    expect(fetchImpl).toHaveBeenCalledWith(buildUrl, expect.objectContaining({cache: 'no-store'}))
  })

  it.each([
    ['an error status', respond('{"hash":"abc"}', {status: 404})]
    , ['a login page', respond('<html></html>', {type: 'text/html'})]
    , ['broken JSON', respond('{"hash":')]
    , ['no hash', respond('{"hash":42}')]
    , ['a network error', vi.fn(async() => {
      throw new TypeError('Failed to fetch')
    })]
  ])('treats %s as unknown', async(_label, fetchImpl) => {
    expect(await fetchServedBuild(fetchImpl as unknown as typeof fetch)).toBeUndefined()
  })
})

describe('createBuildCheck', () => {
  function setup(running: string | undefined, served: Array<string | undefined>) {
    const onNewBuild = vi.fn()
    const fetchServed = vi.fn(async() => served.shift())
    return {check: createBuildCheck({running, fetchServed, onNewBuild}), onNewBuild, fetchServed}
  }

  it('prompts once per new build, also when rolling replicas alternate', async() => {
    const {check, onNewBuild} = setup('old', ['old', 'new', 'old', 'new', 'newer'])
    for (let i = 0; i < 5; ++i) {
      await check()
    }
    expect(onNewBuild.mock.calls).toEqual([['new'], ['newer']])
  })

  it('does nothing while the deployed build is unknown or the same', async() => {
    const {check, onNewBuild} = setup('old', [undefined, 'old'])
    await check()
    await check()
    expect(onNewBuild).not.toHaveBeenCalled()
  })

  it('never asks without a running build (tests, webpack dev server)', async() => {
    const {check, fetchServed} = setup(undefined, ['new'])
    await check()
    expect(fetchServed).not.toHaveBeenCalled()
  })

  it('shares one request between overlapping checks', async() => {
    const {check, fetchServed, onNewBuild} = setup('old', ['new'])
    await Promise.all([check(), check()])
    expect(fetchServed).toHaveBeenCalledTimes(1)
    expect(onNewBuild).toHaveBeenCalledTimes(1)
  })
})

it('recognizes the webpack chunk error only', () => {
  const chunk = Object.assign(new Error('Loading chunk 15 failed.'), {name: 'ChunkLoadError'})
  expect(isChunkLoadError(chunk)).toBe(true)
  expect(isChunkLoadError(new Error('Loading chunk 15 failed.'))).toBe(false)
  expect(isChunkLoadError('ChunkLoadError')).toBe(false)
})
