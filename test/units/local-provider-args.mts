import {once} from 'node:events'
import net from 'node:net'
import os from 'node:os'

import {expect} from 'chai'
import yargs from 'yargs'

import * as adbGateway from '../../lib/cli/adb-gateway/index.js'
import * as local from '../../lib/cli/local/index.js'
import * as device from '../../lib/cli/device/index.js'
import * as provider from '../../lib/cli/provider/index.js'

function parse(module: any, args: (string | number)[]): any {
  let parsed: any
  yargs(args.map(String))
    .exitProcess(false)
    .fail((message: string, error: Error) => {
      throw error || new Error(message)
    })
    .command(module.command, module.describe, module.builder, (argv: any) => {
      parsed = argv
    })
    .parseSync()
  return parsed
}

function providerArgv(localArgs: string[]): any {
  const args = local.providerArgs(parse(local, ['local'].concat(localArgs)))
  return parse(provider, args)
}

function providerSerials(localArgs: string[]): (string | number)[] {
  return providerArgv(localArgs).serial
}

describe('stf local provider args', function() {
  it('preserves explicit provider names, even when they match the hostname', function() {
    expect(parse(local, ['local', '--provider', os.hostname()]).provider).to.equal(os.hostname())
    expect(parse(local, ['local', '--no-provider']).provider).to.equal(false)
  })

  it('should pass the serial filter through with default options', function() {
    expect(providerSerials(['emulator-5554'])).to.deep.equal(['emulator-5554'])
  })

  it('should keep the serial filter when cleanup folders are given', function() {
    const args = ['emulator-5554', 'emulator-5556', '--cleanup-folder', '/data/local/tmp']
    expect(providerSerials(args)).to.deep.equal(['emulator-5554', 'emulator-5556'])
  })

  it('should handle every device when no serial is given', function() {
    expect(providerSerials(['--no-screen-reset'])).to.deep.equal([])
  })

  it('should pass --cleanup-restore-settings through, which is off by default', function() {
    expect(providerArgv(['emulator-5554']).cleanupRestoreSettings).to.equal(false)
    const argv = providerArgv(['emulator-5554', '--cleanup-restore-settings'])
    expect(argv.serial).to.deep.equal(['emulator-5554'])
    expect(argv.cleanupRestoreSettings).to.equal(true)
  })

  it('should pass the screen codec and scrcpy-server through', function() {
    const argv = providerArgv([
      'emulator-5554', '--screen-codec', 'jpeg', '--scrcpy-server', '/opt/scrcpy-server'
    ])
    expect(argv.serial).to.deep.equal(['emulator-5554'])
    expect(argv.screenCodec).to.equal('jpeg')
    expect(argv.scrcpyServer).to.equal('/opt/scrcpy-server')
  })

  it('should offer the sound of devices only when asked to', function() {
    expect(providerArgv(['emulator-5554']).deviceAudio).to.equal(false)
    expect(providerArgv(['emulator-5554', '--device-audio']).deviceAudio).to.equal(true)
  })

  it('should default to auto codec without a scrcpy-server', function() {
    const saved = process.env.STF_SCRCPY_SERVER
    delete process.env.STF_SCRCPY_SERVER
    try {
      const argv = providerArgv(['emulator-5554'])
      expect(argv.screenCodec).to.equal('auto')
      expect(argv.scrcpyServer).to.be.undefined
      expect(argv.screenH264BitRate).to.equal(4000000)
      expect(argv.screenH264MaxFps).to.equal(60)
      expect(argv.screenH264KeyframeInterval).to.be.undefined
    }
    finally {
      if (typeof saved === 'string') {
        process.env.STF_SCRCPY_SERVER = saved
      }
    }
  })
})

describe('stf local ADB gateway args', function() {
  function gatewayArgs(...args: string[]) {
    return local.adbGatewayArgs(parse(local, ['local', '--provider', 'lab-1'].concat(args)))
  }

  it('should be off by default', function() {
    expect(parse(local, ['local']).adbGateway).to.equal(false)
  })

  for (const extra of [[], ['--provider']]) {
    const option = extra.length ? 'with a bare --provider' : 'without --provider'
    it('keeps the gateway and Android on the same host ' + option, function() {
      const hostname = os.hostname
      const saved = process.env.STF_LOCAL_PROVIDER
      delete process.env.STF_LOCAL_PROVIDER
      os.hostname = () => 'lab.local'
      try {
        const argv = parse(local, ['local', '--adb-gateway', ...extra])
        // The hostname can change between initial validation and starting either unit.
        local.adbGatewayArgs(argv)
        os.hostname = () => 'other.local'
        const gateway = parse(adbGateway, local.adbGatewayArgs(argv))
        expect(gateway.provider[0]).to.match(/^lab\.local=/)
        expect(parse(provider, local.providerArgs(argv)).name).to.equal('lab.local')
      }
      finally {
        os.hostname = hostname
        if (typeof saved === 'string') {
          process.env.STF_LOCAL_PROVIDER = saved
        }
      }
    })
  }

  it('uses the provider name from the environment for both units', function() {
    const saved = process.env.STF_LOCAL_PROVIDER
    try {
      process.env.STF_LOCAL_PROVIDER = 'test-lab'
      const argv = parse(local, ['local', '--adb-gateway'])
      const gateway = parse(adbGateway, local.adbGatewayArgs(argv))
      expect(gateway.provider[0]).to.match(/^test-lab=/)
      expect(parse(provider, local.providerArgs(argv)).name).to.equal('test-lab')
    }
    finally {
      if (typeof saved === 'string') {
        process.env.STF_LOCAL_PROVIDER = saved
      }
      else {
        delete process.env.STF_LOCAL_PROVIDER
      }
    }
  })

  it('should point the gateway at the local units', function() {
    const argv = parse(adbGateway, gatewayArgs('--port', '8100', '--api-port', '8106'
    , '--adb-gateway-port', '8107', '--provider-min-port', '8400', '--provider-max-port', '8500'))
    expect(argv.listen).to.equal('127.0.0.1:8107')
    expect(argv.stfUrl).to.equal('http://127.0.0.1:8106/')
    expect(argv.publicUrl).to.equal('http://localhost:8100/')
    expect(argv.provider).to.deep.equal(['lab-1=127.0.0.1:8400-8500'])
  })

  it('should accept another address only behind HTTPS', function() {
    expect(() => gatewayArgs('--public-ip', '192.0.2.1'))
      .to.throw(/cannot serve http:\/\/192\.0\.2\.1:7100\/.*loopback/)
    expect(parse(adbGateway, gatewayArgs('--public-ip', '192.0.2.1'
    , '--app-url', 'https://stf.example.org/')).publicUrl).to.equal('https://stf.example.org/')
  })

  it('should refuse a missing provider and a name the gateway does not accept', function() {
    expect(() => local.adbGatewayArgs(parse(local, ['local', '--no-provider'])))
      .to.throw(/local Android provider/)
    expect(() => local.adbGatewayArgs(parse(local, ['local', '--provider', 'my mac'])))
      .to.throw(/--provider name/)
  })

  it('should refuse ports the gateway does not accept', function() {
    // Devices get every fourth port from the second one on for Remote ADB
    expect(() => gatewayArgs('--provider-min-port', '5036', '--provider-max-port', '5100'))
      .to.throw(/cannot use --provider-min-port 5036 with --provider-max-port 5100: .*not 5037/)
    expect(() => gatewayArgs('--provider-min-port', '5037', '--provider-max-port', '5100'))
      .to.not.throw()
    expect(() => gatewayArgs('--provider-min-port', '7400', '--provider-max-port', '7402'))
      .to.throw(/--provider-max-port 7402: .*at least one device/)
    expect(() => gatewayArgs('--adb-gateway-port', '70000'))
      .to.throw(/cannot use --adb-gateway-port 70000: The listen port must be a TCP port/)
    expect(() => gatewayArgs('--api-port', '70000'))
      .to.throw(/cannot use --api-port 70000: .*must be a TCP port/)
  })

  it('should leave the signals to the handlers of stf local', function() {
    const before = process.listenerCount('SIGTERM')
    gatewayArgs()
    expect(process.listenerCount('SIGTERM')).to.equal(before)
  })
})

describe('stf local port check', function() {
  const servers: net.Server[] = []

  async function listen(host?: string) {
    const server = net.createServer()
    servers.push(server)
    server.listen({port: 0, host})
    await once(server, 'listening')
    return (server.address() as net.AddressInfo).port
  }

  // Port 0 is always free, so that the defaults do not depend on what else runs here
  function busyPorts(...args: (string | number)[]) {
    const defaults = parse(local, ['local'])
    const free = Object.keys(defaults).flatMap(option => {
      if (/^bind-/.test(option)) {
        return ['--' + option, 'tcp://127.0.0.1:0']
      }
      return /-port$/.test(option) && !/^(adb|poorxy|provider-.*)-port$/.test(option) ?
        ['--' + option, 0] : []
    }).filter((_, index, all) => !args.includes(all[index - index % 2]!))
    return local.busyPorts(parse(local, ['local', ...args.includes('--port') ? [] : ['--port', 0]
    , ...free, ...args]))
  }

  afterEach(async function() {
    await Promise.all(servers.splice(0).map(server => {
      server.close()
      return once(server, 'close')
    }))
  })

  it('should name every option whose port is in use', async function() {
    const [port, api, pub] = [await listen(), await listen(), await listen('127.0.0.1')]
    expect(await busyPorts('--port', port, '--api-port', api, '--bind-dev-pub'
    , 'tcp://127.0.0.1:' + pub)).to.have.members([
      '--port ' + port, '--api-port ' + api, '--bind-dev-pub tcp://127.0.0.1:' + pub
    ])
  })

  it('should find two options with the same port, and leave the ports free', async function() {
    // Below the range the system picks port 0 from, or one of the other options could get this port
    let port = 20000
    while ((await busyPorts('--port', port)).length) {
      port++
    }
    expect(await busyPorts('--app-port', port, '--auth-port', port)).to.have.length(1)
    expect(await busyPorts('--app-port', port)).to.deep.equal([])
  })

  it('should check the ADB gateway port only when the gateway is on', async function() {
    const port = await listen('127.0.0.1')
    expect(await busyPorts('--adb-gateway-port', port)).to.deep.equal([])
    expect(await busyPorts('--adb-gateway', '--adb-gateway-port', port))
      .to.deep.equal(['--adb-gateway-port ' + port])
  })

  it('should ignore the ADB server, the device ports and what it cannot check', async function() {
    const port = await listen()
    expect(await busyPorts('--adb-port', port, '--provider-min-port', port
    , '--provider-max-port', port, '--bind-dev-pub', 'ipc:///tmp/stf', '--api-port', 70000))
      .to.deep.equal([])
  })
})

describe('--screen-h264-keyframe-interval', function() {
  const units: Array<[string, any, string[]]> = [
    ['provider', provider, [
      'provider', '--connect-push', 'tcp://127.0.0.1:7116', '--connect-sub', 'tcp://127.0.0.1:7114'
    , '--storage-url', 'http://localhost:7100/'
    ]]
  , ['device', device, [
      'device', '--serial', 'emulator-5554', '--provider', 'p', '--public-ip', '127.0.0.1'
    , '--connect-port', '1', '--screen-port', '2', '--vnc-port', '3'
    , '--connect-push', 'tcp://127.0.0.1:7116', '--connect-sub', 'tcp://127.0.0.1:7114'
    , '--storage-url', 'http://localhost:7100/'
    ]]
  ]
  for (const [name, module, base] of units) {
    it(`${name} accepts a positive integer and is unset by default`, function() {
      expect(parse(module, base).screenH264KeyframeInterval).to.be.undefined
      expect(parse(module, base.concat('--screen-h264-keyframe-interval', '5'))
        .screenH264KeyframeInterval).to.equal(5)
    })

    for (const value of ['0', '-1', '2.5', 'abc']) {
      it(`${name} rejects ${value}`, function() {
        expect(() => parse(module, base.concat('--screen-h264-keyframe-interval', value)))
          .to.throw(/positive integer/)
      })
    }
  }
})
