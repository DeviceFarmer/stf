import EventEmitter from 'node:events'

import {expect} from 'chai'

import logger from '../../lib/util/logger.js'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'
import {importFresh, mockModule} from '../helpers/module-mock.mts'
import {unhandledRejections} from '../helpers/unhandled-rejections.mts'

const sockets: (EventEmitter & {sent: [string, Buffer][]})[] = []
const dbapi: Record<string, unknown> = {}
const mocks = [
  mockModule(new URL('../../lib/db/index.js', import.meta.url), {default: {
    ensureConnectivity: (start: unknown) => start
  }})
, mockModule(new URL('../../lib/db/api.js', import.meta.url), {default: dbapi})
, mockModule(new URL('../../lib/util/adbutil.js', import.meta.url), {default: () => ({})})
, mockModule(new URL('../../lib/util/lifecycle.js', import.meta.url), {default: {observe() {}}})
, mockModule(new URL('../../lib/util/zmqutil.js', import.meta.url), {default: {socket() {
    const sent: [string, Buffer][] = []
    const socket = Object.assign(new EventEmitter(), {sent, send(packet: [string, Buffer]) {
      sent.push(packet)
    }})
    sockets.push(socket)
    return socket
  }}})
]
let startProcessor: (options: object) => void
try {
  startProcessor = (await importFresh(new URL('../../lib/units/processor/index.js'
  , import.meta.url))).default
}
finally {
  mocks.forEach(restore => restore())
}

const status = {phase: 'ready', reason: 'ready', attempts: 0, lastReadyAt: null
, updatedAt: '2026-01-01T00:00:00Z', name: null, locked: null, telemetryAt: null, battery: null
, storage: null, wda: {installed: null, bundleId: 'com.example.wda', version: null
  , profile: 'unknown', expiresAt: null, checkedAt: null}}
const fail = async() => {
  throw new Error('db is down')
}
// How RethinkDB answers when it could not write a row
const reported = {errors: 1, replaced: 0, first_error: 'db is down'}

describe('processor when the database fails', function() {
  const errors: string[] = []

  function collectErrors(entry: {priority: number, message: string}) {
    if (entry.priority === logger.Level.ERROR) {
      errors.push(entry.message.split('\n')[0]!)
    }
  }

  beforeEach(function() {
    Object.keys(dbapi).forEach(name => delete dbapi[name])
    errors.length = 0
    logger.on('entry', collectErrors)
  })

  afterEach(function() {
    logger.removeListener('entry', collectErrors)
  })

  // Returns what the app side was sent
  async function receive(message: Parameters<typeof wireutil.envelope>[0], options: object = {}) {
    sockets.length = 0
    startProcessor({autoRestoreOwner: false, endpoints: {appDealer: [], devDealer: []}, ...options})
    const [app, device] = sockets
    const data = wireutil.envelope(message)
    expect(await unhandledRejections(async function() {
      device!.emit('message', 'channel', data)
      await new Promise(resolve => setTimeout(resolve, 10))
    })).to.eql([])
    return {forwarded: app!.sent.some(packet => packet[1].equals(data)), device: device!}
  }

  // The write, the message that causes it, whether the app hears of it even so, and what is logged
  const identity = new wire.DeviceIdentityMessage('phone', 'Android', 'maker', null, 'model', '16'
  , 'arm64-v8a', '36', new wire.DeviceDisplayMessage(0, 1, 1, 0, 1, 60, 1, 1, true, 'url')
  , new wire.DevicePhoneMessage())
  ;([
    ['setDevicePresent', new wire.DevicePresentMessage('phone'), true
    , 'save the presence']
  , ['setDeviceAbsent', new wire.DeviceAbsentMessage('phone'), true
    , 'save the absence']
  , ['saveDeviceStatus', new wire.DeviceStatusMessage('phone', 3, 1), false
    , 'save the status']
  , ['setDeviceReady', new wire.DeviceReadyMessage('phone', 'channel'), false
    , 'is ready']
  , ['setDeviceConnectUrl', new wire.ConnectStartedMessage('phone', 'host:1'), true
    , 'save the connect URL']
  , ['unsetDeviceConnectUrl', new wire.ConnectStoppedMessage('phone'), true
    , 'clear the connect URL']
  , ['saveDeviceIdentity', identity, true
    , 'save the identity']
  , ['setDeviceIosStatus', new wire.DevicePropertiesMessage('phone'
    , [new wire.DeviceProperty('stf.ios.status', JSON.stringify(status))]), true
    , 'save the iOS status']
  , ['setDeviceAirplaneMode', new wire.AirplaneModeEvent('phone', true), true
    , 'save the airplane mode']
  , ['setDeviceBattery', new wire.BatteryEvent('phone', 'full', 'good', 'usb', 1, 1, 1, 1), true
    , 'save the battery state']
  , ['setDeviceBrowser', new wire.DeviceBrowserMessage('phone', true, []), true
    , 'save the browsers']
  , ['setDeviceConnectivity', new wire.ConnectivityEvent('phone', true), true
    , 'save the connectivity']
  , ['setDevicePhoneState', new wire.PhoneStateEvent('phone', 'in_service', false), true
    , 'save the phone state']
  , ['setDeviceRotation', new wire.RotationEvent('phone', 90), true
    , 'save the rotation']
  , ['setDeviceReverseForwards', new wire.ReverseForwardsEvent('phone', []), true
    , 'save the reverse forwards']
  ] as [string, Parameters<typeof wireutil.envelope>[0], boolean, string][]
  ).forEach(function([write, message, forwarded, logged]) {
    [fail, async() => reported].forEach(function(failure) {
      it('should log that ' + write + (failure === fail ? ' failed' : ' reported an error')
      , async function() {
        dbapi[write] = failure
        expect((await receive(message)).forwarded).to.equal(forwarded)
        expect(errors).to.have.length(1)
        expect(errors[0]).to.include(logged).and.include('"phone"').and.include('db is down')
      })
    })
  })

  it('should pass on whose remote connection started and stopped', async function() {
    const calls: unknown[][] = []
    const write = (name: string) => async(...args: unknown[]) => {
      calls.push([name, ...args])
      return {errors: 0}
    }
    dbapi.setDeviceConnectUrl = write('set')
    dbapi.unsetDeviceConnectUrl = write('unset')
    await receive(new wire.ConnectStartedMessage('phone', 'host:1', 'a'))
    await receive(new wire.ConnectStoppedMessage('phone', 'a'))
    await receive(new wire.ConnectStoppedMessage('phone'))
    expect(calls).to.eql([
      ['set', 'phone', 'host:1', 'a'], ['unset', 'phone', 'a'], ['unset', 'phone', null]
    ])
  })

  it('should log that the owner of an absent device cannot be reserved', async function() {
    dbapi.reserveDeviceOwner = fail
    dbapi.setDeviceAbsent = async() => ({errors: 0})
    const message = new wire.DeviceAbsentMessage('phone')
    expect((await receive(message, {autoRestoreOwner: true})).forwarded).to.equal(true)
    expect(errors).to.have.length(1)
    expect(errors[0]).to.include('reserve the owner').and.include('db is down')
  })

  ;[fail, async() => reported].forEach(function(failure) {
    const how = failure === fail ? 'fails' : 'reports an error'

    it('should announce a ready device when clearing its expired claim ' + how, async function() {
      dbapi.setDeviceReady = async() => ({errors: 0, changes: [{new_val: {serial: 'phone'
        , restoreOwner: {email: 'me', expiresAt: 0}}}]})
      dbapi.clearDeviceRestoreOwner = failure
      const {forwarded} = await receive(new wire.DeviceReadyMessage('phone', 'channel'))
      expect(forwarded).to.equal(true)
      expect(errors).to.have.length(1)
      expect(errors[0]).to.include('clear the claim').and.include('db is down')
    })

    it('should not announce an owner when saving it ' + how, async function() {
      dbapi.setDeviceOwner = failure
      const {forwarded} = await receive(new wire.JoinGroupMessage('phone'
      , new wire.OwnerMessage('me', 'Me', 'group')))
      expect(forwarded).to.equal(false)
      expect(errors).to.have.length(1)
      expect(errors[0]).to.include('persist device ownership').and.include('db is down')
    })

    it('should log it when saving an identity for the SIM webhook ' + how, async function() {
      dbapi.saveDeviceIdentity = failure
      const {forwarded} = await receive(identity, {simChangeWebhookUrl: 'http://127.0.0.1:1'})
      expect(forwarded).to.equal(true)
      expect(errors).to.have.length(1)
      expect(errors[0]).to.include('SIM card change').and.include('db is down')
    })
  })
})
