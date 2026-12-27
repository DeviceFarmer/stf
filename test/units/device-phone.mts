import {Readable} from 'node:stream'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {expect} from 'chai'
import sinon from 'sinon'

import phoneSyrup from '../../lib/units/device/plugins/util/phone.js'
import type {RefreshablePhoneProperties} from '../../lib/types/device-plugins.js'

type Properties = Record<string, string>

interface FetchOptions {
  fromService: Properties
  deviceProperties?: Properties
  phoneRetries?: number
  phoneRetryDelay?: number
  shell?: (command: string) => PromiseLike<Readable>
  uptime?: string
}

function agentOutput(text: string | null) {
  var out = new Readable()
  out._read = function() {
    out.push(text === null ? null : Buffer.from(text))
    out.push(null)
  }
  return out
}

function fetch(options: FetchOptions) {
  var adb = {
    shell: sinon.stub().callsFake(function(serial: string, command: string) {
      if (command === 'cat /proc/uptime') {
        return Promise.resolve(agentOutput(options.uptime ?? '20.51 60.12\n'))
      }
      return options.shell ? options.shell(command) :
        Promise.resolve(agentOutput(''))
    })
  }
  var service = {
    getProperties: sinon.stub().resolves(options.fromService)
  }
  var pluginOptions: {
    serial: string
    phoneRetries?: number
    phoneRetryDelay?: number
  } = {
    serial: 'test-device'
  , phoneRetryDelay: typeof options.phoneRetryDelay === 'number' ?
      options.phoneRetryDelay :
      0
  }
  if (typeof options.phoneRetries === 'number') {
    pluginOptions.phoneRetries = options.phoneRetries
  }
  var result = phoneSyrup.invoke(
    pluginOptions
  , adb
  , {path: '/data/app/stf.apk', main: 'jp.co.cyberagent.stf.Agent'}
  , service
  , options.deviceProperties || {'gsm.sim.state': 'LOADED'}
  )
  return result.then(function(properties) {
    const agentCalls = adb.shell.args.filter(([, command]) => command !== 'cat /proc/uptime').length
    return {properties: properties, adb: adb, service: service, agentCalls}
  })
}

function runShell(uid: number, command: string) {
  var directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stf-phone-'))
  var scripts: Record<string, string> = {
    id: 'printf "%s\\n" "$STF_TEST_UID"\n'
  , su: '[ "$1" = shell ] || exit 1\n' +
      'shift\nSTF_TEST_UID=2000 exec "$@"\n'
  , app_process: '[ "$STF_TEST_UID" = 2000 ] || exit 1\n' +
      '[ "$CLASSPATH" = /data/app/stf.apk ] || exit 1\n' +
      '[ "$*" = "/system/bin jp.co.cyberagent.stf.Agent --telephony" ]' +
      ' || exit 1\n' +
      'printf "imei=a\\nimsi=b\\nphoneNumber=c\\niccid=d\\n"\n'
  }
  try {
    Object.keys(scripts).forEach(function(name) {
      fs.writeFileSync(path.join(directory, name), scripts[name]!, {mode: 0o755})
    })
    var result = childProcess.spawnSync('/bin/sh', ['-c', command], {
      env: Object.assign({}, process.env, {
        PATH: directory
      , STF_TEST_UID: String(uid)
      })
    , encoding: 'utf8'
    })
    expect(result.status).to.equal(0, result.stderr)
    return result.stdout
  }
  finally {
    fs.rmSync(directory, {recursive: true, force: true})
  }
}

describe('device phone info', function() {
  ['ABSENT', 'NOT_READY', 'ABSENT,NOT_READY'].forEach(function(state) {
    it('should not query subscriber fields when SIM state is ' + state,
      async function() {
        var properties = {imei: 'from-service', network: 'LTE'}
        var run = await fetch({
          fromService: properties
        , deviceProperties: {'gsm.sim.state': state}
        })

        expect(run.adb.shell.called).to.equal(false)
        expect(run.properties).to.deep.equal(properties)
      })
  })

  ;['READY', 'LOADED', 'ABSENT,READY', 'NOT_READY, LOADED']
    .forEach(function(state) {
      it('should query missing subscriber fields when SIM state is ' + state,
        async function() {
          var run = await fetch({
            fromService: {imei: 'from-service'}
          , deviceProperties: {'gsm.sim.state': state}
          , shell: function() {
              return Promise.resolve(agentOutput(
                'imsi=from-agent\niccid=sim-card\nphoneNumber=123\n'
              ))
            }
          })

          expect(run.adb.shell.calledOnce).to.equal(true)
          expect(run.properties).to.deep.equal({
            imei: 'from-service'
          , imsi: 'from-agent'
          , iccid: 'sim-card'
          , phoneNumber: '123'
          })
        })
    })

  ;[{} as Properties, {'gsm.sim.state': ''}].forEach(function(deviceProperties) {
    it('should still query the agent when SIM state is unknown',
      async function() {
        var run = await fetch({
          fromService: {imei: 'from-service'}
        , deviceProperties: deviceProperties
        , shell: function() {
            return Promise.resolve(agentOutput('imsi=from-agent\n'))
          }
        })

        expect(run.adb.shell.calledOnce).to.equal(true)
        expect(run.properties.imsi).to.equal('from-agent')
      })
  })

  it('should query a missing handset IMEI even when no SIM is present',
    async function() {
      var run = await fetch({
        fromService: {network: 'LTE'}
      , deviceProperties: {'gsm.sim.state': 'ABSENT'}
      , shell: function() {
          return Promise.resolve(agentOutput('imei=from-agent\n'))
        }
      })

      expect(run.adb.shell.calledOnce).to.equal(true)
      expect(run.properties).to.deep.equal({
        network: 'LTE'
      , imei: 'from-agent'
      })
    })

  ;[0, 2000].forEach(function(uid) {
    it('should query as the shell user when ADB uses UID ' + uid,
      async function() {
        var run = await fetch({
          fromService: {}
        , shell: function(command: string) {
            return Promise.resolve(agentOutput(runShell(uid, command)))
          }
        })

        expect(run.properties).to.deep.equal({
          imei: 'a'
        , imsi: 'b'
        , phoneNumber: 'c'
        , iccid: 'd'
        })
      })
      // It starts processes, which can take seconds on a busy machine
      .timeout(30000)
  })

  it('should take the identifiers the agent prints and ignore everything else',
    async function() {
      var run = await fetch({
        fromService: {network: 'LTE'}
      , shell: function() {
          return Promise.resolve(agentOutput([
            'Unable to read subscriber property: nope'
          , 'imei=867400022047199'
          , 'imsi=310260000000000'
          , 'iccid=89860318640220133897'
          , 'phoneNumber=+15551234567'
          , ''
          ].join('\n')))
        }
      })

      expect(run.properties).to.deep.equal({
        network: 'LTE'
      , imei: '867400022047199'
      , imsi: '310260000000000'
      , iccid: '89860318640220133897'
      , phoneNumber: '+15551234567'
      })

      var command = run.adb.shell.firstCall.args[1]
      expect(command).to.contain('--telephony')
      expect(command).to.contain('/data/app/stf.apk')
      expect(command).to.contain('jp.co.cyberagent.stf.Agent')
    })

    it('should leave the fields blank against an agent without the argument',
    async function() {
      var run = await fetch({
        fromService: {}
      , shell: function() {
          return Promise.resolve(
            agentOutput('Error: unknown argument --telephony\n')
          )
        }
      })

      expect(run.adb.shell.calledOnce).to.equal(true)
      expect(run.properties).to.deep.equal({})
    })

  ;['READY', 'LOADED', 'ABSENT,READY'].forEach(function(state) {
    it('should retry missing subscriber fields while SIM records finish loading in state ' + state,
      async function() {
        var call = 0
        var run = await fetch({
          fromService: {}
        , deviceProperties: {'gsm.sim.state': state}
        , phoneRetries: 3
        , phoneRetryDelay: 1
        , shell: function() {
            call += 1
            if (call === 1) {
              return Promise.resolve(agentOutput(
                'imei=867400022047199\nimsi=310260000000000\niccid=89860318640220133897\n'
              ))
            }
            return Promise.resolve(agentOutput(
              'imei=867400022047199\nimsi=310260000000000\n' +
              'iccid=89860318640220133897\nphoneNumber=+15551234567\n'
            ))
          }
        })

        expect(run.agentCalls).to.equal(2)
        expect(run.properties).to.deep.equal({
          imei: '867400022047199'
        , imsi: '310260000000000'
        , iccid: '89860318640220133897'
        , phoneNumber: '+15551234567'
        })
      })
  })

  it('should stop retrying after phoneRetries when a SIM has no phoneNumber',
    async function() {
      var run = await fetch({
        fromService: {}
      , deviceProperties: {'gsm.sim.state': 'READY'}
      , phoneRetries: 2
      , phoneRetryDelay: 1
      , shell: function() {
          return Promise.resolve(agentOutput(
            'imei=867400022047199\nimsi=310260000000000\niccid=89860318640220133897\n'
          ))
        }
      })

      expect(run.agentCalls).to.equal(3)
      expect(run.properties).to.deep.equal({
        imei: '867400022047199'
      , imsi: '310260000000000'
      , iccid: '89860318640220133897'
      })
    })

  const withoutNumber = 'imei=867400022047199\nimsi=310260000000000\niccid=89860318640220133897\n'

  it('should not wait for a phoneNumber long after the boot', async function() {
    var run = await fetch({
      fromService: {}
    , uptime: '2220.23 14935.07\n'
    , shell: () => Promise.resolve(agentOutput(withoutNumber))
    })

    expect(run.agentCalls).to.equal(1)
    expect(run.properties.iccid).to.equal('89860318640220133897')
    expect(run.properties).to.not.have.property('phoneNumber')
  })

  it('should still retry other missing fields long after the boot', async function() {
    var call = 0
    var run = await fetch({
      fromService: {}
    , uptime: '2220.23 14935.07\n'
    , phoneRetryDelay: 1
    , shell: () => Promise.resolve(agentOutput(call++ ? withoutNumber : 'imei=867400022047199\n'))
    })

    expect(run.agentCalls).to.equal(2)
    expect(run.properties.imsi).to.equal('310260000000000')
  })

  it('should retry for a phoneNumber when the uptime cannot be read', async function() {
    var run = await fetch({
      fromService: {}
    , uptime: 'cat: /proc/uptime: Permission denied\n'
    , phoneRetries: 2
    , phoneRetryDelay: 1
    , shell: () => Promise.resolve(agentOutput(withoutNumber))
    })

    expect(run.agentCalls).to.equal(3)
  })

  ;[
    ['LTE', 'LTE']
  , ['Unknown,LTE', 'LTE']
  , [',HSPAP', 'HSPAP']
  , ['LTE,GSM', 'LTE']
  , ['Unknown', 'UNKNOWN']
  , ['Unknown,Unknown', 'UNKNOWN']
  , ['EvDo-rev.A', 'EVDO_A']
  , ['LTE_CA', 'LTE']
  , ['NR_SA', 'NR']
  , ['', undefined]
  , [undefined, undefined]
  ].forEach(function([property, expected]) {
    it('should report the network type ' + expected + ' for the property ' + property,
      async function() {
        const deviceProperties: Properties = {'gsm.sim.state': 'ABSENT'}
        if (property !== undefined) {
          deviceProperties['gsm.network.type'] = property
        }
        const run = await fetch({fromService: {imei: 'a'}, deviceProperties})

        expect(run.properties.network).to.equal(expected)
      })
  })

  ;[
    ['UNKNOWN', 'LTE', 'LTE']
  , ['UNKNOWN', '', 'UNKNOWN']
  , ['EDGE', 'LTE', 'EDGE']
  ].forEach(function([fromService, property, expected]) {
    it('should report the network type ' + expected + ' when the service says ' + fromService +
      ' and the property is "' + property + '"', async function() {
      const run = await fetch({
        fromService: {imei: 'a', network: fromService!}
      , deviceProperties: {'gsm.sim.state': 'ABSENT', 'gsm.network.type': property!}
      })

      expect(run.properties.network).to.equal(expected)
    })
  })

  it('should never overwrite what the service already answered',
    async function() {
      var run = await fetch({
        fromService: {imei: 'from-service'}
      , shell: function() {
          return Promise.resolve(agentOutput('imei=from-agent\nimsi=42\n'))
        }
      })

      expect(run.properties.imei).to.equal('from-service')
      expect(run.properties.imsi).to.equal('42')
    })

  it('should not ask the agent when the service answered everything',
    async function() {
      var complete = {
        imei: 'a'
      , imsi: 'b'
      , phoneNumber: 'c'
      , iccid: 'd'
      }
      var run = await fetch({fromService: complete})

      expect(run.adb.shell.called).to.equal(false)
      expect(run.properties).to.deep.equal(complete)
    })

  it('should keep the service properties when the agent cannot be run',
    async function() {
      var run = await fetch({
        fromService: {network: 'LTE'}
      , shell: function() {
          return Promise.reject(new Error('device offline'))
        }
      })

      expect(run.properties).to.deep.equal({network: 'LTE'})
    })

  async function expectToGiveUp(limit: number, shell: () => PromiseLike<Readable>) {
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    try {
      var found: unknown = null
      fetch({fromService: {network: 'LTE'}, shell: shell}).then(function(run) {
        found = run.properties
      })
      await clock.tickAsync(limit - 1)
      expect(found).to.equal(null)
      await clock.tickAsync(1)
      expect(found).to.deep.equal({network: 'LTE'})
    }
    finally {
      clock.restore()
    }
  }

  it('should give up on an agent that does not start in 15 seconds', async function() {
    await expectToGiveUp(15000, () => new Promise(() => {}))
  })

  it('should give up on an agent that does not finish in 10 seconds', async function() {
    var out = new Readable({read: function() {}})
    await expectToGiveUp(10000, async() => out)
    expect(out.destroyed).to.equal(true)
  })
})

describe('device phone refresh', function() {
  // Each service answer and SIM state is consumed by one read; later calls
  // to refresh() take the next one, so a swap can be simulated without a
  // device. The startup snapshot handed to the plugin says ABSENT.
  function invokePhone(
    fromService: Properties[]
  , simStates: Properties[]
  , agentText?: string | null
  ) {
    var adb = {
      shell: sinon.stub().callsFake(function() {
        return Promise.resolve(agentOutput(typeof agentText === 'string' ?
          agentText : ''))
      })
    , getProperties: sinon.stub().callsFake(function() {
        return Promise.resolve(simStates.length ? simStates.shift()! : {})
      })
    }
    var service = {
      getProperties: sinon.stub().callsFake(function() {
        return Promise.resolve(fromService.length ? fromService.shift()! : {})
      })
    }
    var result = phoneSyrup.invoke(
      {serial: 'test-device', phoneRetries: 0, phoneRetryDelay: 0}
    , adb
    , {path: '/data/app/stf.apk', main: 'jp.co.cyberagent.stf.Agent'}
    , service
    , {'gsm.sim.state': 'ABSENT'}
    )
    return result.then(function(properties) {
      return {
        properties: properties as RefreshablePhoneProperties
      , adb: adb
      , service: service
      }
    })
  }

  it('should re-read the phone info on refresh', async function() {
    var run = await invokePhone([
      {imei: 'a', iccid: 'one'}
    , {imei: 'a', iccid: 'two'}
    ], [{'gsm.sim.state': 'ABSENT'}])

    expect(run.properties.iccid).to.equal('one')
    var fresh = await run.properties.refresh()
    expect(fresh && fresh.iccid).to.equal('two')
    expect(run.service.getProperties.callCount).to.equal(2)
  })

  it('should read the network type again on refresh', async function() {
    const run = await invokePhone([{imei: 'a', iccid: 'one'}, {imei: 'a', iccid: 'two'}]
    , [{'gsm.sim.state': 'LOADED', 'gsm.network.type': 'NR_SA'}])

    const fresh = await run.properties.refresh()
    expect(fresh).to.deep.equal({imei: 'a', iccid: 'two', network: 'NR'})
  })

  it('should not take a network type that cannot be read for a lost network', async function() {
    const run = await invokePhone([
      {imei: 'a', iccid: 'one', network: 'LTE'}
    , {imei: 'a', iccid: 'two', network: 'UNKNOWN'}
    ], [])

    expect(await run.properties.refresh()).to.deep.equal({imei: 'a', iccid: 'two'})
  })

  it('should not read the properties if the service knows the network type', async function() {
    const run = await invokePhone([{imei: 'a', iccid: 'one'}, {network: 'EDGE'}], [])

    expect(await run.properties.readNetwork()).to.equal('EDGE')
    sinon.assert.notCalled(run.adb.getProperties)
  })

  it('should read only the network type', async function() {
    const run = await invokePhone([{imei: 'a', iccid: 'one'}]
    , [{'gsm.sim.state': 'LOADED', 'gsm.network.type': 'NR_SA'}, {}])
    run.adb.shell.resetHistory()

    expect(await run.properties.readNetwork()).to.equal('NR')
    expect(run.service.getProperties.lastCall.args).to.deep.equal([['network']])
    expect(await run.properties.readNetwork()).to.equal(null)
    run.adb.getProperties.rejects(new Error('adb is slow'))
    expect(await run.properties.readNetwork().catch((err: Error) => err.message))
      .to.equal('adb is slow')
    sinon.assert.notCalled(run.adb.shell)
  })

  it('should notice a SIM card disappearing on refresh', async function() {
    var run = await invokePhone([
      {imei: 'a', iccid: 'one'}
    , {imei: 'a'}
    ], [{'gsm.sim.state': 'ABSENT'}])

    var fresh = await run.properties.refresh()
    expect(fresh).to.deep.equal({imei: 'a'})
  })

  it('should go on without the SIM state when it cannot be read in 10 seconds', async function() {
    var run = await invokePhone([{imei: 'a', iccid: 'one'}, {imei: 'a', iccid: 'two'}], [])
    run.adb.getProperties.callsFake(() => new Promise(() => {}))
    var clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    try {
      var fresh: unknown = null
      run.properties.refresh().then(function(properties) {
        fresh = properties
      })
      await clock.tickAsync(9999)
      expect(fresh).to.equal(null)
      // The agent is asked next, which takes a few more turns
      for (var i = 0; i < 20 && !fresh; ++i) {
        await clock.tickAsync(1)
      }
      expect(fresh).to.deep.equal({imei: 'a', iccid: 'two'})
    }
    finally {
      clock.restore()
    }
  })

  it('should keep refresh available on refreshed values', async function() {
    var run = await invokePhone([
      {imei: 'a', iccid: 'one'}
    , {imei: 'a', iccid: 'two'}
    , {imei: 'a', iccid: 'three'}
    ], [{'gsm.sim.state': 'ABSENT'}, {'gsm.sim.state': 'ABSENT'}])

    var fresh = await run.properties.refresh()
    var fresher = await (fresh as RefreshablePhoneProperties).refresh()
    expect(fresher && fresher.iccid).to.equal('three')
    expect(run.service.getProperties.callCount).to.equal(3)
  })

  it('should ask the agent again when a SIM card appears after startup',
    async function() {
      var run = await invokePhone([
        {imei: 'a'}
      , {imei: 'a'}
      ], [{'gsm.sim.state': 'READY'}], 'iccid=from-agent\n')

      expect(run.adb.shell.called).to.equal(false)
      var fresh = await run.properties.refresh()
      expect(fresh).to.deep.equal({imei: 'a', iccid: 'from-agent'})
      expect(run.adb.shell.callCount).to.equal(1)
    })

  it('should skip the poll when a present SIM card cannot be read',
    async function() {
      var run = await invokePhone([
        {imei: 'a', iccid: 'one'}
      , {imei: 'a'}
      ], [{'gsm.sim.state': 'READY'}])

      var fresh = await run.properties.refresh()
      expect(fresh).to.equal(null)
    })

  ;['UNKNOWN', 'NOT_READY', 'ABSENT,NOT_READY', 'NOT_READY,UNKNOWN']
    .forEach(function(state) {
      it('should skip the poll when the SIM state is ' + state,
        async function() {
          var run = await invokePhone([
            {imei: 'a', iccid: 'one'}
          , {imei: 'a'}
          ], [{'gsm.sim.state': state}])

          var fresh = await run.properties.refresh()
          expect(fresh).to.equal(null)
        })
    })

  ;[{'gsm.sim.state': 'ABSENT'}, {'gsm.sim.state': 'ABSENT,ABSENT'}]
    .forEach(function(simState) {
      it('should report the removal when every slot confirms absence (' +
        simState['gsm.sim.state'] + ')', async function() {
        var run = await invokePhone([
          {imei: 'a', iccid: 'one'}
        , {imei: 'a'}
        ], [simState])

        var fresh = await run.properties.refresh()
        expect(fresh).to.deep.equal({imei: 'a'})
      })
    })

  it('should skip the poll when the SIM state cannot be read',
    async function() {
      var run = await invokePhone([
        {imei: 'a', iccid: 'one'}
      , {imei: 'a'}
      ], [])

      var fresh = await run.properties.refresh()
      expect(fresh).to.equal(null)
    })

  it('should not leak refresh into copies of the properties',
    async function() {
      var run = await invokePhone([{imei: 'a', iccid: 'one'}], [])

      var copy = Object.assign({}, run.properties)
      expect(copy).to.deep.equal({imei: 'a', iccid: 'one'})
      expect('refresh' in copy).to.equal(false)
    })
})
