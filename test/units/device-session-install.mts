import {EventEmitter} from 'node:events'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import {PassThrough} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import {followSession} from '../../lib/units/device/plugins/util/session.js'
import {pushFromStorage} from '../../lib/units/device/plugins/util/storage-push.js'
import type {GroupPlugin, InstallPlugin} from '../../lib/types/device-plugins.js'
import wire from '../../lib/wire/index.js'
import createRouter from '../../lib/wire/router.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'

const plugins = '../../lib/units/device/plugins/'
// Loads what the plugin needs outside the time limit of a test
await import(plugins + 'install.js')
const turn = () => new Promise(resolve => setImmediate(resolve))

async function until(condition: () => boolean) {
  for (let i = 0; i < 2000 && !condition(); i++) {
    await turn()
  }
  expect(condition()).to.equal(true)
}

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (err: Error) => void
  const promise = new Promise<T>((resolve_, reject_) => {
    resolve = resolve_
    reject = reject_
  })
  return {promise, resolve, reject}
}

describe('device session signal', function() {
  it('aborts when a release begins, and stays aborted until the next owner', function() {
    const group = new EventEmitter()
    const session = followSession(group as unknown as GroupPlugin)
    group.emit('join')
    const first = session()
    expect(first.aborted).to.equal(false)
    group.emit('leaving')
    expect(first.aborted).to.equal(true)
    expect(session().aborted).to.equal(true)
    group.emit('leave')
    expect(session().aborted).to.equal(true)
    group.emit('join')
    expect(session().aborted).to.equal(false)
    expect(first.aborted).to.equal(true)
  })

  it('is shared by everything that follows the same group', function() {
    const group = new EventEmitter()
    const session = followSession(group as unknown as GroupPlugin)
    expect(followSession(group as unknown as GroupPlugin)).to.equal(session)
    expect(group.listenerCount('join')).to.equal(1)
    expect(followSession(new EventEmitter() as unknown as GroupPlugin)).to.not.equal(session)
  })
})

describe('device install and release', function() {
  let router: ReturnType<typeof createRouter>, group: EventEmitter, plugin: InstallPlugin
   , replies: [boolean, unknown][], adb: Record<string, any>, push: sinon.SinonStub

  beforeEach(async function() {
    router = createRouter()
    group = new EventEmitter()
    replies = []
    push = sinon.stub().callsFake(async({target}) => target)
    adb = {
      installRemote: sinon.stub().resolves(true)
    , uninstall: sinon.stub().resolves(true)
    , startActivity: sinon.stub().resolves(true)
    , shell: sinon.stub().resolves(null)
    , util: {readAll: async() => Buffer.alloc(0)}
    , client: {getDevice: () => ({shell: async() => (async function*() {
        yield Buffer.from('No command')
      })()})}
    }
    const restore = mockModule(
      new URL(plugins + 'util/storage-push.js', import.meta.url), {pushFromStorage: push})
    try {
      const {default: syrup} = await importFresh(new URL(plugins + 'install.js', import.meta.url))
      plugin = await syrup.invoke({serial: 'phone', storageUrl: 'http://127.0.0.1:1/'}
      , adb, router, {
          send([, data]: [string, Buffer]) {
            const {type, message} = wire.Envelope.decode(data)
            if (type === wire.TransactionDoneMessage.$code) {
              const done = wire.TransactionDoneMessage.decode(message)
              replies.push([done.success, done.data])
            }
          }
        }, group)
    }
    finally {
      restore()
    }
    group.emit('join')
  })

  const request = (manifest: object = {
    package: 'app', application: {launcherActivities: [{name: '.Main'}]}
  }) => router.emit(String(wire.InstallMessage.$code), 'tx', {
    href: '/a.apk', launch: true, manifest: JSON.stringify(manifest)
  })

  it('launches the app during the session', async function() {
    request()
    await until(() => replies.length === 1)
    expect(replies).to.eql([[true, 'INSTALL_SUCCEEDED']])
    sinon.assert.calledOnce(adb.startActivity)
  })

  it('does not launch an app whose install ends after the release', async function() {
    const installing = deferred<boolean>()
    adb.installRemote.returns(installing.promise)
    request()
    await until(() => adb.installRemote.called)
    const [running] = plugin.running()
    expect(running).to.include({pkg: 'app'})
    group.emit('leaving')
    installing.resolve(true)
    expect(await running!.settled).to.equal(true)
    await turn()
    sinon.assert.notCalled(adb.startActivity)
    expect(plugin.running()).to.eql([])
  })

  it('does not launch when released while looking for the launcher', async function() {
    const query = deferred<AsyncIterable<Buffer>>()
    const shell = sinon.stub().returns(query.promise)
    adb.client.getDevice = () => ({shell})
    request()
    await until(() => shell.called)
    group.emit('leaving')
    query.resolve((async function*() {
      yield Buffer.from('No command')
    })())
    await until(() => replies.length === 1)
    sinon.assert.notCalled(adb.startActivity)
  })

  it('stops the transfer and installs nothing', async function() {
    push.callsFake(({signal}) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
    }))
    request()
    await until(() => push.called)
    const [running] = plugin.running()
    group.emit('leaving')
    expect(await running!.settled).to.equal(false)
    expect(replies).to.eql([[false, 'INSTALL_ERROR_UNKNOWN']])
    sinon.assert.notCalled(adb.installRemote)
    sinon.assert.calledOnce(adb.shell)
  })

  const older = () => Object.assign(
    new Error('older'), {code: 'INSTALL_FAILED_VERSION_DOWNGRADE'})

  it('keeps the old app when released before it is replaced', async function() {
    adb.installRemote.onFirstCall().rejects(older())
    const second = deferred<string>()
    push.onSecondCall().returns(second.promise)
    request()
    await until(() => push.calledTwice)
    group.emit('leaving')
    second.resolve('/data/local/tmp/again.apk')
    await until(() => replies.length === 1)
    sinon.assert.notCalled(adb.uninstall)
  })

  it('finishes replacing an app that is uninstalled already', async function() {
    adb.installRemote.onFirstCall().rejects(older())
    const uninstalling = deferred<boolean>()
    adb.uninstall.returns(uninstalling.promise)
    request()
    await until(() => adb.uninstall.called)
    group.emit('leaving')
    uninstalling.resolve(true)
    await until(() => replies.length === 1)
    sinon.assert.calledTwice(adb.installRemote)
    sinon.assert.notCalled(adb.startActivity)
  })

  it('counts an install as running until the device ends it, even after a timeout'
  , async function() {
      const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
      try {
        const installing = deferred<boolean>()
        adb.installRemote.returns(installing.promise)
        request()
        await until(() => adb.installRemote.called)
        await clock.tickAsync(300000)
        await until(() => replies.length === 1)
        expect(replies).to.eql([[false, 'INSTALL_ERROR_TIMEOUT']])
        const [running] = plugin.running()
        installing.resolve(true)
        expect(await running!.settled).to.equal(true)
      }
      finally {
        clock.restore()
      }
    })

  it('tells which apps the current session asked for', async function() {
    const installing = deferred<boolean>()
    adb.installRemote.returns(installing.promise)
    request()
    expect(plugin.isRequested('app')).to.equal(true)
    group.emit('leaving')
    request()
    expect(plugin.isRequested('app')).to.equal(false)
    group.emit('join')
    expect(plugin.isRequested('app')).to.equal(false)
    expect(plugin.running().length).to.equal(2)
    request({package: 'other'})
    expect(plugin.isRequested('other')).to.equal(true)
    expect(plugin.isRequested('app')).to.equal(false)
    // Nothing may be left running after the test
    installing.resolve(true)
    await until(() => plugin.running().length === 0)
  })

  it('refuses requests that arrive during a release', async function() {
    group.emit('leaving')
    request()
    router.emit(String(wire.UninstallMessage.$code), 'tx', {packageName: 'app'})
    await until(() => replies.length === 2)
    expect(replies.map(([success]) => success)).to.eql([false, false])
    sinon.assert.notCalled(adb.installRemote)
    sinon.assert.notCalled(adb.uninstall)
  })

  const unusable = [undefined, {}, 'app']
  unusable.forEach(manifest => {
    it('fails without a usable manifest: ' + JSON.stringify(manifest), async function() {
      router.emit(String(wire.InstallMessage.$code), 'tx', {
        href: '/a.apk', launch: true, manifest: manifest && JSON.stringify(manifest)
      })
      await until(() => replies.length === 1)
      expect(replies).to.eql([[false, 'INSTALL_ERROR_UNKNOWN']])
      sinon.assert.notCalled(push)
    })
  })
})

describe('device transfer from storage', function() {
  it('stops at once when it is aborted', async function() {
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Length', 100)
      res.write('x')
    })
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    const transfer = Object.assign(new EventEmitter(), {
      cancel: sinon.spy(), stats: {bytesTransferred: 0}
    })
    const controller = new AbortController()
    const adb = {push: sinon.stub().callsFake(async(_serial, source: PassThrough) => {
      source.resume()
      source.on('error', () => {})
      return transfer
    })}
    try {
      const pushing = pushFromStorage({
        adb: adb as any
      , serial: 'phone'
      , storageUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
      , href: '/a.apk'
      , target: '/data/local/tmp/a.apk'
      , log: {error: sinon.spy()} as any
      , downloadErrorCode: 'FAILED'
      , signal: controller.signal
      })
      await until(() => adb.push.called)
      const reason = new Error('released')
      controller.abort(reason)
      expect(await pushing.catch(err => err)).to.equal(reason)
      sinon.assert.calledOnce(transfer.cancel)
    }
    finally {
      server.closeAllConnections()
      server.close()
    }
  })
})
