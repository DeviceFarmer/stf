import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import devutil from '../../lib/util/devutil.js'
import lifecycle from '../../lib/util/lifecycle.js'
import {TimeoutError} from '../../lib/util/timeout.js'
import wire from '../../lib/wire/index.js'
import account from '../../lib/units/device/plugins/account.js'
import clipboard from '../../lib/units/device/plugins/clipboard.js'
import bluetooth from '../../lib/units/device/plugins/bluetooth.js'
import ringer from '../../lib/units/device/plugins/ringer.js'
import sd from '../../lib/units/device/plugins/sd.js'
import service from '../../lib/units/device/plugins/service.js'
import wifi from '../../lib/units/device/plugins/wifi.js'

type Handler = (channel: string, message?: unknown) => unknown

const SERIAL = 'emulator-5554'

function makeRouter() {
  const handlers = new Map<unknown, Handler>()
  const router = {
    on(type: unknown, handler: Handler) {
      handlers.set(type, handler)
      return router
    }
  }
  return {router, handlers}
}

function replies(push: {send: sinon.SinonSpy}) {
  return push.send.getCalls().map(call => {
    const [channel, data] = call.args[0] as [string, Buffer]
    const envelope = wire.Envelope.decode(data)
    const done = wire.TransactionDoneMessage.decode(envelope.message)
    return [channel, done.success ? 'okay' : 'fail', done.data]
  })
}

function fakeClock() {
  return sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
}

describe('Device control plugins', function() {
  afterEach(function() {
    sinon.restore()
  })

  const cases = [
    {plugin: sd, message: 'SdStatusMessage', method: 'getSdStatus', result: true
    , data: 'sd_mounted'}
  , {plugin: sd, message: 'SdStatusMessage', method: 'getSdStatus', result: false
    , data: 'sd_unmounted'}
  , {plugin: ringer, message: 'RingerSetMessage', method: 'setRingerMode', data: 'success'}
  , {plugin: ringer, message: 'RingerGetMessage', method: 'getRingerMode', result: 'NORMAL'
    , data: 'success'}
  , {plugin: wifi, message: 'WifiSetEnabledMessage', method: 'setWifiEnabled', data: 'success'}
  , {plugin: wifi, message: 'WifiGetStatusMessage', method: 'getWifiStatus', result: true
    , data: 'wifi_enabled'}
  , {plugin: bluetooth, message: 'BluetoothSetEnabledMessage', method: 'setBluetoothEnabled'
    , data: 'success'}
  , {plugin: bluetooth, message: 'BluetoothGetStatusMessage', method: 'getBluetoothStatus'
    , result: false, data: 'bluetooth_disabled'}
  , {plugin: bluetooth, message: 'BluetoothCleanBondedMessage'
    , method: 'cleanupBondedBluetoothDevices', data: 'success'}
  ]

  for (const {plugin, message, method, result, data} of cases) {
    describe(`${message} (${data})`, function() {
      async function ask(answer: () => Promise<unknown>) {
        const {router, handlers} = makeRouter()
        const push = {send: sinon.spy()}
        const clock = fakeClock()
        await (plugin as any).invoke(
          {serial: SERIAL}, {[method]: answer}, router, push, new EventEmitter())
        handlers.get((wire as any)[message])!('tx', {mode: 1, enabled: true})
        await clock.tickAsync(29999)
        const early = replies(push)
        await clock.tickAsync(1)
        return {early, late: replies(push)}
      }

      it('replies with the answer of the service', async function() {
        const {late} = await ask(async() => result)
        expect(late).to.deep.equal([['tx', 'okay', data]])
      })

      it('replies with the error of the service', async function() {
        const {late} = await ask(() => Promise.reject(new Error('not today')))
        expect(late).to.deep.equal([['tx', 'fail', 'not today']])
      })

      it('gives up after 30 seconds', async function() {
        const {early, late} = await ask(() => new Promise(() => {}))
        expect(early).to.have.length(0)
        expect(late).to.deep.equal([['tx', 'fail', 'operation timed out']])
      })
    })
  }
})

describe('Device changes and release', function() {
  const changes = [
    {plugin: ringer, message: 'RingerSetMessage', method: 'setRingerMode'}
  , {plugin: wifi, message: 'WifiSetEnabledMessage', method: 'setWifiEnabled'}
  , {plugin: bluetooth, message: 'BluetoothSetEnabledMessage', method: 'setBluetoothEnabled'}
  , {plugin: clipboard, message: 'PasteMessage', method: 'paste'}
  ]
  for (const {plugin, message, method} of changes) {
    it(`passes the signal of the session on with a ${message}`, async function() {
      const {router, handlers} = makeRouter()
      const change = sinon.stub().resolves()
      const group = new EventEmitter()
      await (plugin as any).invoke({serial: SERIAL}, ...(plugin === clipboard ?
        [router, {send() {}}, {[method]: change}] :
        [{[method]: change}, router, {send() {}}]), group)
      const send = () => handlers.get((wire as any)[message])!(
        'tx', {mode: 1, enabled: true, text: 'a'})
      group.emit('join')
      send()
      const signal: AbortSignal = change.firstCall.args[1]
      expect(signal.aborted).to.equal(false)
      group.emit('leaving')
      expect(signal.aborted).to.equal(true)
      send()
      expect(change.secondCall.args[1].aborted).to.equal(true)
    })
  }
})

describe('Device account plugin', function() {
  afterEach(function() {
    sinon.restore()
  })

  async function add(version: string, {
    known = [] as string[][], clear = async(_serial: string, _pkg: string): Promise<unknown> => true
  , tap = async() => {}
  , change = null as {event: string, after: number} | null
  , owner = async(): Promise<unknown> => ({})
  } = {}) {
    const {router, handlers} = makeRouter()
    const push = {send: sinon.spy()}
    const clock = fakeClock()
    const steps: string[] = []
    const group = Object.assign(new EventEmitter(), {get: owner})
    let last = Date.now()
    function step(name: string) {
      steps.push(`+${Date.now() - last} ${name}`)
      last = Date.now()
    }
    await (account as any).invoke({serial: SERIAL}, {
      getAccounts: async() => {
        step('accounts')
        return known.shift() || []
      }
    , addAccountMenu: async() => step('menu')
    , pressKey: async(key: string) => step(key)
    , type: (text: string) => step(`type ${text}`)
    }, {version}, {
      tap: (point: {x: number, y: number}) => {
        step(`tap ${point.x} ${point.y}`)
        return tap()
      }
    }
    , router, push, {
      clear: async(serial: string, pkg: string) => {
        step(`clear ${pkg}`)
        return clear(serial, pkg)
      }
    }, group)
    handlers.get(wire.AccountAddMessage)!('tx', {user: 'joe', password: 'secret'})
    for (let i = 0; i < 400; i++) {
      if (change && i * 100 === change.after) {
        group.emit(change.event, {})
      }
      await clock.tickAsync(100)
    }
    return {steps, replies: replies(push)}
  }

  const start = [
    '+0 accounts', '+0 clear com.google.android.gsf.login', '+0 menu', '+5000 tap 0 0.9'
  ]
  const form = [
    '+2000 type joe', '+1000 switch_charset', '+100 switch_charset', '+100 enter'
  , '+1000 type secret', '+1000 enter'
  ]
  const end = ['+3000 home', '+0 accounts']
  const flows: Record<string, string[]> = {
    '2.3.6': [
      '+500 dpad_down', '+1000 dpad_down', '+1000 enter', '+2000 dpad_down', '+2000 enter', ...form
    ]
  , '4.0.4': ['+500 tab', '+1000 enter', ...form]
  , '4.1.2': ['+500 tab', '+1000 enter', ...form]
  , '4.2.2': [
      '+500 tab', '+1000 enter', ...form, '+1000 tab', '+1000 tab', '+1000 tab', '+1000 enter'
    ]
  , '4.4.2': ['+500 tab', '+1000 enter', ...form, '+1000 tab', '+1000 tab', '+1000 enter']
  }

  for (const [version, keys] of Object.entries(flows)) {
    it(`adds an account on Android ${version}`, async function() {
      const added = await add(version, {known: [[], ['joe@gmail.com']]})
      expect(added.steps).to.deep.equal([...start, ...keys, ...end])
      expect(added.replies).to.deep.equal([['tx', 'okay', 'success']])
    })
  }

  const all = [...start, ...flows['4.4.2']!, ...end]
  // Right after the request, before the tap, before the name, before the password, and at the end
  const released = [
    {after: 0, left: 1}, {after: 3000, left: 3}, {after: 6000, left: 5}, {after: 8000, left: 6}
  , {after: 10600, left: 10}, {after: 17000, left: 15}
  ]
  for (const event of ['leaving', 'join']) {
    for (const {after, left} of released) {
      it(`takes no further step after a ${event} at ${after} ms`, async function() {
        const added = await add('4.4.2', {
          known: [[], ['joe@gmail.com']], change: {event, after}
        })
        expect(added.steps).to.deep.equal(all.slice(0, left))
        expect(added.replies).to.deep.equal([
          ['tx', 'fail', 'Add account failed: The device was released']
        ])
      })
    }
  }

  it('does not try the old package name after the release', async function() {
    const added = await add('4.4.2', {
      clear: () => new Promise((resolve, reject) => {
        setTimeout(reject, 1000, new Error('no such package'))
      })
    , change: {event: 'leaving', after: 500}
    })
    expect(added.steps).to.have.length(2)
  })

  it('refuses every request once the release begins', async function() {
    const {router, handlers} = makeRouter()
    const push = {send: sinon.spy()}
    const group = Object.assign(new EventEmitter(), {get: async() => ({})})
    const done: string[] = []
    const run = (name: string) => async(...args: any[]) => {
      args.at(-1).throwIfAborted()
      done.push(name)
      return ['joe']
    }
    await (account as any).invoke({serial: SERIAL}, {getAccounts: run('get')
    , removeAccount: run('remove'), addAccountMenu: run('menu')}
    , {version: '12'}, {}, router, push, {}, group)
    const request = async() => {
      done.length = 0
      push.send.resetHistory()
      const data = {type: 'com.google', account: 'joe'}
      for (const type of ['Check', 'Get', 'Remove', 'AddMenu'] as const) {
        handlers.get(wire[`Account${type}Message`])!('tx', data)
      }
      await new Promise(resolve => setImmediate(resolve))
      return replies(push).map(reply => reply.slice(1))
    }
    group.emit('join')
    expect((await request()).map(([kind]) => kind)).to.deep.equal(Array(4).fill('okay'))
    expect(done).to.deep.equal(['get', 'get', 'remove', 'menu'])
    group.emit('leaving')
    expect(await request()).to.deep.equal(Array(4).fill(['fail', 'The device was released']))
    group.emit('leave')
    expect(await request()).to.deep.equal(Array(4).fill(['fail', 'The device was released']))
    expect(done).to.deep.equal([])
  })

  it('does nothing on a device nobody has', async function() {
    const added = await add('4.4.2', {
      owner: () => Promise.reject(new Error('Not a member of any group'))
    })
    expect(added.steps).to.have.length(0)
    expect(added.replies).to.deep.equal([
      ['tx', 'fail', 'Add account failed: Not a member of any group']
    ])
  })

  it('does not add an account twice', async function() {
    const added = await add('4.4.2', {known: [['joe@gmail.com']]})
    expect(added.steps).to.deep.equal(['+0 accounts'])
    expect(added.replies).to.deep.equal([
      ['tx', 'fail', 'Add account failed: account was already added']
    ])
  })

  it('clears the package under its old name if the new one fails', async function() {
    const added = await add('4.4.2', {
      known: [[], ['joe@gmail.com']]
    , clear: async(_serial, pkg) => {
        if (pkg.endsWith('.login')) {
          throw new Error('no such package')
        }
      }
    })
    expect(added.steps.slice(1, 4)).to.deep.equal([
      '+0 clear com.google.android.gsf.login', '+0 clear com.google.android.gsf', '+0 menu'
    ])
    expect(added.replies[0]![1]).to.equal('okay')
  })

  it('replies why the account could not be added', async function() {
    expect((await add('4.4.2')).replies).to.deep.equal([
      ['tx', 'fail', 'Add account failed: The account is not added']
    ])
    sinon.restore()
    expect((await add('4.4.2', {
      tap: () => Promise.reject(new Error('no touch'))
    })).replies).to.deep.equal([['tx', 'fail', 'Add account failed: no touch']])
    sinon.restore()
    const {steps, replies: sent} = await add('4.4.2', {
      clear: () => Promise.reject(new Error('device offline'))
    })
    expect(steps).to.not.include('+0 menu')
    expect(sent).to.deep.equal([['tx', 'fail', 'Add account failed: device offline']])
  })
})

describe('Device service plugin startup', function() {
  beforeEach(function() {
    sinon.stub(lifecycle, 'observe')
    sinon.stub(lifecycle, 'fatal')
    sinon.stub(devutil, 'killProcsByComm').callsFake((async() => {}) as any)
    sinon.stub(devutil, 'ensureUnusedLocalSocket').callsFake((async() => 'sock') as any)
    sinon.stub(devutil, 'waitForLocalSocket').callsFake((async() => new PassThrough()) as any)
  })

  afterEach(function() {
    sinon.restore()
  })

  function launch(outputs: Array<string | null>, level = 30) {
    const starts: Array<{command: string, out: PassThrough}> = []
    const {router} = makeRouter()
    const adb = {
      shell: async(_serial: string, command: string) => {
        const out = new PassThrough()
        if (command.startsWith('am ')) {
          const text = outputs[starts.length]
          starts.push({command, out})
          if (typeof text === 'string') {
            out.write(text)
            out.push(null)
          }
        }
        return out
      }
    }
    const started = (service as any).invoke({serial: SERIAL}, adb, router, {send() {}}, {level}, {
      path: '/data/app/stf.apk'
    , main: 'jp.co.cyberagent.stf.Agent'
    , wire: {MessageType: {}}
    , startIntent: {action: 'start', component: 'stf/.Service'}
    }).then(() => null, (err: Error) => err) as Promise<Error | null>
    return {starts, started}
  }

  it('starts the service with the command the Android version has', async function() {
    for (const [level, command] of [[25, 'startservice'], [26, 'start-foreground-service']]) {
      const {starts, started} = launch(['Starting service: Intent\n'], level as number)
      expect(await started).to.equal(null)
      expect(starts.map(start => start.command)).to.deep.equal([
        `am ${command} --user 0 -a 'start' -n 'stf/.Service'`
      ])
      expect(starts[0]!.out.writableEnded).to.equal(true)
    }
  })

  it('fails with the error am reports', async function() {
    const {starts, started} = launch(['Error: Not found; no service started.\n'])
    expect(await started).to.have.property('message',
      'Service had an error: "Error: Not found; no service started."')
    expect(starts[0]!.out.writableEnded).to.equal(true)
  })

  it('tries again without --user where am does not know it', async function() {
    const {starts, started} = launch(['Error: Unknown option: --user\n', ''], 16)
    expect(await started).to.equal(null)
    expect(starts.map(start => start.command)).to.deep.equal([
      "am startservice --user 0 -a 'start' -n 'stf/.Service'"
    , "am startservice -a 'start' -n 'stf/.Service'"
    ])
  })

  it('fails with the error of the second try', async function() {
    const {starts, started} = launch(
      ['Error: Unknown option: --user\n', 'Error: Not found; no service started.\n'], 16)
    expect(await started).to.have.property('message',
      'Service had an error: "Error: Not found; no service started."')
    expect(starts.map(({out}) => out.writableEnded)).to.eql([true, true])
  })

  it('stops the worker when the service does not come back in 5 seconds', async function() {
    const conn = new PassThrough()
    const waiting = devutil.waitForLocalSocket as sinon.SinonStub
    waiting.callsFake(async() => conn)
    const {started} = launch(['', ''])
    expect(await started).to.equal(null)
    waiting.callsFake(() => new Promise(() => {}))
    const clock = fakeClock()
    conn.emit('end')
    await clock.tickAsync(4999)
    sinon.assert.notCalled(lifecycle.fatal as sinon.SinonStub)
    await clock.tickAsync(1)
    sinon.assert.calledOnce(lifecycle.fatal as sinon.SinonStub)
  })

  it('gives up on an am that never finishes and closes its stream', async function() {
    const clock = fakeClock()
    const {starts, started} = launch([null])
    await clock.tickAsync(9999)
    expect(starts[0]!.out.writableEnded).to.equal(false)
    await clock.tickAsync(1)
    expect(await started).to.be.an.instanceof(TimeoutError)
    expect(starts[0]!.out.writableEnded).to.equal(true)
  })
})
