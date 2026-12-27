import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import path from 'node:path'
import {afterEach, describe, it} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'

import {runJson, ManagedProcess} from '../process.mts'
import {IosRuntime} from '../runtime.mts'
import type {RuntimeOptions, RuntimeDependencies} from '../runtime.mts'
import {createServer} from '../server.mts'
import {WdaClient} from '../wda.mts'

const token = 'test-token-that-is-long-enough-for-prototype'
const cleanups: Array<() => Promise<unknown>> = []
const options: RuntimeOptions = {
  udid: '00000000-0000000000000001', bundleId: 'test.wda.xctrunner'
, xctest: 'WebDriverAgentRunner.xctest', goIos: 'ios', iproxy: 'iproxy'
, imageMounter: 'go-ios', pymobiledevice3: '/venv/bin/pymobiledevice3'
, wdaPort: 18100, tunnelPort: 28100, retryMs: 30, startupMs: 500
}

afterEach(async() => {
  for (const close of cleanups.splice(0).reverse()) {
    await close()
  }
})

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'timed out waiting for state')
    await delay(10)
  }
}

async function fixture(runtimeOptions: Partial<RuntimeOptions> = {}) {
  const calls: Array<{method: string, path: string, body: any}> = []
  let failure = false
  let locked = false
  let protectedLock = false
  let lockReports = 0
  let lockPending = false
  let asleep = false
  let hidIgnored = false
  let windowSize = {width: 391, height: 845}
  let rotation = 0
  const image = Buffer.from('89504e470d0a1a0a', 'hex')
  const origin = await listen(http.createServer(async(req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(chunk)
    }
    const input = Buffer.concat(chunks).toString()
    calls.push({method: req.method!, path: req.url!, body: input ? JSON.parse(input) : null})
    res.setHeader('Content-Type', 'application/json')
    if (failure) {
      res.writeHead(500)
      res.end(JSON.stringify({value: {error: 'invalid session id', message: 'Session is gone'}}))
    }
    else if (req.url?.endsWith('/wda/locked')) {
      if (lockPending && lockReports-- <= 0) {
        locked = true
        lockPending = false
      }
      res.end(JSON.stringify({value: locked}))
    }
    else if (req.url?.endsWith('/wda/performIoHidEvent')) {
      lockPending = !hidIgnored
      res.end(JSON.stringify({value: null}))
    }
    else if (req.url === '/wda/homescreen') {
      asleep = false
      if (!protectedLock) {
        locked = false
      }
      res.end(JSON.stringify({value: null}))
    }
    else if (req.url === '/wda/unlock') {
      if (protectedLock) {
        res.writeHead(500)
        res.end(JSON.stringify({value: {error: 'unknown error', message: 'Still locked'}}))
      }
      else {
        locked = false
        res.end(JSON.stringify({value: null}))
      }
    }
    else if (req.url === '/session' && req.method === 'POST') {
      res.end(JSON.stringify({value: {sessionId: 'owned-session'}}))
    }
    else if (req.url?.endsWith('/window/size')) {
      res.end(JSON.stringify({value: windowSize}))
    }
    else if (req.url?.endsWith('/rotation')) {
      res.end(JSON.stringify({value: {x: 0, y: 0, z: rotation}}))
    }
    else if (req.url?.endsWith('/screenshot')) {
      res.end(JSON.stringify({value: image.toString('base64')}))
    }
    else {
      res.end(JSON.stringify({value: {ready: true}}))
    }
  }))
  // This fixture checks command behavior, not WDA timeout policy. Allow cold
  // fetches and subsequent requests the same budget on QEMU as on a device.
  const wda = new WdaClient(origin)
  await wda.open()
  const runtime = new IosRuntime({...options, ...runtimeOptions}, {
    wda
  , log: () => null
  , json: async(_binary, args) => {
      if (args.includes('PasswordProtected')) {
        return false
      }
      throw new Error('No iPhone')
    }
  })
  runtime.state = 'ready'
  const server = createServer(runtime, token)
  const api = await listen(server)
  const request = (route: string, value?: unknown, headers: Record<string, string> = {}) =>
    fetch(api + route, {
      method: typeof value === 'undefined' ? 'GET' : 'POST'
    , headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers}
    , ...(typeof value === 'undefined' ? {} : {body: JSON.stringify(value)})
    })
  return {runtime, calls, wda, api, server, request, image, asleep: () => asleep
  , rotate: (z: number, landscape = true) => {
    rotation = z
    windowSize = landscape ? {width: 845, height: 391} : {width: 391, height: 845}
  }, sleep: () => {
    asleep = true
    locked = false
    runtime.telemetry.status.locked = false
  }, ignoreHid: () => {
    hidIgnored = true
  }, lockNow: () => {
    locked = true
  }, delayLock: (reports: number) => {
    lockReports = reports
  }, protect: () => {
    locked = true
    protectedLock = true
    runtime.telemetry.status.locked = true
  }, fail: () => {
    failure = true
  }}
}

describe('iOS prototype HTTP and WDA integration', () => {
  it('requires authentication and rejects cross-origin control', async() => {
    const f = await fixture()
    assert.equal((await fetch(f.api + '/device')).status, 401)
    assert.equal((await f.request('/home', {}, {Origin: 'https://example.com'})).status, 403)
    assert.equal(f.calls.length, 1)
    assert.equal((await f.request('/health')).status, 200)
  })

  it('reports not-ready without issuing device commands', async() => {
    const f = await fixture()
    f.runtime.state = 'waiting'
    assert.equal((await f.request('/coredevice/touch', {
      sessionId: 'screen-session', type: 'contact', x: 0.5, y: 0.5
    })).status, 503)
    assert.equal((await f.request('/device')).status, 200)
    assert.equal(f.calls.length, 1)
  })

  it('rejects CoreDevice requests without a capability or a current screen session', async() => {
    const f = await fixture()
    const device = await (await f.request('/device')).json() as object
    assert.equal(Object.hasOwn(device, 'coreDevice'), false)
    assert.equal((await f.request('/coredevice/screen')).status, 404)
    assert.equal((await f.request('/coredevice/touch', {type: 'tap'})).status, 400)
    assert.equal((await f.request('/coredevice/touch', {
      type: 'contact', x: 0.5, y: 0.5, sessionId: 'expired'
    })).status, 409)
    assert.equal((await f.request('/coredevice/keyframe', {sessionId: 'expired'})).status, 409)
    assert.equal(f.calls.length, 1)
  })

  it('passes native video through the authenticated screen and cancels on disconnect', async t => {
    const f = await fixture()
    let disconnected: AbortSignal | undefined
    let cancelled = false
    const frame = Buffer.from([0, 0, 0, 3, 0, 1, 2])
    t.mock.method(f.runtime, 'openCoreDevice', async(signal: AbortSignal) => {
      disconnected = signal
      return {
        sessionId: 'screen-session', codec: 'hev1.1.6.L120.B0', description: 'AAAB'
      , body: new ReadableStream<Uint8Array>({
          start: controller => controller.enqueue(frame)
        , cancel: () => {
            cancelled = true
          }
        })
      }
    })
    assert.equal((await fetch(f.api + '/coredevice/screen')).status, 401)
    const response = await f.request('/coredevice/screen')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-stf-coredevice-session'), 'screen-session')
    assert.equal(response.headers.get('x-stf-hevc-codec'), 'hev1.1.6.L120.B0')
    assert.equal(response.headers.get('x-stf-hevc-description'), 'AAAB')
    const reader = response.body!.getReader()
    assert.deepEqual(Buffer.from((await reader.read()).value!), frame)
    await reader.cancel()
    await until(() => disconnected?.aborted === true && cancelled)
  })

  it('uses the device home-screen endpoint instead of a hardware Home button', async() => {
    const f = await fixture()
    assert.equal((await f.request('/home', {})).status, 200)
    assert.deepEqual(f.calls.slice(1), [
      {method: 'POST', path: '/wda/homescreen', body: {}}
    ])
    f.runtime.state = 'waiting'
    assert.equal((await f.request('/home', {})).status, 503)
    assert.equal(f.calls.length, 2)
  })

  it('keeps lock-screen input and screenshots available', async() => {
    const f = await fixture()
    f.delayLock(2)
    assert.deepEqual(await (await f.request('/lock', {})).json(), {locked: true})
    const power = f.calls.filter(call => call.path.endsWith('/wda/performIoHidEvent'))
    assert.equal(power.length, 1)
    assert.deepEqual(power[0]!.body, {page: 12, usage: 48, duration: 0.2})
    assert.deepEqual(await (await f.request('/lock', {})).json(), {locked: true})
    assert.equal(f.calls.filter(call => call.path.endsWith('/wda/performIoHidEvent')).length, 1)
    assert.equal(f.runtime.telemetry.status.locked, true)
    assert.equal((await f.request('/text', {text: '123456'})).status, 200)
    assert.equal((await f.request('/home', {})).status, 200)
    assert.equal((await f.request('/screenshot')).status, 200)
    assert.equal((await f.request('/apps/activate', {bundleId: 'test.app'})).status, 502)
    assert.deepEqual(await (await f.request('/unlock', {})).json(), {locked: false})
    assert.equal(f.runtime.telemetry.status.locked, false)
    f.protect()
    assert.deepEqual(await (await f.request('/unlock', {})).json(), {locked: true})
    assert.equal(f.runtime.telemetry.status.locked, true)
    f.fail()
    assert.equal((await f.request('/unlock', {})).status, 502)
  })

  it('falls back to AssistiveTouch when iOS 27 ignores the Power press', async() => {
    const f = await fixture({lockWaitMs: 300})
    f.ignoreHid()
    const actions: string[] = []
    Object.assign(f.runtime, {assistiveTouch: {perform: async(_wda: unknown, signal: AbortSignal
      , action: string) => {
      assert.equal(signal.aborted, false)
      actions.push(action)
      f.lockNow()
    }}})
    assert.deepEqual(await (await f.request('/lock', {})).json(), {locked: true})
    assert.equal(f.calls.filter(call => call.path.endsWith('/wda/performIoHidEvent')).length, 1)
    assert.deepEqual(actions, ['lock'])
    assert.equal(f.runtime.telemetry.status.locked, true)
  })

  it('reports a failed lock when AssistiveTouch does not lock either', async() => {
    const f = await fixture({lockWaitMs: 300})
    f.ignoreHid()
    Object.assign(f.runtime, {assistiveTouch: {perform: async() => null}})
    const response = await f.request('/lock', {})
    assert.equal(response.status, 502)
    assert.equal(f.calls.filter(call => call.path.endsWith('/wda/performIoHidEvent')).length, 1)
  })

  it('wakes the display and retries AssistiveTouch on iOS 27', async() => {
    const f = await fixture({lockWaitMs: 300})
    f.ignoreHid()
    let attempts = 0
    Object.assign(f.runtime, {assistiveTouch: {perform: async() => {
      if (attempts++ === 0) {
        throw new Error('IOS_LOCK_UNAVAILABLE')
      }
      f.lockNow()
    }}})
    assert.deepEqual(await (await f.request('/lock', {})).json(), {locked: true})
    assert.equal(attempts, 2)
    assert.equal(f.calls.filter(call => call.path === '/wda/homescreen').length, 1)
  })

  it('does not open AssistiveTouch after a Power press that locks', async() => {
    const f = await fixture()
    f.delayLock(2)
    Object.assign(f.runtime, {assistiveTouch: {perform: async() => {
      assert.fail('AssistiveTouch must not run')
    }}})
    assert.deepEqual(await (await f.request('/lock', {})).json(), {locked: true})
  })

  it('wakes an asleep display even if the cached WDA lock flag is false', async() => {
    const f = await fixture()
    f.sleep()
    assert.deepEqual(await (await f.request('/unlock', {})).json(), {locked: false})
    assert.equal(f.asleep(), false)
  })

  it('targets power to one UDID and rejects commands after acceptance', async() => {
    const f = await fixture()
    for (const action of ['reboot', 'shutdown'] as const) {
      const calls: string[][] = []
      const runtime = new IosRuntime(options, {wda: f.wda, power: async(_binary, args) => {
        calls.push(args)
      }})
      runtime.state = 'ready'
      runtime.telemetry.status.locked = true
      const origin = await listen(createServer(runtime, token))
      const request = (action: string) => fetch(origin + '/power', {method: 'POST', headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'
      }, body: JSON.stringify({action})})
      assert.equal((await request('erase')).status, 400)
      assert.equal(calls.length, 0)
      assert.deepEqual(await (await request(action)).json(), {accepted: true})
      assert.deepEqual(calls, [[
        '--udid=' + options.udid, '--tunnel-info-port=' + options.tunnelPort, action
      ]])
      assert.equal(runtime.state, 'waiting')
      assert.equal(runtime.generation, 1)
      assert.equal(runtime.telemetry.status.phase, 'recovering')
      assert.equal(runtime.telemetry.status.reason, 'recovering')
      assert.equal((await request(action)).status, 503)
    }
    const runtime = new IosRuntime(options, {wda: f.wda, power: async() => {
      throw new Error('IOS_POWER_FAILED')
    }})
    runtime.state = 'ready'
    await assert.rejects(runtime.power('reboot'), /IOS_POWER_FAILED/)
    assert.equal(runtime.state, 'ready')
    assert.equal(runtime.generation, 0)
  })

  it('converts internal AssistiveTouch taps to WDA points', async() => {
    const f = await fixture()
    await f.wda.tap({x: 0.5, y: 1}, 100)
    const action = f.calls.find(call => call.path.endsWith('/actions'))!
    assert.equal(action.path, '/session/owned-session/actions')
    assert.deepEqual(action.body.actions[0].actions, [
      {type: 'pointerMove', duration: 0, origin: 'viewport', x: 195, y: 844}
    , {type: 'pointerDown', button: 0}
    , {type: 'pause', duration: 100}
    , {type: 'pointerUp', button: 0}
    ])
  })

  it('rejects malformed commands before sending anything to WDA', async() => {
    const f = await fixture()
    for (const input of [{x: -1, y: 0}, {x: '0.5', y: 0}, {x: 0, y: 2}]) {
      assert.equal((await f.request('/coredevice/touch', {...input, type: 'contact'})).status, 400)
    }
    assert.equal((await f.request('/text', {text: 'x'.repeat(4097)})).status, 400)
    assert.equal((await f.request('/text', {text: 'x'.repeat(17000)})).status, 400)
    assert.equal((await f.request('/text', null)).status, 400)
    assert.equal(f.calls.length, 1)
  })

  it('sends text literally and returns screenshot bytes without JSON wrapping', async() => {
    const f = await fixture()
    const text = 'Привет "iPhone"; $(touch /tmp/unexpected)'
    assert.equal((await f.request('/text', {text})).status, 200)
    assert.deepEqual(f.calls.at(-1)!.body, {value: [text]})
    const response = await f.request('/screenshot')
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), f.image)
  })

  it('reports WDA failure and serializes commands across clients', async() => {
    const f = await fixture()
    const events: string[] = []
    await Promise.all([
      f.runtime.execute(async() => {
        events.push('start')
        await delay(20)
        events.push('end')
      })
    , f.runtime.execute(async() => {
        events.push('next')
      })
    ])
    assert.deepEqual(events, ['start', 'end', 'next'])
    f.fail()
    const response = await f.request('/home', {})
    assert.equal(response.status, 502)
    assert.equal((await response.json() as {error: string}).error, 'Session is gone')
  })

  it('drops commands queued before the runtime reconnects', async() => {
    const f = await fixture()
    let executed = false
    const pending = f.runtime.execute(async() => {
      executed = true
    })
    f.runtime.generation += 1
    await assert.rejects(pending, /not ready/)
    assert.equal(executed, false)
  })

  it('drops queued HTTP controls when their client disconnects', async() => {
    const f = await fixture()
    let release!: () => void
    const blocked = f.runtime.execute(() => new Promise<void>(resolve => {
      release = resolve
    }))
    await until(() => Boolean(release))
    const execute = f.runtime.execute.bind(f.runtime)
    let submitted = 0
    f.runtime.execute = ((...args: Parameters<IosRuntime['execute']>) => {
      submitted++
      return execute(...args)
    }) as IosRuntime['execute']
    const abort = new AbortController()
    // Observe the real HTTP disconnect before unblocking the runtime queue.
    const closed = new Promise<void>(resolve => {
      f.server.once('request', (_req, res) => res.once('close', resolve))
    })
    const request = fetch(f.api + '/text', {
      method: 'POST', signal: abort.signal
    , headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'}
    , body: JSON.stringify({text: 'previous owner'})
    })
    const rejected = assert.rejects(request, {name: 'AbortError'})
    await until(() => submitted === 1)
    abort.abort()
    await rejected
    await closed
    release()
    await blocked
    await f.runtime.execute(async() => {})
    assert.equal(f.calls.some(call => call.path.endsWith('/wda/keys')), false)
    assert.equal((await f.request('/text', {text: 'current owner'})).status, 200)
    assert.deepEqual(f.calls.at(-1)!.body, {value: ['current owner']})
  })

  it('cancels queued lock, unlock and power operations before touching the device', async() => {
    const f = await fixture()
    const power: string[] = []
    const runtime = new IosRuntime(options, {wda: f.wda, power: async(_binary, args) => {
      power.push(...args)
    }})
    runtime.state = 'ready'
    const abort = new AbortController()
    const pending = [runtime.lock(abort.signal), runtime.unlock(abort.signal)
      , runtime.power('reboot', abort.signal)]
    abort.abort()
    for (const operation of pending) {
      await assert.rejects(operation, {name: 'AbortError'})
    }
    assert.equal(f.calls.length, 1)
    assert.deepEqual(power, [])
    assert.equal(runtime.state, 'ready')
  })

  it('does not expose the WDA screen and gesture routes on iOS 27 or unknown versions', async() => {
    const f = await fixture()
    for (const version of ['27.0', '27unknown', null]) {
      f.runtime.info = {ProductVersion: version}
      assert.equal((await f.request('/screen')).status, 404)
      assert.equal((await f.request('/tap', {x: 0.5, y: 0.5})).status, 404)
      assert.equal((await f.request('/swipe', {from: {x: 0, y: 1}, to: {x: 0, y: 0}})).status, 404)
    }
    assert.equal(f.calls.length, 1)
  })

  it('performs WDA gestures on earlier iOS, including the lock screen', async() => {
    const f = await fixture()
    f.runtime.info = {ProductVersion: '26.7.1'}
    f.protect()
    const from = {x: 0.25, y: 1}
    const to = {x: 1, y: 0}
    assert.equal((await f.request('/tap', from)).status, 200)
    assert.equal((await f.request('/swipe', {from, to, durationMs: 250})).status, 200)
    assert.equal((await f.request('/swipe', {from, to, durationMs: 5001})).status, 400)
    assert.equal((await f.request('/swipe', {from})).status, 400)
    assert.deepEqual(f.calls.filter(call => call.path.endsWith('/actions'))
      .map(call => call.body.actions[0].actions), [[
      {type: 'pointerMove', duration: 0, origin: 'viewport', x: 98, y: 844}
    , {type: 'pointerDown', button: 0}
    , {type: 'pause', duration: 50}
    , {type: 'pointerUp', button: 0}
    ], [
      {type: 'pointerMove', duration: 0, origin: 'viewport', x: 98, y: 844}
    , {type: 'pointerDown', button: 0}
    , {type: 'pointerMove', duration: 250, origin: 'viewport', x: 390, y: 0}
    , {type: 'pointerUp', button: 0}
    ]])
  })

  it('maps WDA screen points onto a landscape window on either side', async() => {
    // The frame stays portrait: its top edge is the window's right side at 90
    // degrees and its left side at 270, as checked with taps on an iPhone.
    for (const [z, expected] of [[90, {x: 844, y: 98}], [270, {x: 0, y: 293}]] as const) {
      const f = await fixture()
      f.runtime.info = {ProductVersion: '26.7.1'}
      f.rotate(z)
      assert.equal((await f.request('/tap', {x: 0.25, y: 0})).status, 200)
      const action = f.calls.find(call => call.path.endsWith('/actions'))!
      assert.deepEqual(action.body.actions[0].actions[0],
        {type: 'pointerMove', duration: 0, origin: 'viewport', ...expected})
    }
  })

  it('keeps internal window taps and unknown rotations out of the screen mapping', async() => {
    const f = await fixture()
    f.runtime.info = {ProductVersion: '26.7.1'}
    f.rotate(90)
    await f.wda.tap({x: 0.5, y: 1}, 100)
    const action = f.calls.find(call => call.path.endsWith('/actions'))!
    assert.deepEqual(action.body.actions[0].actions[0],
      {type: 'pointerMove', duration: 0, origin: 'viewport', x: 422, y: 390})
    assert.equal(f.calls.filter(call => call.path.endsWith('/rotation')).length, 0)
    // A rotation between the size and rotation reads fails either way round.
    f.rotate(0)
    assert.notEqual((await f.request('/tap', {x: 0.5, y: 0.5})).status, 200)
    f.rotate(90, false)
    assert.notEqual((await f.request('/tap', {x: 0.5, y: 0.5})).status, 200)
    assert.equal(f.calls.filter(call => call.path.endsWith('/actions')).length, 1)
    f.rotate(0, false)
    assert.equal((await f.request('/tap', {x: 0.5, y: 0.5})).status, 200)
  })

  it('proxies only the authorized manual WDA stream and cancels it on Appium handoff', async() => {
    let connected = 0
    let disconnected = 0
    const frame = Buffer.from('--wda\r\nContent-Length: 4\r\n\r\n\xff\xd8\xff\xd9', 'latin1')
    const contentType = 'multipart/x-mixed-replace; boundary=wda'
    const origin = await listen(http.createServer((_req, res) => {
      connected++
      res.once('close', () => disconnected++)
      res.writeHead(200, {'Content-Type': contentType})
      res.write(frame)
    }))
    const f = await fixture({appiumMjpegPort: Number(new URL(origin).port)})
    f.runtime.info = {ProductVersion: '26.7.1'}
    f.protect()
    assert.equal((await fetch(f.api + '/screen')).status, 401)
    assert.equal((await fetch(f.api + '/screen', {headers: {
      Authorization: 'Bearer ' + token, Origin: 'https://example.com'
    }})).status, 403)
    const response = await f.request('/screen')
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), contentType)
    const reader = response.body!.getReader()
    assert.deepEqual(Buffer.from((await reader.read()).value!), frame)
    await reader.cancel()
    await until(() => disconnected === 1)

    const next = await f.request('/screen')
    assert.equal(next.status, 200)
    assert.equal((await f.request('/automation', {
      active: true, lease: '00000000-0000-4000-8000-000000000001'
    })).status, 200)
    await until(() => disconnected === 2)
    assert.equal((await f.request('/screen')).status, 409)
    assert.equal((await f.request('/tap', {x: 0.25, y: 1})).status, 409)
    assert.equal(connected, 2)
    assert.equal(f.calls.some(call => call.path.endsWith('/actions')), false)

    assert.equal((await f.request('/automation', {
      active: false, lease: '00000000-0000-4000-8000-000000000001'
    })).status, 200)
    const resumed = await f.request('/screen')
    assert.equal(resumed.status, 200)
    await resumed.body!.cancel()
    await until(() => disconnected === 3)
  })
})

describe('iOS prototype lifecycle', () => {
  function dependencies(f: Awaited<ReturnType<typeof fixture>>, version = '18.0') {
    const spawned: Array<{
      binary: string, args: string[], stopped: boolean, failure: Error | null
    }> = []
    const commands: string[][] = []
    let connected = true
    const deps: RuntimeDependencies = {
      wda: f.wda
    , log: () => null
    , run: async() => ''
    , power: async() => {}
    , json: async(_binary, args) => {
        commands.push(args)
        if (args[0] === 'list') {
          return {deviceList: connected ? [options.udid] : []}
        }
        if (args.includes('ls')) {
          return [{udid: options.udid, address: 'fd00::1', rsdPort: 58783, userspaceTun: false}]
        }
        return {ProductVersion: version}
      }
    , start: (binary, args) => {
        const child = {binary, args, stopped: false, failure: null as Error | null
        , stop: async() => {
            child.stopped = true
          }}
        spawned.push(child)
        return child
      }
    }
    return {deps, spawned, commands, disconnect: () => {
      connected = false
    }}
  }

  it('reports a phone that was locked before WDA started, until it is unlocked', async() => {
    const f = await fixture()
    const d = dependencies(f)
    let passcodeNeeded: unknown = true
    let asked = 0
    const json = d.deps.json
    d.deps.json = async(binary, args) => {
      if (!args.includes('PasswordProtected')) {
        return json(binary, args)
      }
      asked++
      if (passcodeNeeded instanceof Error) {
        throw passcodeNeeded
      }
      return passcodeNeeded
    }
    const runtime = new IosRuntime({...options, retryMs: 5}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.telemetry.status.locked === true)
    await until(() => runtime.telemetry.status.reason === 'locked')
    // It stays locked for the unlock command too, which WDA alone would call a success
    assert.deepEqual(await runtime.unlock(), {locked: true})
    // One failed question does not unlock it
    passcodeNeeded = new Error('No answer')
    assert.deepEqual(await runtime.unlock(), {locked: true})

    passcodeNeeded = false
    await until(() => runtime.telemetry.status.locked === false)
    // From here on WDA notices a lock by itself
    const before = asked
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(asked, before)
    f.lockNow()
    await until(() => runtime.telemetry.status.locked === true)
    assert.equal(asked, before)
  })

  it('asks iOS again after WDA restarts', async() => {
    const f = await fixture()
    const d = dependencies(f)
    let passcodeNeeded = false
    const json = d.deps.json
    d.deps.json = (binary, args) => args.includes('PasswordProtected') ?
      Promise.resolve(passcodeNeeded) : json(binary, args)
    const runtime = new IosRuntime({...options, retryMs: 5}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.telemetry.status.locked === false)
    const generation = runtime.generation

    passcodeNeeded = true
    d.spawned.find(child => child.args.includes('runwda'))!.failure = new Error('WDA ended')
    await until(() => runtime.generation > generation && runtime.state === 'ready')
    await until(() => runtime.telemetry.status.locked === true)
  })

  it('keeps WDA\'s answer when iOS does not tell the lock state, and asks again', async() => {
    const f = await fixture()
    const d = dependencies(f)
    let asked = 0
    const json = d.deps.json
    d.deps.json = async(binary, args) => {
      if (args.includes('PasswordProtected') && ++asked < 3) {
        throw new Error('No answer')
      }
      return args.includes('PasswordProtected') ? true : json(binary, args)
    }
    const runtime = new IosRuntime({...options, retryMs: 5}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.telemetry.status.locked === false)
    assert.equal(runtime.state, 'ready')
    await until(() => runtime.telemetry.status.locked === true)
    assert.equal(asked >= 3, true)
  })

  it('enables CoreDevice on iOS 27 and keeps WDA ready on screen failure', async() => {
    const f = await fixture()
    const d = dependencies(f, '27.0.1')
    const runtime = new IosRuntime(options, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.state === 'ready' && runtime.telemetry.status.locked === false)
    assert.equal(runtime.coreDevice, true)
    assert.equal(d.spawned[0]!.args.some(arg => arg.endsWith(':9100')), false)
    const api = await listen(createServer(runtime, token))
    const headers = {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'}
    const inventory = await (await fetch(api + '/device', {headers})).json() as {coreDevice?: true}
    assert.equal(inventory.coreDevice, true)
    assert.equal((await fetch(api + '/coredevice/screen', {headers})).status, 503)
    assert.equal((await fetch(api + '/home', {headers, method: 'POST', body: '{}'})).status, 200)
    assert.equal(runtime.state, 'ready')
  })

  it('selects one UDID, uses loopback forwards and cleans up only its own processes', async() => {
    const f = await fixture()
    const d = dependencies(f)
    const runtime = new IosRuntime({...options}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.state === 'ready')
    assert.equal(runtime.coreDevice, false)
    assert.deepEqual(d.spawned[0]!.args, [
      '-u', options.udid, '-l', '-s', '127.0.0.1', '18100:8100', '19100:9100'
    ])
    assert.ok(d.commands.filter(args => args[0] !== 'list')
      .every(args => args.includes('--udid=' + options.udid)))
    await runtime.stop()
    assert.equal(runtime.state, 'stopped')
    assert.ok(d.spawned.every(child => child.stopped))
    assert.ok(f.calls.some(call => call.method === 'DELETE' &&
      call.path === '/session/owned-session'))
  })

  for (const option of ['appiumMjpegPort', 'mjpegPort'] as const) {
    it(`adds the opt-in Appium MJPEG loopback forward on iOS 27 with ${option}`, async() => {
      const f = await fixture()
      const d = dependencies(f, '27.0.1')
      const runtime = new IosRuntime({...options, [option]: 19200}, d.deps)
      cleanups.push(() => runtime.stop())
      runtime.start()
      await until(() => runtime.state === 'ready')
      assert.deepEqual(d.spawned[0]!.args, [
        '-u', options.udid, '-l', '-s', '127.0.0.1', '18100:8100', '19200:9100'
      ])
      const origin = await listen(createServer(runtime, token))
      const response = await fetch(origin + '/screen', {
        headers: {Authorization: 'Bearer ' + token}
      })
      assert.equal(response.status, 404)
    })
  }

  it('uses a manual WDA MJPEG port override only on earlier iOS', async() => {
    const f = await fixture()
    for (const [version, expected] of [['26.7.1', ['19300:9100']], ['27.0.1', []]] as const) {
      const d = dependencies(f, version)
      const runtime = new IosRuntime({...options, wdaMjpegPort: 19300}, d.deps)
      cleanups.push(() => runtime.stop())
      runtime.start()
      await until(() => runtime.state === 'ready')
      assert.deepEqual(d.spawned[0]!.args.filter(arg => arg.endsWith(':9100')), [...expected])
      await runtime.stop()
    }
  })

  it('retries a missing phone without starting WDA on another connected device', async() => {
    const f = await fixture()
    const d = dependencies(f)
    d.disconnect()
    const runtime = new IosRuntime({...options}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.lastError?.includes('not connected') === true)
    assert.equal(d.spawned.length, 0)
    assert.equal(runtime.state, 'waiting')
  })

  it('restarts after a child dies and never presents the failed session as ready', async() => {
    const f = await fixture()
    const d = dependencies(f, '27.0.1')
    const runtime = new IosRuntime({...options}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.state === 'ready' && runtime.telemetry.status.locked === false)
    const generation = runtime.generation
    d.spawned[1]!.failure = new Error('USB disconnected')
    await until(() => runtime.generation > generation)
    assert.equal(runtime.telemetry.status.locked, null)
    assert.equal(runtime.coreDevice, false)
    await until(() => runtime.state === 'ready' && runtime.telemetry.status.locked === false)
    assert.ok(d.spawned.slice(0, 2).every(child => child.stopped))
    assert.equal(d.spawned.length, 4)
  })

  it('recovers WDA and sends reboot while the stopped video worker is still exiting', async() => {
    const f = await fixture()
    const d = dependencies(f, '27.0.1')
    const power: string[][] = []
    let finishPower!: () => void, closeWorker!: () => void
    const powerComplete = new Promise<void>(resolve => {
      finishPower = resolve
    })
    d.deps.power = async(_binary, args) => {
      power.push(args)
      await powerComplete
    }
    const runtime = new IosRuntime(options, d.deps)
    const closed = new Promise<void>(resolve => {
      closeWorker = resolve
    })
    const media = new AbortController()
    cleanups.push(async() => {
      closeWorker()
      finishPower()
      await runtime.stop()
    })
    runtime.start()
    await until(() => runtime.state === 'ready' && runtime.telemetry.status.locked === false)
    Reflect.set(runtime, 'coreDeviceSession', {
      closed, signal: media.signal, stop: () => {
        media.abort()
        return closed
      }
    })
    const generation = runtime.generation
    d.spawned[1]!.failure = new Error('USB disconnected')
    await until(() => runtime.generation > generation && runtime.state === 'ready' &&
      runtime.telemetry.status.locked === false)
    assert.equal(media.signal.aborted, true)
    assert.ok(d.spawned.slice(0, 2).every(child => child.stopped))

    const open = new AbortController()
    const pending = runtime.openCoreDevice(open.signal)
    open.abort()
    await assert.rejects(pending, {name: 'AbortError'})

    const reboot = runtime.power('reboot')
    await until(() => power.length === 1)
    assert.deepEqual(power, [[
      '--udid=' + options.udid, '--tunnel-info-port=' + options.tunnelPort, 'reboot'
    ]])
    closeWorker()
    Reflect.set(runtime, 'coreDeviceSession', null)
    await assert.rejects(runtime.openCoreDevice(new AbortController().signal), {
      status: 503, message: 'IOS_COREDEVICE_NOT_READY'
    })
    finishPower()
    assert.deepEqual(await reboot, {accepted: true})
  })

  it('does not start a runner when the selected device has no tunnel', async() => {
    const f = await fixture()
    const d = dependencies(f)
    const json = d.deps.json
    d.deps.json = (binary, args) => args.includes('ls') ?
      Promise.resolve([]) : json(binary, args)
    const runtime = new IosRuntime({...options}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.lastError?.includes('No go-ios tunnel') === true)
    assert.equal(d.spawned.length, 0)
  })

  it('stops a failed forward without launching WDA on an occupied port', async() => {
    const f = await fixture()
    const d = dependencies(f)
    const start = d.deps.start
    d.deps.start = (binary, args) => {
      const child = start(binary, args)
      child.failure = new Error('address already in use')
      return child
    }
    const runtime = new IosRuntime({...options}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.lastError?.includes('address already in use') === true)
    await runtime.stop()
    assert.ok(d.spawned.length >= 1)
    assert.ok(d.spawned.every(child => child.binary === 'iproxy' && child.stopped))
  })

  it('mounts iOS 27 images through only the selected existing kernel tunnel', async() => {
    const f = await fixture()
    const d = dependencies(f)
    const json = d.deps.json
    d.deps.json = (binary, args) => args.includes('ls') ? Promise.resolve([
      {udid: 'another-phone', address: 'fd00::2', rsdPort: 2222}
    , {udid: options.udid, address: 'fd00::1', rsdPort: 58783, userspaceTun: false}
    ]) : json(binary, args)
    const mounts: Array<{binary: string, args: string[]}> = []
    d.deps.run = async(binary, args) => {
      mounts.push({binary, args})
      return ''
    }
    const runtime = new IosRuntime({...options, imageMounter: 'pymobiledevice3'}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.state === 'ready')
    assert.deepEqual(mounts, [{binary: options.pymobiledevice3, args: [
      'mounter', 'auto-mount', '--udid=' + options.udid, '--rsd', 'fd00::1', '58783'
    ]}])
    assert.deepEqual(d.spawned.map(child => child.binary), ['iproxy', 'ios'])
  })

  it('rejects inaccessible or invalid RSD endpoints before mounting or starting WDA', async() => {
    for (const tunnel of [
      {address: 'fd00::1', rsdPort: 58783, userspaceTun: true}
    , {address: 'fd00::1', rsdPort: 0}
    , {address: 'fd00::1', rsdPort: '58783'}
    , {address: 'http://unexpected-host', rsdPort: 58783}
    , {}
    ]) {
      const f = await fixture()
      const d = dependencies(f)
      const json = d.deps.json
      d.deps.json = (binary, args) => args.includes('ls') ?
        Promise.resolve([{udid: options.udid, ...tunnel}]) : json(binary, args)
      let mounted = false
      d.deps.run = async() => {
        mounted = true
        return ''
      }
      const runtime = new IosRuntime({...options, imageMounter: 'pymobiledevice3'}, d.deps)
      cleanups.push(() => runtime.stop())
      runtime.start()
      await until(() => runtime.lastError !== null)
      await runtime.stop()
      assert.match(runtime.lastError!, /kernel go-ios tunnel|valid address\/rsdPort/)
      assert.equal(mounted, false)
      assert.equal(d.spawned.length, 0)
    }
  })

  it('does not fall back to another phone for developer-image mounting', async() => {
    const f = await fixture()
    const d = dependencies(f)
    const json = d.deps.json
    d.deps.json = (binary, args) => args.includes('ls') ?
      Promise.resolve([{udid: 'another-phone', address: 'fd00::2', rsdPort: 1234}]) :
      json(binary, args)
    const runtime = new IosRuntime({...options, imageMounter: 'pymobiledevice3'}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.lastError?.includes('No go-ios tunnel') === true)
    assert.equal(d.spawned.length, 0)
  })

  it('keeps mounting failures visible without falling back or starting device control', async() => {
    const f = await fixture()
    const d = dependencies(f)
    const attempted: string[] = []
    d.deps.run = async binary => {
      attempted.push(binary)
      throw new Error('Cryptex personalization failed')
    }
    const runtime = new IosRuntime({...options, imageMounter: 'pymobiledevice3'}, d.deps)
    cleanups.push(() => runtime.stop())
    runtime.start()
    await until(() => runtime.lastError?.includes('Cryptex personalization failed') === true)
    await runtime.stop()
    assert.ok(attempted.length > 0)
    assert.ok(attempted.every(binary => binary === options.pymobiledevice3))
    assert.equal(d.spawned.length, 0)
  })

  it('cancels developer-image preparation on shutdown', async() => {
    for (const imageMounter of ['go-ios', 'pymobiledevice3'] as const) {
      const f = await fixture()
      const d = dependencies(f)
      let preparing = false
      d.deps.run = (_binary, _args, _timeout, signal) => new Promise((_resolve, reject) => {
        preparing = true
        signal!.addEventListener('abort', () => reject(new Error('aborted')), {once: true})
      })
      const runtime = new IosRuntime({...options, imageMounter}, d.deps)
      cleanups.push(() => runtime.stop())
      runtime.start()
      await until(() => preparing)
      await runtime.stop()
      assert.equal(runtime.state, 'stopped')
      assert.equal(d.spawned.length, 0)
    }
  })
})

describe('iOS prototype executable boundary', () => {
  it('passes arguments literally, rejects invalid JSON and bounds command execution', async() => {
    const literal = 'some-path; $(touch /tmp/never-execute)'
    const result = await runJson(process.execPath, [
      '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', literal
    ])
    assert.deepEqual(result, [literal])
    await assert.rejects(runJson(process.execPath, ['-e', 'process.stdout.write("invalid")']),
      /did not return JSON/)
    await assert.rejects(runJson(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 30))
  })

  it('reaps a long-running child on shutdown', async() => {
    const child = new ManagedProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    await child.stop()
    assert.ok(child.failure)
  })

  it('shows help without installed STF dependencies or Apple tooling', async() => {
    const output = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [path.resolve(import.meta.dirname, '../main.mts'), '--help'],
        (error, stdout) => error ? reject(error) : resolve(stdout))
    })
    assert.match(output, /127.0.0.1/)
    assert.match(output, /--udid/)
    assert.match(output, /--appium-mjpeg-port/)
    assert.match(output, /--mjpeg-port PORT \(alias for --appium-mjpeg-port\)/)
    assert.match(output, /--wda-mjpeg-port/)
  })

  it('rejects invalid or conflicting Appium MJPEG ports before starting', async() => {
    for (const value of ['7400', '18100', '28100', '1023', '65536', '9100.5']) {
      const error = await new Promise<Error | null>(resolve => {
        execFile(process.execPath, [path.resolve(import.meta.dirname, '../main.mts')
          , '--udid', options.udid, '--wda-bundle-id', options.bundleId
          , '--go-ios=/nonexistent/ios'
          , '--appium-mjpeg-port', value], {
          env: {...process.env, STF_IOS_PROTOTYPE_TOKEN: token}, timeout: 5000
        }, resolve)
      })
      assert.match(error?.message || '', /ports must be different|Ports must be integers/)
    }
  })

  it('reports missing tools with a failing doctor exit code', async() => {
    const result = await new Promise<{code: number, output: string}>(resolve => {
      execFile(process.execPath, [path.resolve(import.meta.dirname, '../main.mts')
        , '--doctor', '--go-ios', '/nonexistent/ios', '--iproxy', '/nonexistent/iproxy'
        , '--image-mounter', 'pymobiledevice3'
        , '--pymobiledevice3', '/nonexistent/pymobiledevice3'],
      (error, stdout) => resolve({code: Number(error?.code || 0), output: stdout}))
    })
    assert.equal(result.code, 1)
    const report = JSON.parse(result.output)
    assert.equal(report.passed, false)
    assert.equal(report.checks.find((c: {name: string}) => c.name === 'go-ios').passed, false)
    assert.equal(report.checks.find((c: {name: string}) =>
      c.name === 'pymobiledevice3').passed, false)
  })
})
