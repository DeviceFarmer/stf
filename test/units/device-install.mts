import EventEmitter from 'node:events'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import {Readable} from 'node:stream'

import {expect} from 'chai'
import sinon from 'sinon'

import installSyrup from '../../lib/units/device/plugins/install.js'
import {withTimeout} from '../../lib/util/timeout.js'
import wire from '../../lib/wire/index.js'
import createRouter from '../../lib/wire/router.js'

type TransactionDone = ReturnType<typeof wire.TransactionDoneMessage.decode>

// Each install pushes to a path of its own.
var APK = /^\/data\/local\/tmp\/_app-[0-9a-f-]+\.apk$/

interface FakeDeviceOptions {
  // One entry per installRemote() call: an error code to fail with, or null to succeed.
  installErrors: Array<string | null>
  // Whether an older copy of the package is installed to begin with.
  installed?: boolean
  // What adbkit's uninstall() rejects with, if it does.
  uninstallError?: Error | null
  // Milliseconds before the transfer starts reading the source, like adbkit does once
  // its sync connection is open. Defaults to reading at once.
  readerDelay?: number
  // Whether the transfer emits 'end'. adbkit's never does on Node >= 16, so the plugin
  // must not depend on it.
  emitEnd?: boolean
}

// Mimics the adbkit calls the plugin makes against a device that keeps pushed files in
// `files`. Like adbkit's installRemote(), installing removes the APK from the device whether
// the install succeeds or fails, so installing again needs another push.
function createFakeDevice(bytes: Buffer, options: FakeDeviceOptions) {
  var files = new Map<string, Buffer>()
  var calls: string[] = []
  var transfers: Array<
    EventEmitter & {cancel: sinon.SinonSpy, stats: {bytesTransferred: number}}
  > = []
  var installs = 0
  var received = 0
  var state = {installed: Boolean(options.installed)}
  // Paths the plugin removed with `rm -f` itself.
  var removed: string[] = []
  var removing: Array<() => void> = []

  const query = sinon.stub()
  var adb = {
    client: {getDevice: sinon.stub().returns({shell: query})}
  , startActivity: sinon.stub().callsFake(() => Promise.resolve(true))
  , push: sinon.stub().callsFake(function(
      serial: string
    , source: Readable
    , destination: string
    ) {
      expect(serial).to.equal('test-device')
      calls.push('push ' + destination)
      var transfer = Object.assign(new EventEmitter(), {
        cancel: sinon.spy()
      , stats: {bytesTransferred: 0}
      })
      transfers.push(transfer)
      var chunks: Buffer[] = []
      function read() {
        source.on('data', function(chunk: Buffer) {
          chunks.push(chunk)
          received += chunk.length
        })
        source.on('end', function() {
          var data = Buffer.concat(chunks)
          files.set(destination, data)
          transfer.stats.bytesTransferred = data.length
          transfer.emit('progress', transfer.stats)
          if (options.emitEnd !== false) {
            transfer.emit('end')
          }
        })
        source.on('error', function(err: Error) {
          transfer.emit('error', err)
        })
      }
      if (options.readerDelay) {
        setTimeout(read, options.readerDelay)
      }
      else {
        read()
      }
      return Promise.resolve(transfer)
    })
  , stat: sinon.stub().callsFake(function(serial: string, path: string) {
      var data = files.get(path)
      return data ?
        Promise.resolve({size: data.length}) :
        Promise.reject(new Error('No such file: ' + path))
    })
  , installRemote: sinon.stub().callsFake(function(serial: string, apk: string) {
      calls.push('install ' + apk)
      var data = files.get(apk)
      files.delete(apk)
      if (!data) {
        return Promise.reject({code: 'INSTALL_EXCEPTION', message: 'Can\'t open file: ' + apk})
      }
      expect(data).to.deep.equal(bytes)
      var code = options.installErrors[installs++]
      if (code) {
        return Promise.reject({code: code})
      }
      state.installed = true
      return Promise.resolve(true)
    })
  , uninstall: sinon.stub().callsFake(function(serial: string, pkg: string) {
      calls.push('uninstall ' + pkg)
      if (options.uninstallError) {
        return Promise.reject(options.uninstallError)
      }
      state.installed = false
      return Promise.resolve(true)
    })
  , shell: sinon.stub().callsFake(function(serial: string, command: string[]) {
      expect(command.slice(0, 2)).to.deep.equal(['rm', '-f'])
      removed.push(command[2]!)
      files.delete(command[2]!)
      removing.splice(0).forEach(function(resolve) {
        resolve()
      })
      return Promise.resolve(null)
    })
  , util: {
      readAll: function() {
        return Promise.resolve(Buffer.alloc(0))
      }
    }
  }

  return {
    adb, query, calls, files, state, transfers, removed
  , received: function() {
      return received
    }
    // Resolves once the plugin has removed a file from the device.
  , removal: function() {
      return removed.length ?
        Promise.resolve() :
        new Promise<void>(function(resolve) {
          removing.push(resolve)
        })
    }
  }
}

describe('device APK transfer', function() {
  var server: http.Server, origin: string
  var bytes = Buffer.from([80, 75, 3, 4, 0, 255, 42])
  // HTTP status for each storage request in a test, 200 once they run out.
  var statuses: number[] = []
  // Like S3 behind a proxy: the body is chunked and has no Content-Length.
  var omitContentLength = false
  // Responses that never end, to destroy once the test is over.
  var hanging: http.ServerResponse[] = []
  var hangAfterFirstByte = false
  // What the server does instead of answering normally.
  var misbehave: 'empty' | 'cut' | null = null

  before(function(done) {
    server = http.createServer(function(req, res) {
      var status = statuses.shift() || 200
      var body = status === 200 ? bytes : Buffer.from('Not Found')
      res.statusCode = status
      if (misbehave === 'empty') {
        res.setHeader('Content-Length', 0)
        res.end()
        return
      }
      if (misbehave === 'cut') {
        // Promises the whole APK, sends the first bytes and drops the connection.
        res.setHeader('Content-Length', bytes.length)
        res.write(bytes.subarray(0, 3))
        setTimeout(function() {
          res.destroy()
        }, 20)
        return
      }
      if (hangAfterFirstByte) {
        res.setHeader('Content-Length', bytes.length)
        res.write(bytes.subarray(0, 1))
        hanging.push(res)
        return
      }
      if (omitContentLength) {
        // end(body) alone would make Node add the header; writing first keeps it chunked.
        res.write(body)
        res.end()
        return
      }
      res.setHeader('Content-Length', body.length)
      res.end(body)
    })
    server.listen(0, '127.0.0.1', function() {
      origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/'
      done()
    })
  })

  beforeEach(function() {
    statuses = []
    omitContentLength = false
    hangAfterFirstByte = false
    misbehave = null
  })

  afterEach(function() {
    hanging.splice(0).forEach(function(res) {
      res.destroy()
    })
  })

  after(function(done) {
    server.close(done)
  })

  function install(
    adb: ReturnType<typeof createFakeDevice>['adb']
  , {timeout = 1500, launch = false, application}: {
      timeout?: number
      launch?: boolean
      application?: object
    } = {}
  ) {
    var router = createRouter()
    var progress: string[] = []
    var result = new Promise<TransactionDone>(function(resolve) {
      installSyrup.invoke({serial: 'test-device', storageUrl: origin}, adb, router, {
        send: function(parts: Buffer[]) {
          var envelope = wire.Envelope.decode(parts[1]!)
          if (envelope.type === wire.TransactionProgressMessage.$code) {
            progress.push(wire.TransactionProgressMessage.decode(envelope.message).data!)
          }
          if (envelope.type === wire.TransactionDoneMessage.$code) {
            resolve(wire.TransactionDoneMessage.decode(envelope.message))
          }
        }
      }, new EventEmitter())
    })

    router.emit(wire.InstallMessage.$code, 'test-channel', {
      href: '/sample.apk'
    , manifest: JSON.stringify({package: 'test.apk', application})
    , launch
    })

    return (timeout ? withTimeout(result, timeout) : result).then(function(response) {
      return {response, progress}
    })
  }

  // Sends several installs to one device at once, like two APKs dropped on the UI together.
  function installConcurrently(adb: ReturnType<typeof createFakeDevice>['adb'], count: number) {
    var router = createRouter()
    var responses = new Map<string, TransactionDone>()
    var result = new Promise<Map<string, TransactionDone>>(function(resolve) {
      installSyrup.invoke({serial: 'test-device', storageUrl: origin}, adb, router, {
        send: function(parts: Buffer[]) {
          var envelope = wire.Envelope.decode(parts[1]!)
          if (envelope.type === wire.TransactionDoneMessage.$code) {
            responses.set(String(parts[0]), wire.TransactionDoneMessage.decode(envelope.message))
            if (responses.size === count) {
              resolve(responses)
            }
          }
        }
      }, new EventEmitter())
    })

    for (var i = 0; i < count; ++i) {
      router.emit(wire.InstallMessage.$code, 'test-channel-' + i, {
        href: '/sample.apk'
      , manifest: JSON.stringify({package: 'test.apk'})
      , launch: false
      })
    }

    return withTimeout(result, 1500)
  }

  describe('APK auto-launch', function() {
    const icons = {
      launcherActivities: [
        {name: '.Alternate', enabled: false}
      , {name: 'test.apk.Default', enabled: true}
      ]
    }

    function withLaunchers(output: string, installError: string | null = null) {
      const device = createFakeDevice(bytes, {installErrors: [installError]})
      device.query.resolves(Readable.from([Buffer.from(output)]))
      return device
    }

    for (const active of ['.Default', '.Alternate']) {
      it('launches the active icon ' + active + ' after installation', async function() {
        const {adb, query} = withLaunchers('test.apk/' + active + '\r\n')
        const {response, progress} = await install(adb, {launch: true, application: icons})
        expect(response.data).to.equal('INSTALL_SUCCEEDED')
        expect(progress).to.include('launching_app')
        sinon.assert.callOrder(adb.installRemote, query, adb.startActivity)
        sinon.assert.calledOnceWithExactly(adb.client.getDevice, 'test-device')
        sinon.assert.calledOnceWithExactly(query, [
          'cmd', 'package', 'query-activities', '--components'
        , '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER'
        , '-p', 'test.apk'
        ], {signal: sinon.match.instanceOf(AbortSignal)})
        sinon.assert.calledOnceWithExactly(adb.startActivity, 'test-device', {
          component: 'test.apk/' + active
        , action: 'android.intent.action.MAIN'
        , category: ['android.intent.category.LAUNCHER']
        , flags: 0x10200000
        })
      })
    }

    it('honors an enabled override even if all icons default to disabled', async function() {
      const {adb} = withLaunchers('test.apk/.Alternate')
      const application = {launcherActivities: [{name: '.Alternate', enabled: false}]}
      const {response} = await install(adb, {launch: true, application})
      expect(response.data).to.equal('INSTALL_SUCCEEDED')
      expect(adb.startActivity.firstCall.args[1].component).to.equal('test.apk/.Alternate')
    })

    it('keeps manifest order among active launchers, even with resource flags', async function() {
      const {adb} = withLaunchers('test.apk/.Last\ntest.apk/test.apk.Main\n')
      const application = {launcherActivities: [
        {name: '.Inactive'}
      , {name: 'Main', enabled: 'resourceId:0x7f010001'}
      , {name: '.Last', enabled: true}
      ]}
      const {response} = await install(adb, {launch: true, application})
      expect(response.data).to.equal('INSTALL_SUCCEEDED')
      expect(adb.startActivity.firstCall.args[1].component).to.equal('test.apk/.Main')
    })

    for (const output of ['No activities found', 'other.app/.Default', 'test.apk/.Undeclared']) {
      it('skips auto-launch for ' + output, async function() {
        const {adb} = withLaunchers(output)
        const {response, progress} = await install(adb, {launch: true, application: icons})
        expect(response.data).to.equal('INSTALL_SUCCEEDED')
        expect(progress).not.to.include('launching_app')
        sinon.assert.notCalled(adb.startActivity)
      })
    }

    it('uses the first eligible manifest entry when the command is unavailable', async function() {
      const {adb} = withLaunchers('/system/bin/sh: cmd: not found\r\n')
      const application = {launcherActivities: [
        {name: '.Disabled', enabled: false}
      , {name: 'Main'}
      , {name: '.Other', enabled: true}
      ]}
      const {response} = await install(adb, {launch: true, application})
      expect(response.data).to.equal('INSTALL_SUCCEEDED')
      expect(adb.startActivity.firstCall.args[1].component).to.equal('test.apk/.Main')
    })

    for (const launcher of [{name: 'Main'}, {name: '.Alternate', enabled: false}]) {
      it('skips auto-launch of ' + launcher.name + ' if the query fails', async function() {
        const {adb, query} = withLaunchers('')
        query.rejects(new Error('query timed out'))
        const application = {launcherActivities: [launcher]}
        const {response, progress} = await install(adb, {launch: true, application})
        expect(response.data).to.equal('INSTALL_SUCCEEDED')
        expect(progress).not.to.include('launching_app')
        sinon.assert.calledOnce(query)
        sinon.assert.notCalled(adb.startActivity)
      })
    }

    it('skips lookup without a launch request, application or launchers', async function() {
      const {adb, query} = withLaunchers('test.apk/.Default')
      for (const options of [
        {launch: false, application: icons}
      , {launch: true}
      , {launch: true, application: {}}
      , {launch: true, application: {launcherActivities: []}}
      ]) {
        const {response} = await install(adb, options)
        expect(response.data).to.equal('INSTALL_SUCCEEDED')
      }
      sinon.assert.notCalled(query)
      sinon.assert.notCalled(adb.startActivity)
    })

    it('does not query or launch when installation fails', async function() {
      const {adb, query} = withLaunchers('test.apk/.Default', 'INSTALL_FAILED_INVALID_APK')
      const {response} = await install(adb, {launch: true, application: icons})
      expect(response.data).to.equal('INSTALL_FAILED_INVALID_APK')
      sinon.assert.notCalled(query)
      sinon.assert.notCalled(adb.startActivity)
    })

    it('does not retry a failed start with a different launcher', async function() {
      const {adb} = withLaunchers('test.apk/.Alternate')
      adb.startActivity.callsFake(() => Promise.reject(new Error('launch failed')))
      const {response} = await install(adb, {launch: true, application: icons})
      expect(response.data).to.equal('INSTALL_ERROR_UNKNOWN')
      sinon.assert.calledOnce(adb.startActivity)
    })
  })

  // Drops the device path so call lists stay readable.
  function steps(calls: string[]) {
    return calls.map(function(call) {
      return call.replace(/ \/data\/local\/tmp\/_app-[^ ]+\.apk$/, '')
    })
  }

  [null, 'INSTALL_FAILED_INVALID_APK'].forEach(function(errorCode) {
    it('should stream the APK and report ' + (errorCode || 'success'), async function() {
      var device = createFakeDevice(bytes, {installErrors: [errorCode]})

      var {response} = await install(device.adb)
      expect(steps(device.calls)).to.deep.equal(['push', 'install'])
      var target = device.adb.push.firstCall.args[2]
      expect(target).to.match(APK)
      expect(device.adb.installRemote.calledOnceWithExactly('test-device', target)).to.equal(true)
      expect(device.files.size).to.equal(0)
      expect(response.success).to.equal(!errorCode)
      expect(response.data).to.equal(errorCode || 'INSTALL_SUCCEEDED')
    })
  })

  // The whole body is in the first packet, so the download is over before adbkit has
  // opened its connection and starts reading.
  it('should push an APK that finished downloading before the transfer began reading',
    async function() {
      var device = createFakeDevice(bytes, {
        installErrors: [null]
      , readerDelay: 50
      , emitEnd: false
      })

      var {response} = await install(device.adb)
      expect(steps(device.calls)).to.deep.equal(['push', 'install'])
      expect(response.success).to.equal(true)
    })

  it('should push concurrent installs to distinct paths', async function() {
    var device = createFakeDevice(bytes, {installErrors: [null, null], readerDelay: 20})

    var responses = await installConcurrently(device.adb, 2)
    var pushed = device.adb.push.getCalls().map(function(call) {
      return call.args[2]
    })
    var installed = device.adb.installRemote.getCalls().map(function(call) {
      return call.args[1]
    })
    expect(pushed).to.have.length(2)
    expect(pushed[0]).to.match(APK)
    expect(pushed[1]).to.match(APK)
    expect(pushed[0]).to.not.equal(pushed[1])
    expect(installed).to.have.members(pushed)
    expect(device.files.size).to.equal(0)
    responses.forEach(function(response) {
      expect(response.success).to.equal(true)
      expect(response.data).to.equal('INSTALL_SUCCEEDED')
    })
  })

  it('should install when storage sends no Content-Length', async function() {
    omitContentLength = true
    var device = createFakeDevice(bytes, {installErrors: [null], emitEnd: false})

    var {response} = await install(device.adb)
    expect(steps(device.calls)).to.deep.equal(['push', 'install'])
    expect(response.success).to.equal(true)
  })

  describe('when storage stops sending', function() {
    var clock: sinon.SinonFakeTimers

    beforeEach(function() {
      // Only the timers: the sockets keep running on the real event loop.
      clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    })

    afterEach(function() {
      clock.restore()
    })

    it('should give up with a timeout instead of waiting for ever', async function() {
      hangAfterFirstByte = true
      var device = createFakeDevice(bytes, {installErrors: [null], emitEnd: false})

      // No test timeout of its own: that would be a faked timer too.
      var result = install(device.adb, {timeout: 0})
      while (!hanging.length) {
        await new Promise(setImmediate)
      }
      // Let the first byte reach the plugin; the loop ends with the test's own timeout.
      while (device.received() === 0) {
        await new Promise(setImmediate)
      }
      var aborted = new Promise<void>(function(resolve) {
        hanging[0]!.on('close', function() {
          resolve()
        })
      })
      await clock.tickAsync(60000)

      var {response} = await result
      expect(steps(device.calls)).to.deep.equal(['push'])
      expect(device.transfers[0]!.cancel.called).to.equal(true)
      expect(response.success).to.equal(false)
      expect(response.data).to.equal('INSTALL_ERROR_TIMEOUT')
      await device.removal()
      expect(device.removed).to.deep.equal([device.adb.push.firstCall.args[2]])
      // The download is closed too, not left open to leak the socket.
      await aborted
    })

    it('should stop the download when adb never hands over the transfer', async function() {
      hangAfterFirstByte = true
      var device = createFakeDevice(bytes, {installErrors: [null]})
      var source: Readable | null = null
      device.adb.push.callsFake(function(serial: string, stream: Readable) {
        source = stream
        // adb never opens the sync session
        return new Promise(function() {})
      })

      var result = install(device.adb, {timeout: 0})
      while (!hanging.length) {
        await new Promise(setImmediate)
      }
      var aborted = new Promise<void>(function(resolve) {
        hanging[0]!.on('close', function() {
          resolve()
        })
      })
      await clock.tickAsync(10000)

      var {response} = await result
      expect(response.success).to.equal(false)
      // A push that starts late gets nothing to write.
      expect(source!.destroyed).to.equal(true)
      await aborted
      await device.removal()
      expect(device.removed).to.deep.equal([device.adb.push.firstCall.args[2]])
    })
  })

  ;(['empty', 'cut'] as const).forEach(function(kind) {
    it('should not install an APK from a ' + kind + ' download', async function() {
      misbehave = kind
      var device = createFakeDevice(bytes, {installErrors: [null], emitEnd: false})

      var {response} = await install(device.adb)
      expect(device.adb.installRemote.called).to.equal(false)
      expect(response.success).to.equal(false)
      expect(response.data).to.equal('INSTALL_ERROR_DOWNLOAD')
    })
  })

  it('should remove the APK when installRemote fails before reaching the device',
    async function() {
      var device = createFakeDevice(bytes, {installErrors: [null]})
      // adbkit only removes the file once it has a transport to the device.
      device.adb.installRemote.callsFake(function() {
        return Promise.reject(new Error('closed'))
      })

      var {response} = await install(device.adb)
      expect(response.success).to.equal(false)
      await device.removal()
      expect(device.removed).to.deep.equal([device.adb.push.firstCall.args[2]])
      expect(device.files.size).to.equal(0)
    })

  it('should not push an error page from storage as the APK', async function() {
    statuses = [404]
    var device = createFakeDevice(bytes, {installErrors: [null]})

    var {response} = await install(device.adb)
    expect(steps(device.calls)).to.deep.equal(['push'])
    expect(device.adb.installRemote.called).to.equal(false)
    expect(device.transfers[0]!.cancel.called).to.equal(true)
    expect(response.success).to.equal(false)
    expect(response.data).to.equal('INSTALL_ERROR_DOWNLOAD')
    // Whatever the push left on the device is removed.
    await device.removal()
    expect(device.removed).to.deep.equal([device.adb.push.firstCall.args[2]])
  })

  ;[
    'INSTALL_FAILED_UPDATE_INCOMPATIBLE'
  , 'INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES'
  , 'INSTALL_FAILED_VERSION_DOWNGRADE'
  ].forEach(function(errorCode) {
    it('should push the APK again, uninstall and install again on ' + errorCode, async function() {
      var device = createFakeDevice(bytes, {installErrors: [errorCode, null], installed: true})

      var {response, progress} = await install(device.adb)
      expect(steps(device.calls)).to.deep.equal([
        'push', 'install', 'push', 'uninstall test.apk', 'install'
      ])
      expect(device.files.size).to.equal(0)
      // The retry pushes to the same path as the first attempt.
      expect(device.adb.push.secondCall.args[2]).to.equal(device.adb.push.firstCall.args[2])
      expect(device.state.installed).to.equal(true)
      expect(response.success).to.equal(true)
      expect(response.data).to.equal('INSTALL_SUCCEEDED')
      // The second push must not send the progress back to pushing_app.
      var installing = progress.indexOf('installing_app')
      expect(installing).to.be.at.least(0)
      expect(progress.slice(installing)).to.not.include('pushing_app')
    })
  })

  it('should keep the old app when the second push fails', async function() {
    statuses = [200, 500]
    var device = createFakeDevice(bytes, {
      installErrors: ['INSTALL_FAILED_UPDATE_INCOMPATIBLE', null]
    , installed: true
    })

    var {response} = await install(device.adb)
    expect(steps(device.calls)).to.deep.equal(['push', 'install', 'push'])
    expect(device.adb.uninstall.called).to.equal(false)
    expect(device.state.installed).to.equal(true)
    expect(response.success).to.equal(false)
    expect(response.data).to.equal('INSTALL_ERROR_DOWNLOAD')
  })

  ;[
    {
      name: 'the retry install fails again'
    , retryError: 'INSTALL_FAILED_INVALID_APK'
    , uninstallError: null
    , data: 'INSTALL_FAILED_INVALID_APK'
    , calls: ['push', 'install', 'push', 'uninstall test.apk', 'install']
    }
  , {
      name: 'the retry install is refused for the same reason'
    , retryError: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE'
    , uninstallError: null
    , data: 'INSTALL_FAILED_UPDATE_INCOMPATIBLE'
    , calls: ['push', 'install', 'push', 'uninstall test.apk', 'install']
    }
  , {
      name: 'the uninstall fails'
    , retryError: null
      // The only uninstall failure adbkit rejects with; other failures resolve.
    , uninstallError: new Error(
        'test.apk could not be uninstalled [DELETE_FAILED_DEVICE_POLICY_MANAGER]')
    , data: 'INSTALL_ERROR_UNKNOWN'
    , calls: ['push', 'install', 'push', 'uninstall test.apk']
    }
  ].forEach(function(scenario) {
    it('should report failure when ' + scenario.name, async function() {
      var device = createFakeDevice(bytes, {
        installErrors: ['INSTALL_FAILED_UPDATE_INCOMPATIBLE', scenario.retryError]
      , installed: true
      , uninstallError: scenario.uninstallError
      })

      var {response} = await install(device.adb)
      expect(steps(device.calls)).to.deep.equal(scenario.calls)
      expect(response.success).to.equal(false)
      expect(response.data).to.equal(scenario.data)
      if (scenario.uninstallError) {
        // installRemote() never got the second copy, so the plugin removes it.
        await device.removal()
      }
      expect(device.files.size).to.equal(0)
    })
  })
})
