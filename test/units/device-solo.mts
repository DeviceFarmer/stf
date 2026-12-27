import {EventEmitter} from 'node:events'

import {expect} from 'chai'
import sinon from 'sinon'

import soloSyrup from '../../lib/units/device/plugins/solo.js'
import lifecycle from '../../lib/util/lifecycle.js'
import wire from '../../lib/wire/index.js'

type Phone = Record<string, string>

const IDENTITY = {
  platform: 'Android', manufacturer: 'ACME', model: 'Phone', version: '16', abi: 'arm64-v8a'
, sdk: '36'
, display: {
    id: 0, width: 1080, height: 2400, rotation: 0, xdpi: 400, ydpi: 400, fps: 60, density: 3
  , secure: true, url: 'ws://127.0.0.1:7400'
  }
}
const SIM = {imei: 'imei', imsi: 'imsi', iccid: 'iccid', phoneNumber: 'number'}

describe('device solo phone updates', function() {
  let clock: sinon.SinonFakeTimers
    , service: EventEmitter
    , published: Array<{network?: string | null}>
    , phone: Phone & {refresh: sinon.SinonStub, readNetwork: sinon.SinonStub}

  async function start(simRefreshInterval = 0) {
    await soloSyrup.invoke({serial: 'phone', simRefreshInterval}
    , {subscribe: sinon.stub()}
    , {send: ([, data]: [string, Buffer]) => {
        const message = wire.DeviceIdentityMessage.decode(wire.Envelope.decode(data).message)
        published.push(Object.assign({}, message.phone))
      }}
    , new EventEmitter()
    , {...IDENTITY, phone}
    , phone
    , null
    , service
    )
  }

  beforeEach(function() {
    clock = sinon.useFakeTimers({toFake: [
      'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'
    ]})
    sinon.stub(lifecycle, 'observe')
    service = new EventEmitter()
    published = []
    phone = Object.defineProperties({...SIM, network: 'LTE'} as Phone, {
      refresh: {value: sinon.stub()}
    , readNetwork: {value: sinon.stub().resolves('LTE')}
    }) as typeof phone
  })

  afterEach(function() {
    clock.restore()
    sinon.restore()
  })

  ;['airplaneModeChange', 'connectivityChange', 'phoneStateChange'].forEach(function(event) {
    it('should publish a new network type after ' + event, async function() {
      await start()
      phone.readNetwork.resolves('NR')
      service.emit(event, {})
      await clock.tickAsync(2000)

      expect(published).to.deep.equal([{...SIM, network: 'NR'}])
    })
  })

  it('should read once for a burst of events and publish nothing if the type is the same',
    async function() {
      await start()
      for (let i = 0; i < 5; i++) {
        service.emit('connectivityChange', {})
        await clock.tickAsync(500)
      }
      await clock.tickAsync(2000)

      sinon.assert.calledOnce(phone.readNetwork)
      expect(published).to.deep.equal([])
    })

  it('should notice a type that changes without an event soon after the start', async function() {
    await start()
    phone.readNetwork.resolves('NR')
    await clock.tickAsync(24 * 60 * 60 * 1000)

    expect(published).to.deep.equal([{...SIM, network: 'NR'}])
    sinon.assert.callCount(phone.readNetwork, 3)
  })

  it('should keep the type if it could not be read, and try again on the next event',
    async function() {
      await start()
      phone.readNetwork.onCall(0).rejects(new Error('adb is slow'))
      phone.readNetwork.onCall(1).resolves(null)
      phone.readNetwork.onCall(2).resolves('UNKNOWN')
      for (const expected of [[], [], [{...SIM, network: 'UNKNOWN'}]]) {
        service.emit('connectivityChange', {})
        await clock.tickAsync(2000)
        expect(published).to.deep.equal(expected)
      }
    })

  it('should not let a slow SIM refresh overwrite a newer network type', async function() {
    await start(10000)
    let finish!: (fresh: Phone) => void
    phone.refresh.onCall(0).returns(new Promise(resolve => {
      finish = resolve
    }))
    phone.refresh.resolves({...SIM, network: 'NR'})
    await clock.tickAsync(10000)
    phone.readNetwork.resolves('NR')
    service.emit('connectivityChange', {})
    await clock.tickAsync(2000)
    finish({...SIM, network: 'EDGE'})
    await clock.tickAsync(0)

    expect(published.map(({network}) => network)).to.deep.equal(['EDGE', 'NR'])
  })

  it('should not queue more than one network read behind a slow one', async function() {
    await start()
    let finish!: (network: string) => void
    phone.readNetwork.onCall(0).returns(new Promise(resolve => {
      finish = resolve
    }))
    for (let i = 0; i < 5; i++) {
      service.emit('connectivityChange', {})
      await clock.tickAsync(3000)
    }
    finish('LTE')
    await clock.tickAsync(0)

    sinon.assert.calledTwice(phone.readNetwork)
  })

  it('should publish a new network type found by the SIM refresh', async function() {
    await start(10000)
    phone.refresh.resolves({...SIM, network: 'NR'})
    await clock.tickAsync(20000)

    expect(published).to.deep.equal([{...SIM, network: 'NR'}])
  })

  it('should keep the network type if only the SIM refresh could not read it', async function() {
    await start(10000)
    phone.refresh.resolves({...SIM, iccid: 'other'})
    await clock.tickAsync(20000)

    expect(published).to.deep.equal([{...SIM, iccid: 'other', network: 'LTE'}])
  })

  it('should update the network type if the SIM card could not be read', async function() {
    await start(10000)
    phone.refresh.resolves(null)
    phone.readNetwork.resolves('NR')
    await clock.tickAsync(20000)

    expect(published).to.deep.equal([{...SIM, network: 'NR'}])
  })
})
