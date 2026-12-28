import crypto from 'node:crypto'
import {EventEmitter} from 'node:events'
import {createRequire} from 'node:module'
import {Readable} from 'node:stream'

import adbkit from '@devicefarmer/adbkit'
import syrup from '@devicefarmer/stf-syrup'
import {expect} from 'chai'
import sinon from 'sinon'

import type {DeviceOptions} from '../../lib/types/device.js'
import adbutil from '../../lib/util/adbutil.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

const required = createRequire(import.meta.url)(
  '@devicefarmer/stfservice-prebuilt/package.json').version
const EXECUTABLE = 0o100755
const failure = (promise: Promise<unknown>) => promise.then(() => null, (err: Error) => err)
const never = () => new Promise<never>(() => {})
const turn = () => new Promise(resolve => setImmediate(resolve))

async function until(condition: () => boolean) {
  for (let i = 0; i < 1000 && !condition(); i++) {
    await turn()
  }
  expect(condition()).to.equal(true)
}

describe('device resources', function() {
  let restore: (() => void)[], sdkLevel: number, transfers: EventEmitter[]
   , clock: sinon.SinonFakeTimers | null
  const steps: string[] = []
  const device = {
    shell: sinon.stub(), push: sinon.stub(), stat: sinon.stub()
  , install: sinon.stub(), uninstall: sinon.stub()
  }

  beforeEach(function() {
    clock = null
    sdkLevel = 34
    steps.length = 0
    transfers = []
    Object.values(device).forEach(stub => stub.reset())
    device.shell.callsFake(async function(command: string | string[]) {
      steps.push(String(command))
      return Readable.from([])
    })
    device.push.callsFake(async function(src: string, dest: string, mode: number) {
      steps.push('push ' + dest + ' ' + mode.toString(8))
      const transfer = Object.assign(new EventEmitter(), {cancel: sinon.spy()})
      transfers.push(transfer)
      transfer.on('newListener', event => {
        if (event === 'end') {
          setImmediate(() => transfer.emit('end'))
        }
      })
      return transfer
    })
    device.stat.callsFake(async function(dest: string) {
      steps.push('stat ' + dest)
      return {mode: EXECUTABLE}
    })
    device.install.callsFake(async() => steps.push('install'))
    device.uninstall.callsFake(async() => steps.push('uninstall'))
    sinon.stub(adbkit.Adb, 'createClient').returns({getDevice: () => device} as unknown as
      ReturnType<typeof adbkit.Adb.createClient>)

    const provide = (name: string, value: () => unknown) => mockModule(
      new URL('../../lib/units/device/support/' + name + '.js', import.meta.url)
    , {default: syrup.serial().define(value)})
    restore = [
      provide('adb', () => adbutil())
    , provide('properties', () => ({}))
    , provide('abi', () => ({primary: 'arm64-v8a', pie: true, all: ['arm64-v8a']}))
    , provide('sdk', () => ({level: sdkLevel, previewLevel: sdkLevel}))
    ]
  })

  afterEach(function() {
    restore.forEach(run => run())
    clock?.restore()
    sinon.restore()
  })

  async function load(name: string, options: object = {}) {
    const resource = (await importFresh(
      new URL('../../lib/units/device/resources/' + name + '.js', import.meta.url))).default
    return resource.consume({serial: 'phone', screenGrabber: 'auto', ...options} as unknown as
      DeviceOptions)
  }

  // Loads the resource while the given stub never answers
  async function timedOut(name: string, stub: sinon.SinonStub, ms: number) {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    let err: Error | null = null
    failure(load(name)).then(result => {
      err = result
    })
    await until(() => stub.called)
    await turn()
    await clock.tickAsync(ms - 1)
    expect(err).to.equal(null)
    await clock.tickAsync(1)
    return err as Error | null
  }

  ['minitouch', 'minirev'].forEach(function(name) {
    describe(name, function() {
      const first = '/data/local/tmp/' + name
      const second = '/data/data/com.android.shell/' + name

      it('should replace the file on the device, one step at a time', async function() {
        expect((await load(name)).bin).to.equal(first)
        expect(steps.filter(step => !step.startsWith('ps '))).to.eql([
          'rm,-f,' + first, 'push ' + first + ' 755', 'stat ' + first
        ])
        expect(steps[0]).to.match(/^ps /)
      })

      it('should use the other location when the first is not executable', async function() {
        device.stat.onFirstCall().resolves({mode: 0o100644})
        expect((await load(name)).bin).to.equal(second)
        expect(steps).to.include('push ' + second + ' 755')
      })

      it('should fail when no location is executable', async function() {
        device.stat.resolves({mode: 0o100644})
        expect((await failure(load(name)))!.message).to.match(/^Out of fallback locations/)
      })

      it('should wait for the transfer, and fail with it however often it fails', async function() {
        const transfer = Object.assign(new EventEmitter(), {cancel: sinon.spy()})
        device.push.resolves(transfer)
        expect(await unhandledRejections(async function() {
          const loaded = failure(load(name))
          await until(() => transfer.listenerCount('end') > 0)
          expect(device.stat.called).to.equal(false)
          transfer.emit('error', new Error('cable out'))
          transfer.emit('error', new Error('again'))
          expect((await loaded)!.message).to.equal('cable out')
        })).to.eql([])
      })

      it('should survive an error after the transfer', async function() {
        await load(name)
        expect(() => transfers[0]!.emit('error', new Error('late'))).to.not.throw()
      })
    })
  })

  ;['minitouch', 'minirev', 'minicap'].forEach(function(name) {
    it('should give up on ' + name + ' when the processes are not listed', async function() {
      device.shell.callsFake(never)
      expect((await timedOut(name, device.shell, 15000))!.name).to.equal('TimeoutError')
    })

    it('should stop ' + name + ' and remove its file before pushing it', async function() {
      device.shell.callsFake(async function(command: string | string[]) {
        const step = String(command).split(/[ ,]/)[0]!
        steps.push(step)
        const out = new Readable({read() {}})
        setTimeout(() => {
          steps.push(step + ' done')
          out.push(null)
        }, 5)
        return out
      })
      await load(name)
      const order = steps.map(step => step.split(' /')[0])
      // The processes are listed a second way when the first finds nothing
      expect(order).to.eql(['ps', 'ps done', 'ps', 'ps done', 'rm', 'rm done', 'push', 'stat'])
    })
  })

  describe('minitouch', function() {
    it('should run the file it installed', async function() {
      const minitouch = await load('minitouch')
      await minitouch.run()
      await minitouch.run('-h')
      expect(steps.slice(-2)).to.eql([
        'exec /data/local/tmp/minitouch', 'exec /data/local/tmp/minitouch -h'
      ])
    })

    it('should give up when the old file cannot be removed', async function() {
      const remove = sinon.stub().callsFake(never)
      device.shell.callsFake(async command =>
        Array.isArray(command) ? remove() : Readable.from([]))
      expect((await timedOut('minitouch', remove, 10000))!.name).to.equal('TimeoutError')
    })

    it('should give up when the push does not start', async function() {
      device.push.callsFake(never)
      expect((await timedOut('minitouch', device.push, 10000))!.name).to.equal('TimeoutError')
    })

    it('should give up when the removal of the old file does not end', async function() {
      const remove = sinon.stub().resolves(new Readable({read() {}}))
      device.shell.callsFake(async command =>
        Array.isArray(command) ? remove() : Readable.from([]))
      expect((await timedOut('minitouch', remove, 10000))!.name).to.equal('TimeoutError')
    })

    it('should give up and cancel the push when it does not end', async function() {
      const transfer = Object.assign(new EventEmitter(), {cancel: sinon.spy()})
      device.push.resolves(transfer)
      expect((await timedOut('minitouch', device.push, 60000))!.name).to.equal('TimeoutError')
      expect(transfer.cancel.callCount).to.equal(1)
      expect(() => transfer.emit('error', new Error('late'))).to.not.throw()
    })

    it('should give up when the file cannot be checked', async function() {
      device.stat.callsFake(never)
      expect((await timedOut('minitouch', device.stat, 5000))!.name).to.equal('TimeoutError')
    })
  })

  describe('minicap', function() {
    const pushed = () => steps.filter(step => step.startsWith('push ')).sort()

    it('should install only the apk where there is no native library', async function() {
      const minicap = await load('minicap')
      expect(minicap.grabber).to.equal('minicap-apk')
      expect(pushed()).to.eql(['push /data/local/tmp/minicap.apk 755'])
      await minicap.run('minicap-apk', '-i')
      expect(steps.at(-1)).to.equal('CLASSPATH=/data/local/tmp/minicap.apk ' +
        'app_process /system/bin io.devicefarmer.minicap.Main -i')
    })

    it('should install the native files too where there is one', async function() {
      sdkLevel = 29
      const minicap = await load('minicap')
      expect(minicap.grabber).to.equal('minicap-bin')
      expect(pushed()).to.eql(['push /data/local/tmp/minicap 755'
        , 'push /data/local/tmp/minicap.apk 755', 'push /data/local/tmp/minicap.so 755'])
      await minicap.run('minicap-bin', '-i')
      expect(steps.at(-1)).to.equal(
        'LD_LIBRARY_PATH=/data/local/tmp exec /data/local/tmp/minicap -i')
    })

    it('should fail once when several files fail', async function() {
      sdkLevel = 29
      device.push.rejects(new Error('disk full'))
      expect(await unhandledRejections(async function() {
        expect((await failure(load('minicap')))!.message).to.equal('disk full')
      })).to.eql([])
    })
  })

  describe('service', function() {
    let version: string, installed: boolean, granted: () => Readable

    beforeEach(function() {
      version = required
      installed = true
      granted = () => Readable.from([])
      device.install.callsFake(async function() {
        steps.push('install')
        installed = true
      })
      device.shell.callsFake(async function(command: string | string[]) {
        const line = String(command)
        steps.push(line.includes('--version') ? 'version' : line)
        if (line.startsWith('pm,path')) {
          return Readable.from(installed ? ['package:/data/app/base.apk\n'] : [])
        }
        return line.includes('--version') ? Readable.from([Buffer.from(version)]) : granted()
      })
    })

    const PATH = 'pm,path,jp.co.cyberagent.stf'
    const grant = (name: string) =>
      'pm,grant,jp.co.cyberagent.stf,android.permission.' + name
    const GRANTS = [grant('BLUETOOTH_CONNECT'), grant('SYSTEM_ALERT_WINDOW')]

    it('should keep the required version', async function() {
      const service = await load('service')
      expect(service.path).to.equal('/data/app/base.apk')
      expect(steps).to.eql([PATH, 'version', ...GRANTS])
    })

    it('should replace another version', async function() {
      version = '0.0.1'
      expect((await load('service')).path).to.equal('/data/app/base.apk')
      expect(steps).to.eql([PATH, 'version', 'uninstall', 'install', PATH, ...GRANTS])
    })

    it('should uninstall the old version before installing', async function() {
      version = '0.0.1'
      device.uninstall.callsFake(async function() {
        await turn()
        steps.push('uninstalled')
      })
      await load('service')
      expect(steps.slice(2, 4)).to.eql(['uninstalled', 'install'])
    })

    it('should install it when it is missing', async function() {
      installed = false
      await load('service')
      expect(steps).to.eql([PATH, 'uninstall', 'install', PATH, ...GRANTS])
    })

    it('should not grant a permission the device does not know', async function() {
      sdkLevel = 30
      await load('service')
      expect(steps).to.eql([PATH, 'version', GRANTS[1]])
    })

    it('should fail when it cannot be installed', async function() {
      installed = false
      device.install.rejects(new Error('no space'))
      expect((await failure(load('service')))!.message).to.equal('no space')
    })

    ;[0, 1].forEach(function(index) {
      it('should fail when it is not granted ' + GRANTS[index], async function() {
        const broken = () => new Readable({
          read() {
            this.destroy(new Error('gone'))
          }
        })
        granted = () => steps.at(-1) === GRANTS[index] ? broken() : Readable.from([])
        expect(await unhandledRejections(async function() {
          expect((await failure(load('service')))!.message).to.equal('gone')
        })).to.eql([])
        expect(steps).to.eql([PATH, 'version', ...GRANTS.slice(0, index + 1)])
      })
    })

    ;([['uninstall', 15000], ['install', 65000]] as const).forEach(function([step, ms]) {
      it('should give up when the ' + step + ' never ends', async function() {
        installed = false
        device[step].callsFake(never)
        expect((await timedOut('service', device[step], ms))!.name).to.equal('TimeoutError')
      })
    })

    it('should give up when granting a permission never ends', async function() {
      const grants = sinon.stub().returns(new Readable({read() {}}))
      granted = grants
      expect((await timedOut('service', grants, 15000))!.name).to.equal('TimeoutError')
    })

    // Each is a step of the check, and how long it may take
    ;([
      ['path command', 'pm,path', false, 10000]
    , ['path', 'pm,path', true, 15000]
    , ['version command', '--version', false, 10000]
    , ['version', '--version', true, 10000]
    ] as const).forEach(function([title, command, starts, ms]) {
      it('should install again when the ' + title + ' does not come', async function() {
        clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
        const silent = new Readable({read() {}})
        let hung = false
        device.shell.callsFake(function(given: string | string[]) {
          const line = String(given)
          if (!hung && line.includes(command)) {
            hung = true
            return starts ? Promise.resolve(silent) : never()
          }
          return Promise.resolve(Readable.from(
            line.startsWith('pm,path') ? ['package:/data/app/base.apk\n'] : []))
        })
        const loaded = load('service')
        await until(() => hung)
        await turn()
        await turn()
        await clock.tickAsync(ms - 1)
        expect(device.uninstall.called).to.equal(false)
        await clock.tickAsync(1)
        expect((await loaded).path).to.equal('/data/app/base.apk')
        expect(steps).to.eql(['uninstall', 'install'])
        if (title === 'version') {
          // Nobody waits for it any more, but it must not end the process
          expect(silent.listenerCount('error')).to.be.above(0)
        }
      })
    })
  })

  describe('scrcpy', function() {
    it('should be unavailable without H.264, on an old device or with a wrong jar'
    , async function() {
      const unavailable = {path: null, available: false}
      const jar = new URL(import.meta.url).pathname
      expect(await load('scrcpy', {screenCodec: 'jpeg', scrcpyServer: jar})).to.eql(unavailable)
      expect(await load('scrcpy', {scrcpyServer: jar})).to.eql(unavailable)
      expect(await load('scrcpy', {scrcpyServer: '/does/not/exist'})).to.eql(unavailable)
      sdkLevel = 19
      expect(await load('scrcpy', {scrcpyServer: jar})).to.eql(unavailable)
      expect(device.push.called).to.equal(false)
    })

    describe('with the right jar', function() {
      const jar = new URL(import.meta.url).pathname

      beforeEach(async function() {
        const {SCRCPY_SERVER_SHA256} = await import(
          '../../lib/units/device/resources/scrcpy.js')
        sinon.stub(crypto, 'createHash').returns(
          {update: () => {}, digest: () => SCRCPY_SERVER_SHA256} as unknown as crypto.Hash)
      })

      it('should be available, and push the jar again only when it is missing', async function() {
        const scrcpy = await load('scrcpy', {scrcpyServer: jar})
        const PUSH = 'push ' + scrcpy.path + ' 644'
        expect(scrcpy.available).to.equal(true)
        expect(steps).to.eql([PUSH])
        await scrcpy.ensure()
        expect(steps).to.eql([PUSH, 'stat ' + scrcpy.path])
        device.stat.rejects(new Error('ENOENT'))
        await scrcpy.ensure()
        expect(steps.slice(2)).to.eql([PUSH])
      })

      it('should be available for the sound of the device when the screen is only JPEG'
      , async function() {
        const scrcpy = await load('scrcpy'
        , {scrcpyServer: jar, screenCodec: 'jpeg', deviceAudio: true})
        expect(scrcpy.available).to.equal(true)
      })

      it('should not be pushed for sound before Android 12', async function() {
        sdkLevel = 30
        const scrcpy = await load('scrcpy'
        , {scrcpyServer: jar, screenCodec: 'jpeg', deviceAudio: true})
        expect(scrcpy.available).to.equal(false)
        expect(steps).to.eql([])
      })

      it('should fail to start when the missing jar cannot be pushed again', async function() {
        const scrcpy = await load('scrcpy', {scrcpyServer: jar})
        device.stat.rejects(new Error('ENOENT'))
        device.push.rejects(new Error('disk full'))
        expect(await unhandledRejections(async function() {
          expect((await failure(scrcpy.ensure()))!.message).to.equal('disk full')
        })).to.eql([])
      })

      it('should be unavailable when the push fails', async function() {
        device.push.rejects(new Error('disk full'))
        expect(await unhandledRejections(async function() {
          expect(await load('scrcpy', {scrcpyServer: jar})).to.eql({path: null, available: false})
        })).to.eql([])
      })

      it('should push the jar again when it cannot be checked', async function() {
        const scrcpy = await load('scrcpy', {scrcpyServer: jar})
        clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
        device.stat.callsFake(never)
        const ensured = scrcpy.ensure()
        await clock.tickAsync(4999)
        expect(device.push.callCount).to.equal(1)
        await clock.tickAsync(1)
        await ensured
        expect(device.push.callCount).to.equal(2)
      })
    })
  })
})
