import {EventEmitter, once} from 'node:events'
import net from 'node:net'
import {PassThrough} from 'node:stream'
import {text} from 'node:stream/consumers'

import {expect} from 'chai'
import sinon from 'sinon'

import browserPlugin from '../../lib/units/device/plugins/browser.js'
import clipboardPlugin from '../../lib/units/device/plugins/clipboard.js'
import connectPlugin from '../../lib/units/device/plugins/connect.js'
import filesystemPlugin from '../../lib/units/device/plugins/filesystem.js'
import forwardPlugin from '../../lib/units/device/plugins/forward/index.js'
import installPlugin from '../../lib/units/device/plugins/install.js'
import logcatPlugin from '../../lib/units/device/plugins/logcat.js'
import mutePlugin from '../../lib/units/device/plugins/mute.js'
import shellPlugin from '../../lib/units/device/plugins/shell.js'
import storePlugin from '../../lib/units/device/plugins/store.js'
import grouputil from '../../lib/util/grouputil.js'
import lifecycle from '../../lib/util/lifecycle.js'
import logger from '../../lib/util/logger.js'
import wire from '../../lib/wire/index.js'
import createRouter from '../../lib/wire/router.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

const SERIAL = 'phone'
const never = () => new Promise<never>(() => {})
const turn = () => new Promise(resolve => setImmediate(resolve))

async function until(condition: () => boolean) {
  for (let i = 0; i < 2000 && !condition(); i++) {
    await turn()
  }
  expect(condition()).to.equal(true)
}

describe('device commands', function() {
  let router: ReturnType<typeof createRouter>, clock: sinon.SinonFakeTimers | null
   , group: EventEmitter & {get: sinon.SinonStub, keepalive: sinon.SinonSpy}
  // What was sent: the channel, 'okay', 'fail' or the type of another message, and its data
   , sent: [string, string, unknown][]
  const push = {
    send([channel, data]: [string, Buffer]) {
      const {type, message} = wire.Envelope.decode(data)
      if (type === wire.TransactionDoneMessage.$code) {
        const done = wire.TransactionDoneMessage.decode(message)
        sent.push([channel, done.success ? 'okay' : 'fail', done.data])
      }
      else if (type !== wire.TransactionProgressMessage.$code) {
        sent.push([channel, wire.ReverseMessageType[type]!, message])
      }
    }
  }

  beforeEach(function() {
    clock = null
    sent = []
    router = createRouter()
    group = Object.assign(new EventEmitter(), {
      get: sinon.stub().resolves({email: 'alice@example.com', group: 'alice-group'})
    , keepalive: sinon.spy()
    })
    sinon.stub(lifecycle, 'observe')
    sinon.stub(lifecycle, 'share')
  })

  afterEach(function() {
    clock?.restore()
    sinon.restore()
  })

  function fakeTime() {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    return clock
  }

  const start = (plugin: unknown, ...dependencies: unknown[]) =>
    (plugin as {invoke(...args: unknown[]): Promise<any>}).invoke({
      serial: SERIAL, storageUrl: 'http://127.0.0.1:1/', connectPort: 7401
    , connectUrlPattern: ''
    }, ...dependencies)
  const command = (type: {$code: number | string}, message: object = {}) =>
    router.emit(String(type.$code), 'tx', message)
  const replied = () => until(() => sent.some(([, kind]) => kind === 'okay' || kind === 'fail'))

  // Loads the plugin with another way of getting files from storage to the device
  async function withStoragePush(name: string, pushFromStorage: (options: any) => unknown) {
    const plugins = '../../lib/units/device/plugins/'
    const restore = mockModule(
      new URL(plugins + 'util/storage-push.js', import.meta.url)
    , {pushFromStorage, STALL_TIMEOUT: 60000})
    try {
      return (await importFresh(new URL(plugins + name + '.js', import.meta.url))).default
    }
    finally {
      restore()
    }
  }

  describe('logcat', function() {
    const fakeReader = () => Object.assign(new EventEmitter(), {
      end: sinon.spy(), resetFilters: sinon.spy(), excludeAll: sinon.spy(), include: sinon.spy()
    })
    let reader: ReturnType<typeof fakeReader>, openLogcat: sinon.SinonStub
    const startLogcat = () => start(logcatPlugin, {openLogcat}, router, push, group)
    const FILTERS = {filters: [{tag: 'App', priority: 4}]}
    function lateReader() {
      let resolve!: (value: typeof reader) => void
      const promise = new Promise<typeof reader>(done => {
        resolve = done
      })
      return {promise, resolve}
    }
    // How many messages an entry of the reader causes
    function entries(from: typeof reader) {
      const before = sent.length
      from.emit('entry', {
        date: new Date(5000), pid: 1, tid: 2, priority: 4, tag: 'App', message: 'hi'
      })
      return sent.length - before
    }

    beforeEach(function() {
      reader = fakeReader()
      openLogcat = sinon.stub().callsFake(async() => reader)
    })

    it('should send entries to the owner until it is stopped', async function() {
      const plugin = await startLogcat()
      command(wire.LogcatStartMessage, FILTERS)
      await replied()
      expect(sent).to.eql([['tx', 'okay', 'success']])
      expect(reader.include.args).to.eql([['App', 4]])

      sent = []
      reader.emit('entry', {
        date: new Date(5000), pid: 1, tid: 2, priority: 4, tag: 'App', message: 'hi'
      })
      expect(sent.map(([channel, type]) => [channel, type])).to.eql([
        ['alice-group', 'DeviceLogcatEntryMessage']
      ])

      sent = []
      command(wire.LogcatStopMessage)
      await replied()
      expect(sent).to.eql([['tx', 'okay', 'success']])
      expect(reader.end.callCount).to.equal(1)
      expect(plugin.isRunning()).to.equal(false)
    })

    it('should number entries, also across a restart', async function() {
      await startLogcat()
      const seqs: number[] = []
      for (const count of [2, 1]) {
        sent = []
        command(wire.LogcatStartMessage, FILTERS)
        await replied()
        sent = []
        for (let i = 0; i < count; i++) {
          entries(reader)
        }
        seqs.push(...sent.map(([, , message]) =>
          wire.DeviceLogcatEntryMessage.decode(message as Buffer).seq!))
        reader = fakeReader()
      }
      expect(seqs.map(seq => seq - seqs[0]!)).to.eql([0, 1, 2])
    })

    it('should stop the previous one before starting again', async function() {
      await startLogcat()
      command(wire.LogcatStartMessage, FILTERS)
      await replied()
      const previous = reader
      reader = fakeReader()
      openLogcat.callsFake(async function() {
        expect(previous.end.callCount).to.equal(1)
        return reader
      })
      sent = []
      command(wire.LogcatStartMessage, FILTERS)
      await replied()
      expect(sent).to.eql([['tx', 'okay', 'success']])
    })

    it('should fail without an owner, and when it is not running', async function() {
      await startLogcat()
      group.get.rejects(new grouputil.NoGroupError())
      command(wire.LogcatStartMessage, FILTERS)
      await replied()
      expect(openLogcat.called).to.equal(false)
      command(wire.LogcatApplyFiltersMessage, FILTERS)
      await until(() => sent.length === 2)
      expect(sent).to.eql([['tx', 'fail', 'fail'], ['tx', 'fail', 'fail']])
    })

    it('should not start once the release has begun', async function() {
      await startLogcat()
      group.emit('leaving')
      command(wire.LogcatStartMessage, FILTERS)
      await replied()
      expect(sent).to.eql([['tx', 'fail', 'fail']])
      expect(openLogcat.called).to.equal(false)
    })

    it('should fail when the filters cannot be applied', async function() {
      await startLogcat()
      reader.include = sinon.stub().throws(new Error('bad filter'))
      expect(await unhandledRejections(async function() {
        command(wire.LogcatStartMessage, FILTERS)
        await replied()
      })).to.eql([])
      expect(sent).to.eql([['tx', 'fail', 'fail']])
      expect(reader.end.callCount).to.equal(1)
    })

    it('should fail when it does not open within 10 seconds', async function() {
      const time = fakeTime()
      await startLogcat()
      openLogcat.callsFake(never)
      command(wire.LogcatStartMessage, FILTERS)
      await until(() => openLogcat.called)
      await time.tickAsync(9999)
      expect(sent).to.eql([])
      await time.tickAsync(1)
      expect(sent).to.eql([['tx', 'fail', 'fail']])
    })

    it('should run one reader when it is started twice at once', async function() {
      const plugin = await startLogcat()
      const readers = [fakeReader(), fakeReader()] as const
      openLogcat.onCall(0).callsFake(async() => readers[0])
      openLogcat.onCall(1).callsFake(async function() {
        expect(readers[0].end.callCount).to.equal(1)
        return readers[1]
      })
      await Promise.all([plugin.start([]), plugin.start([])])
      expect(openLogcat.callCount).to.equal(2)
      expect(readers.map(({end}) => end.callCount)).to.eql([1, 0])
      expect(readers.map(from => entries(from))).to.eql([0, 1])
    })

    ;([
      ['stopped', plugin => plugin.stop()]
    , ['released', () => group.emit('leave')]
    ] as [string, (plugin: any) => unknown][]).forEach(function([how, stop]) {
      it('should close a reader that opens after it was ' + how, async function() {
        const plugin = await startLogcat()
        const late = lateReader()
        openLogcat.onCall(0).returns(late.promise)
        const outcomes = Promise.allSettled([plugin.start([]), plugin.start([])])
        await until(() => openLogcat.called)
        await stop(plugin)

        // The next one doesn't wait for it, and is left alone
        const current = reader
        await plugin.start([])
        const stale = fakeReader()
        late.resolve(stale)
        expect((await outcomes).map(({status}) => status)).to.eql(['fulfilled', 'fulfilled'])
        expect(openLogcat.callCount).to.equal(2)
        expect(stale.end.callCount).to.equal(1)
        expect(entries(stale)).to.equal(0)
        expect(current.end.callCount).to.equal(0)
        expect(entries(current)).to.equal(1)
      })
    })

    it('should close a reader that opens after the time limit', async function() {
      const time = fakeTime()
      const plugin = await startLogcat()
      const late = lateReader()
      openLogcat.returns(late.promise)
      command(wire.LogcatStartMessage, FILTERS)
      await until(() => openLogcat.called)
      await time.tickAsync(10000)
      expect(sent).to.eql([['tx', 'fail', 'fail']])
      late.resolve(reader)
      await until(() => reader.end.called)
      expect(plugin.isRunning()).to.equal(false)
      expect(entries(reader)).to.equal(0)
    })

    ;['end', 'error'].forEach(function(event) {
      it('should tell the owner once when it stops by itself, on ' + event, async function() {
        const plugin = await startLogcat()
        await plugin.start([])
        reader.emit(event, event === 'error' ? new Error('broken') : undefined)
        reader.emit('end')
        expect(sent.map(([channel, type]) => [channel, type])).to.eql([
          ['alice-group', 'DeviceLogcatEndedMessage']
        ])
        expect(plugin.isRunning()).to.equal(false)
        expect(reader.end.callCount).to.equal(1)
      })
    })

    it('should not tell the owner when a replaced or stopped reader ends', async function() {
      const plugin = await startLogcat()
      await plugin.start([])
      const previous = reader
      reader = fakeReader()
      await plugin.start([])
      previous.emit('end')
      expect(plugin.isRunning()).to.equal(true)
      await plugin.stop()
      reader.emit('end')
      expect(sent).to.eql([])
    })

    it('should stop when the owner leaves, even if that fails', async function() {
      const plugin = await startLogcat()
      await plugin.start([])
      group.emit('leave')
      expect(plugin.isRunning()).to.equal(false)

      await plugin.start([])
      reader.end = sinon.stub().throws(new Error('broken'))
      expect(await unhandledRejections(() => group.emit('leave'))).to.eql([])
    })
  })

  describe('browser and store', function() {
    const startActivity = sinon.stub()
    const clear = sinon.stub()
    const service = Object.assign(new EventEmitter(), {
      getBrowsers: async() => ({selected: false, apps: []})
    , paste: sinon.stub().resolves()
    })

    beforeEach(async function() {
      startActivity.reset()
      startActivity.resolves()
      clear.reset()
      clear.resolves()
      const adb = {startActivity, clear}
      await start(browserPlugin, router, push, adb, service, group)
      await start(storePlugin, router, push, adb, group)
      await start(clipboardPlugin, router, push, service, group)
      sent = []
    })

    const requests = () => {
      command(wire.BrowserOpenMessage, {url: 'example.com', browser: 'com.app/.Main'})
      command(wire.BrowserClearMessage, {browser: 'com.app/.Main'})
      command(wire.StoreOpenMessage)
    }

    it('should only do something until the release begins, and for the next owner'
    , async function() {
      requests()
      await until(() => sent.length === 3)
      expect(sent.map(([, kind]) => kind)).to.eql(['okay', 'okay', 'okay'])
      expect(startActivity.firstCall.args).to.eql([SERIAL, {
        action: 'android.intent.action.VIEW', component: 'com.app/.Main'
      , data: 'http://example.com'
      }])
      expect(clear.args).to.eql([[SERIAL, 'com.app']])

      group.emit('leaving')
      requests()
      await until(() => sent.length === 6)
      expect(sent.slice(3).map(([, kind]) => kind)).to.eql(['fail', 'fail', 'fail'])
      expect(startActivity.callCount).to.equal(2)
      expect(clear.callCount).to.equal(1)

      group.emit('leave')
      group.emit('join')
      requests()
      await until(() => sent.length === 9)
      expect(sent.slice(6).map(([, kind]) => kind)).to.eql(['okay', 'okay', 'okay'])
    })

    it('should not log what was pasted or the address of a page', async function() {
      const lines: string[] = []
      const listener = ({message}: {message: string}) => lines.push(message)
      logger.on('entry', listener)
      try {
        command(wire.PasteMessage, {text: 'hunter2'})
        const url = 'https://alice:hunter2@example.com/?key=hunter2'
        command(wire.BrowserOpenMessage, {url, browser: null})
        startActivity.rejects(new Error(
          `Activity not started: ${url} { act=VIEW dat=https://alice:hunter2@example.com/... }`))
        command(wire.BrowserOpenMessage, {url, browser: 'com.app/.Main'})
        await until(() => sent.length === 3)
      }
      finally {
        logger.removeListener('entry', listener)
      }
      const log = lines.join('\n')
      expect(log).to.include('Pasting text')
      expect(log).to.include('Failed to open a page in "com.app/.Main"')
      expect(log).to.include('Activity not started')
      expect(log).to.not.include('hunter2')
    })
  })

  describe('mute', function() {
    it('should survive when the volume cannot be muted', async function() {
      const service = {setMasterMute: sinon.stub().callsFake(async function() {
        throw new Error('no agent')
      })}
      expect(await unhandledRejections(async function() {
        await (mutePlugin as any).invoke({serial: SERIAL, muteMaster: 'always'}, group, service)
        group.emit('leave')
        await (mutePlugin as any).invoke({serial: SERIAL, muteMaster: 'inuse'}, group, service)
        group.emit('join')
        group.emit('leave')
      })).to.eql([])
      expect(service.setMasterMute.args.flat()).to.eql([true, true, true, true, false])
    })

    it('should leave the volume alone otherwise', async function() {
      await (mutePlugin as any).invoke({serial: SERIAL, muteMaster: 'never'}, group, {})
      expect(group.eventNames()).to.eql([])
    })
  })

  describe('filesystem', function() {
    const sync = {stat: sinon.stub(), readdir: sinon.stub(), end: sinon.stub()}
    const adb = {
      pull: sinon.stub()
    , client: {getDevice: () => ({syncService: async() => sync})}
    }
    const storage = {store: sinon.stub()}

    beforeEach(async function() {
      Object.values(sync).forEach(stub => stub.reset())
      adb.pull.reset()
      storage.store.reset()
      await start(filesystemPlugin, adb, router, push, storage, group)
    })

    it('should store a file of the device', async function() {
      const transfer = new PassThrough()
      sync.stat.resolves({size: 7})
      adb.pull.resolves(transfer)
      let content = ''
      storage.store.callsFake(async(_type, stream) => {
        content = await text(stream)
        return {href: '/s/blob/1/a.txt'}
      })
      transfer.end('content')
      command(wire.FileSystemGetMessage, {file: '/sdcard/a.txt'})
      await replied()
      expect(sent).to.eql([['tx', 'okay', 'success']])
      expect(content).to.equal('content')
      sinon.assert.calledOnceWithMatch(storage.store, 'blob', sinon.match.object, {
        filename: 'a.txt', contentType: 'application/octet-stream'
      })
    })

    it('should report why it could not', async function() {
      sync.stat.resolves({size: 7})
      adb.pull.resolves(new PassThrough())
      storage.store.rejects(new Error('storage is down'))
      command(wire.FileSystemGetMessage, {file: '/sdcard/a.txt'})
      await replied()
      expect(sent).to.eql([['tx', 'fail', 'storage is down']])
      expect(await unhandledRejections(async function() {
        sync.readdir.rejects(new Error('no such directory'))
        command(wire.FileSystemListMessage, {dir: '/nope'})
        await until(() => sent.length === 2)
      })).to.eql([])
      expect(sent[1]).to.eql(['tx', 'fail', 'no such directory'])
    })
  })

  describe('file upload', function() {
    const UPLOAD = {href: '/s/blob/id/name', file: '/sdcard/a.txt'}
    let shell: sinon.SinonStub, beats: number

    async function upload() {
      const time = fakeTime()
      beats = 0
      shell = sinon.stub()
      const plugin = await withStoragePush('filesystem', async({target}) => target)
      const counting = {send(message: [string, Buffer]) {
        beats++
        push.send(message)
      }}
      const adb = {shell, util: {readAll: async(output: unknown) => output}}
      await start(plugin, adb, router, counting, {}, group)
      return time
    }

    it('should give up when the file is not moved in place', async function() {
      const time = await upload()
      shell.onFirstCall().callsFake(never)
      shell.resolves(Buffer.alloc(0))
      command(wire.FileSystemPushMessage, UPLOAD)
      await until(() => shell.called)
      await time.tickAsync(29999)
      expect(sent).to.eql([])
      await time.tickAsync(1)
      await replied()
      expect(sent).to.eql([['tx', 'fail', 'FS_ERROR_TIMEOUT']])
      expect(shell.secondCall.args[1].slice(0, 2)).to.eql(['rm', '-f'])
    })

    it('should give up on removing the temporary file', async function() {
      const time = await upload()
      shell.onFirstCall().resolves(Buffer.from('read-only'))
      shell.onSecondCall().callsFake(never)
      command(wire.FileSystemPushMessage, UPLOAD)
      await until(() => shell.calledTwice)
      await time.tickAsync(9999)
      expect(sent).to.eql([])
      await time.tickAsync(1)
      await replied()
      expect(sent).to.eql([['tx', 'fail', 'read-only']])
    })

    it('should report progress only until it is done', async function() {
      const interval = sinon.spy(globalThis, 'setInterval')
      const clear = sinon.spy(globalThis, 'clearInterval')
      await upload()
      shell.resolves(Buffer.from('STF_OK'))
      command(wire.FileSystemPushMessage, UPLOAD)
      await replied()
      expect(sent).to.eql([['tx', 'okay', 'success']])
      const heartbeat = interval.getCalls().find(call => call.args[1] === 15000)!
      expect(beats).to.equal(2)
      heartbeat.args[0]()
      expect(beats).to.equal(3)
      sinon.assert.calledWith(clear, heartbeat.returnValue)
    })
  })

  describe('shell', function() {
    it('should log only the program name of a command', async function() {
      const commands = [
        ['input text secret', 'input']
      , ['  /system/bin/pm\tlist secret', '/system/bin/pm']
      , ['ls;echo secret', 'ls']
      , ['id', 'id']
      , ['TOKEN=secret curl', '...']
      , ['"secret" x', '...']
      , ['(echo secret)', '...']
      ]
      const lines: string[] = []
      const listener = ({message}: {message: string}) => lines.push(message)
      const shell = sinon.stub().rejects(new Error('no shell'))
      await start(shellPlugin, {shell}, router, push, {}, group)
      logger.on('entry', listener)
      try {
        for (const [text] of commands) {
          command(wire.ShellCommandMessage, {command: text, timeout: 1000})
        }
        await until(() => sent.length === commands.length)
      }
      finally {
        logger.removeListener('entry', listener)
      }
      expect(shell.args.map(([, text]) => text)).to.eql(commands.map(([text]) => text))
      expect(lines.filter(line => line.startsWith('Running')))
        .to.eql(commands.map(([, name]) => `Running shell command "${name}"`))
      expect(lines.filter(line => line.startsWith('Shell command'))).to.have.length(commands.length)
      expect(lines.join('\n')).to.not.include('secret')
    })

    it('should give up when the command does not start within 10 seconds', async function() {
      const time = fakeTime()
      await start(shellPlugin, {shell: never}, router, push, {}, group)
      command(wire.ShellCommandMessage, {command: 'id', timeout: 1000})
      await time.tickAsync(9999)
      expect(sent).to.eql([])
      await time.tickAsync(1)
      expect(sent).to.eql([['tx', 'fail', 'operation timed out']])
    })

    it('should stop a command nobody keeps alive', async function() {
      const time = fakeTime()
      const stream = Object.assign(new PassThrough(), {})
      const end = sinon.spy(stream, 'end')
      const sub = {subscribe: sinon.spy(), unsubscribe: sinon.spy()}
      await start(shellPlugin, {shell: async() => stream}, router, push, sub, group)
      command(wire.ShellCommandMessage, {command: 'top', timeout: 1000})
      await until(() => sub.subscribe.called)

      await time.tickAsync(900)
      command(wire.ShellKeepAliveMessage, {timeout: 2000})
      await time.tickAsync(1999)
      expect(end.called).to.equal(false)
      await time.tickAsync(1)
      expect(end.callCount).to.equal(1)
      await replied()
      expect(sent).to.eql([['tx', 'okay', null]])
      await until(() => sub.unsubscribe.called)
      const {$code} = wire.ShellKeepAliveMessage
      expect((router as unknown as EventEmitter).listenerCount(String($code))).to.equal(0)
    })
  })

  describe('install', function() {
    // Everything before this step works, and this one never ends
    ([['installRemote', 300000], ['uninstall', 15000], ['startActivity', 30000]] as const)
      .forEach(function([step, ms]) {
        it('should give up when ' + step + ' never ends', async function() {
          const adb = {
            installRemote: sinon.stub().resolves(true)
          , uninstall: sinon.stub().resolves(true)
          , startActivity: sinon.stub().resolves(true)
          , shell: sinon.stub().resolves(null)
          , util: {readAll: async() => Buffer.alloc(0)}
          , client: {getDevice: () => ({shell: async() => (async function*() {
              yield Buffer.from('No command')
            })()})}
          }
          if (step === 'uninstall') {
            adb.installRemote.onFirstCall().rejects(
              Object.assign(new Error('older'), {code: 'INSTALL_FAILED_VERSION_DOWNGRADE'}))
          }
          adb[step].callsFake(never)
          const plugin = await withStoragePush('install', async({target}) => target)

          const time = fakeTime()
          await start(plugin, adb, router, push, group)
          command(wire.InstallMessage, {href: '/a.apk', launch: true, manifest: JSON.stringify({
            package: 'app', application: {launcherActivities: [{name: '.Main'}]}
          })})
          await until(() => adb[step].called)
          await turn()
          await time.tickAsync(ms - 1)
          expect(sent).to.eql([])
          await time.tickAsync(1)
          await replied()
          expect(sent).to.eql([['tx', 'fail', 'INSTALL_ERROR_TIMEOUT']])
          await turn()
          // Installing removes the APK, so there is nothing left to remove after it worked
          expect(adb.shell.called).to.equal(step !== 'startActivity')
        })
      })

    it('should report whether an app was uninstalled', async function() {
      const adb = {uninstall: sinon.stub().resolves(true)}
      await start(installPlugin, adb, router, push, group)
      command(wire.UninstallMessage, {packageName: 'app'})
      await replied()
      adb.uninstall.rejects(new Error('offline'))
      command(wire.UninstallMessage, {packageName: 'app'})
      await until(() => sent.length === 2)
      expect(sent).to.eql([['tx', 'okay', 'success'], ['tx', 'fail', 'fail']])
    })
  })

  describe('connect', function() {
    const KEY = {fingerprint: 'fp', comment: 'alice@host'}
    let auth: (key: typeof KEY) => Promise<void>, server: any, known: (typeof KEY)[]

    beforeEach(async function() {
      known = []
      server = Object.assign(new EventEmitter(), {
        listen: sinon.spy(() => setImmediate(() => server.emit('listening')))
      , close: sinon.spy(), end: sinon.spy()
      })
      const adb = {
        createTcpUsbBridge(
          serial: string, options: {auth: typeof auth, knownPublicKeys: (typeof KEY)[]}
        ) {
          auth = options.auth
          known = options.knownPublicKeys
          return server
        }
      , util: {parsePublicKey: async(key: string) => {
          if (key === 'bad') {
            throw new Error('bad key')
          }
          return {fingerprint: key}
        }}
      }
      await start(connectPlugin, adb, router, push, group, {channel: 'solo'}, () => 'phone:7401')
    })

    async function connected(message: object = {}) {
      command(wire.ConnectStartMessage, message)
      await until(() => sent.length === 2)
      expect(sent[0]).to.eql(['tx', 'okay', 'phone:7401'])
      expect(sent[1]![1]).to.equal('ConnectStartedMessage')
      sent = []
    }

    it('should start without an owner, and despite a broken key', async function() {
      await connected({email: 'alice@example.com', adbPublicKeys: ['bad', 'good']})
      group.get.rejects(new grouputil.NoGroupError())
      await connected({email: 'alice@example.com', adbPublicKeys: ['good']})
    })

    it('should not let in the keys of somebody who does not have the device', async function() {
      await connected({email: 'bob@example.com', adbPublicKeys: ['good']})
      expect(known).to.eql([])
      await connected({email: 'alice@example.com', adbPublicKeys: ['good']})
      expect(known).to.eql([{fingerprint: 'good'}])
    })

    // Whatever kind of promise the owner comes from, and wherever in the start they leave
    ;[0, 1, 2, 3].forEach(function(turns) {
      it('should not run for an owner who leaves ' + turns + ' turns into the start',
        async function() {
          const owner = {email: 'alice@example.com', group: 'alice-group'}
          group.get.callsFake(() => Promise.resolve(owner))
          command(wire.ConnectStartMessage, {email: owner.email, adbPublicKeys: ['good']})
          for (let i = 0; i < turns; i++) {
            await turn()
          }
          group.emit('leave')
          await replied()
          await turn()
          expect(known).to.eql([])
          const running = server.listen.called && !server.close.called
          expect(running).to.equal(false)
        })
    })

    it('should say whose connection started and stopped', async function() {
      const reports: unknown[] = []
      const send = push.send
      sinon.stub(push, 'send').callsFake((packet: [string, Buffer]) => {
        const {type, message} = wire.Envelope.decode(packet[1])
        if (type === wire.ConnectStartedMessage.$code) {
          reports.push(['started', wire.ConnectStartedMessage.decode(message).reservationId])
        }
        if (type === wire.ConnectStoppedMessage.$code) {
          reports.push(['stopped', wire.ConnectStoppedMessage.decode(message).reservationId])
        }
        return send(packet)
      })
      const owned = (reservationId: string | null) => group.get.resolves(
        {email: 'alice@example.com', group: 'alice-group', reservationId})
      owned('a')
      command(wire.ConnectStartMessage)
      // The next owner has it by the time it runs
      owned('b')
      await until(() => reports.length === 1)
      owned('b')
      command(wire.ConnectStopMessage)
      owned('c')
      await until(() => reports.length === 2)
      group.get.rejects(new grouputil.NoGroupError())
      command(wire.ConnectStartMessage)
      await until(() => reports.length === 3)
      expect(reports).to.eql([['started', 'a'], ['stopped', 'b'], ['started', '']])
    })

    it('should only do what is asked for the reservation that has the device', async function() {
      const owned = (reservationId: string) => group.get.resolves(
        {email: 'alice@example.com', group: 'alice-group', reservationId})
      const ask = async(type: {$code: number}, reservationId?: string) => {
        sent = []
        command(type, {reservationId})
        await replied()
        await turn()
        return sent[0]!.slice(1)
      }
      const refused = ['fail', 'The device was released']
      const {ConnectStartMessage: START, ConnectStopMessage: STOP} = wire
      owned('b')
      expect(await ask(START, 'a')).to.eql(refused)
      expect(server.listen.called).to.equal(false)
      expect(await ask(START, 'b')).to.eql(['okay', 'phone:7401'])
      expect(await ask(STOP, 'a')).to.eql(refused)
      expect(server.close.called).to.equal(false)
      // Older units, and administrators, do not name one
      expect((await ask(STOP))[0]).to.equal('okay')
      expect((await ask(START))[0]).to.equal('okay')

      group.emit('leaving')
      const {callCount} = server.listen
      expect(await ask(START, 'b')).to.eql(refused)
      expect(await ask(START)).to.eql(refused)
      expect(server.listen.callCount).to.equal(callCount)
      group.emit('leave')
      group.get.rejects(new grouputil.NoGroupError())
      expect(await ask(STOP, 'b')).to.eql(refused)
      expect((await ask(START))[0]).to.equal('okay')
    })

    it('should start and stop in the order it was asked to', async function() {
      server.listen = sinon.spy(() => setImmediate(() => server.emit('listening')))
      const START = wire.ConnectStartMessage
      const STOP = wire.ConnectStopMessage
      const ask = async(...types: (typeof START | typeof STOP)[]) => {
        sent = []
        types.forEach(type => command(type, {}))
        await until(() => sent.length === types.length * 2)
        expect(sent.map(([, kind]) => kind).filter(kind => kind !== 'okay')).to.eql(
          types.map(type => type === START ? 'ConnectStartedMessage' : 'ConnectStoppedMessage'))
        return [server.listen.callCount, server.close.callCount]
      }
      expect(await ask(START, STOP)).to.eql([1, 1])
      expect(await ask(STOP, START)).to.eql([2, 1])
      expect(await ask(STOP, START, STOP)).to.eql([3, 3])
      // What waits when the owner leaves is not for the next one
      sent = []
      command(START, {})
      command(START, {})
      group.emit('leave')
      await until(() => sent.length === 2)
      expect(sent.map(([, kind]) => kind)).to.eql(['fail', 'fail'])
      expect(server.listen.callCount).to.equal(3)
    })

    it('should close the bridge and forget the keys when it stops', async function() {
      await connected({email: 'alice@example.com', adbPublicKeys: ['good']})
      const joined = auth(KEY)
      group.emit('autojoin', 'fp', true)
      await joined
      // The key that was let in needs no second round trip
      expect(known.map(({fingerprint}) => fingerprint)).to.eql(['good', 'fp'])
      sent = []
      command(wire.ConnectStopMessage)
      await until(() => sent.length === 2)
      expect(sent.map(([, kind]) => kind)).to.eql(['okay', 'ConnectStoppedMessage'])
      expect(known).to.eql([])
      expect(server.close.callCount).to.equal(1)
      sent = []
      await connected()
      expect(server.listen.callCount).to.equal(2)
    })

    it('should replace the keys when it starts again', async function() {
      await connected({email: 'alice@example.com', adbPublicKeys: ['old']})
      await connected({email: 'alice@example.com', adbPublicKeys: ['new']})
      expect(known).to.eql([{fingerprint: 'new'}])
    })

    it('should report why it could not start', async function() {
      group.get.rejects(new Error('broken'))
      command(wire.ConnectStartMessage)
      await replied()
      expect(sent).to.eql([['tx', 'fail', 'broken']])
    })

    it('should give up on a key nobody accepts after two minutes', async function() {
      await connected()
      const joinListeners = group.listenerCount('join')
      const time = fakeTime()
      let err: Error | null = null
      const waiting = auth(KEY).catch(reason => {
        err = reason
      })
      await time.tickAsync(119999)
      expect(err).to.equal(null)
      expect(group.listenerCount('autojoin')).to.equal(1)
      await time.tickAsync(1)
      await waiting
      expect(err!.name).to.equal('TimeoutError')
      expect(group.listenerCount('autojoin')).to.equal(0)
      expect(group.listenerCount('join')).to.equal(joinListeners)
    })

    it('should ask for the owner of a key, whether or not somebody has the device'
    , async function() {
      await connected()
      const owners = () => sent.map(([, , message]) =>
        wire.JoinGroupByAdbFingerprintMessage.decode(message as Uint8Array).currentGroup)
      const first = auth(KEY)
      await until(() => sent.length === 1)
      group.get.rejects(new grouputil.NoGroupError())
      const second = auth(KEY)
      await until(() => sent.length === 2)
      expect(owners()[0]).to.equal('alice-group')
      expect(owners()[1] || null).to.equal(null)
      group.emit('autojoin', 'fp', true)
      await Promise.all([first, second])
    })

    it('should survive when it cannot ask, or stop after the owner left', async function() {
      await connected()
      expect(await unhandledRejections(async function() {
        group.get.rejects(new Error('broken'))
        const waiting = auth(KEY)
        await turn()
        await turn()
        group.emit('autojoin', 'fp', true)
        await waiting
        server.close = sinon.stub().throws(new Error('not running'))
        group.emit('leave')
      })).to.eql([])
    })
  })

  describe('forward', function() {
    let service: PassThrough, opened: PassThrough[], openLocal: sinon.SinonStub
    const adb = () => ({shell: async() => service, openLocal})

    beforeEach(function() {
      service = new PassThrough()
      opened = []
      openLocal = sinon.stub().callsFake(async function() {
        const conn = new PassThrough()
        sinon.spy(conn, 'write')
        opened.push(conn)
        return conn
      })
    })

    const startForward = () => start(forwardPlugin, adb(), router, push, {bin: 'minirev'}, group)

    it('should keep trying while the service starts', async function() {
      openLocal.onCall(0).rejects(new Error('closed'))
      openLocal.onCall(1).rejects(new Error('closed'))
      await startForward()
      expect(openLocal.callCount).to.equal(3)
      expect(opened[0]!.writableEnded).to.equal(true)
    })

    it('should fail when the service does not start or answer within 10 seconds'
    , async function() {
      const time = fakeTime()
      for (const hung of ['shell', 'openLocal']) {
        const device = {...adb(), [hung]: sinon.stub().callsFake(never)}
        let err: Error | null = null
        start(forwardPlugin, device, router, push, {bin: 'minirev'}, group).catch(reason => {
          err = reason
        })
        await until(() => (device[hung as 'openLocal'] as sinon.SinonStub).called)
        await time.tickAsync(9999)
        expect(err).to.equal(null)
        await time.tickAsync(1)
        expect(err!.name).to.equal('TimeoutError')
      }
    })

    it('should fail at once on another error', async function() {
      openLocal.rejects(new Error('offline'))
      const err = await startForward().then(() => null, (reason: Error) => reason)
      expect(err!.message).to.equal('offline')
      expect(openLocal.callCount).to.equal(1)
    })

    it('should fail after five tries', async function() {
      this.timeout(5000)
      openLocal.rejects(new Error('closed'))
      const started = Date.now()
      const err = await startForward().then(() => null, (reason: Error) => reason)
      expect(err!.message).to.equal('closed')
      expect(openLocal.callCount).to.equal(5)
      expect(Date.now() - started).to.be.within(1450, 3000)
    })

    it('should create a forward, and remove it', async function() {
      await startForward()
      const forward = {id: 'a', devicePort: 8080, targetHost: '127.0.0.1', targetPort: 80}
      command(wire.ForwardCreateMessage, forward)
      await replied()
      sinon.assert.calledOnceWithExactly(
        opened[1]!.write as sinon.SinonSpy, Buffer.from([0, 0, 0x90, 0x1f]))
      command(wire.ForwardRemoveMessage, {id: 'a'})
      await until(() => sent.filter(([channel]) => channel === 'tx').length === 2)
      expect(sent.slice(0, 2)).to.eql([['tx', 'okay', 'success'], ['tx', 'okay', 'success']])
      expect(opened[1]!.writableEnded).to.equal(true)
    })

    it('should report a forward that fails, without trying again', async function() {
      await startForward()
      openLocal.rejects(new Error('closed'))
      command(wire.ForwardCreateMessage
      , {id: 'a', devicePort: 8080, targetHost: '127.0.0.1', targetPort: 80})
      await replied()
      expect(sent).to.eql([['tx', 'fail', 'fail_forward']])
      expect(openLocal.callCount).to.equal(2)
    })

    it('should not create or test a forward once the release has begun', async function() {
      await startForward()
      const connect = sinon.spy(net, 'connect')
      group.emit('leaving')
      const forward = {id: 'a', devicePort: 8080, targetHost: '127.0.0.1', targetPort: 80}
      command(wire.ForwardCreateMessage, forward)
      command(wire.ForwardTestMessage, forward)
      await until(() => sent.length === 2)
      expect(sent.map(([, , data]) => data)).to.have.members(['fail_forward', 'fail_connect'])
      expect(openLocal.callCount).to.equal(1)
      expect(connect.called).to.equal(false)
    })

    it('should close a forward that opens after the release has begun', async function() {
      await startForward()
      const late = new PassThrough()
      sinon.spy(late, 'write')
      let open!: (conn: PassThrough) => void
      openLocal.returns(new Promise(resolve => {
        open = resolve
      }))
      command(wire.ForwardCreateMessage
      , {id: 'a', devicePort: 8080, targetHost: '127.0.0.1', targetPort: 80})
      await until(() => openLocal.callCount === 2)
      group.emit('leaving')
      group.emit('leave')
      group.emit('join')
      open(late)
      await replied()
      expect(sent).to.eql([['tx', 'fail', 'fail_forward']])
      expect(late.destroyed).to.equal(true)
      expect((late.write as sinon.SinonSpy).called).to.equal(false)
    })

    it('should survive a target that resets the connection', async function() {
      await startForward()
      const target = new net.Socket()
      sinon.stub(net, 'connect').returns(target)
      command(wire.ForwardTestMessage, {targetHost: '127.0.0.1', targetPort: 80})
      target.emit('connect')
      await replied()
      expect(() => target.emit('error', new Error('read ECONNRESET'))).to.not.throw()
      expect(sent).to.eql([['tx', 'okay', 'success']])
    })

    it('should test whether the target can be reached', async function() {
      await startForward()
      const server = net.createServer(conn => conn.on('error', () => {}).end())
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const {port} = server.address() as net.AddressInfo
      command(wire.ForwardTestMessage, {targetHost: '127.0.0.1', targetPort: port})
      await replied()
      server.close()
      await once(server, 'close')
      expect(await unhandledRejections(async function() {
        command(wire.ForwardTestMessage, {targetHost: '127.0.0.1', targetPort: port})
        await until(() => sent.length === 2)
        command(wire.ForwardTestMessage, {targetHost: '127.0.0.1', targetPort: 70000})
        await until(() => sent.length === 3)
      })).to.eql([])
      expect(sent).to.eql([
        ['tx', 'okay', 'success'], ['tx', 'fail', 'fail_connect'], ['tx', 'fail', 'fail_connect']
      ])
    })
  })
})
