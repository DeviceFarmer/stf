import assert from 'node:assert/strict'
import {execFileSync, spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {access, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'

import {StfAccess} from '../../lib/units/adb-gateway/access.js'
import {createGateway} from '../../lib/units/adb-gateway/gateway.js'

const cliPath = process.env.STC_CLI_PATH

function packet(command: string, arg0: number, arg1: number, value = ''): Buffer {
  const body = Buffer.from(value)
  const data = Buffer.alloc(24 + body.length)
  data.write(command, 0, 'ascii')
  data.writeUInt32LE(arg0, 4)
  data.writeUInt32LE(arg1, 8)
  data.writeUInt32LE(body.length, 12)
  data.writeUInt32LE((data.readUInt32LE(0) ^ 0xffffffff) >>> 0, 20)
  body.copy(data, 24)
  return data
}

async function listen(server: net.Server): Promise<number> {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as net.AddressInfo).port
}

async function waitFor<T>(check: () => T | Promise<T>): Promise<NonNullable<T>> {
  const deadline = Date.now() + 5000
  for (;;) {
    const result = await check()
    if (result) {
      return result
    }
    assert.ok(Date.now() < deadline, 'Timed out waiting for the CLI or ADB fixture')
    await delay(20)
  }
}

test('standalone stc connects through the gateway and rolls back a failed startup',
  {timeout: 30000}, async t => {
    assert.ok(cliPath, 'Set STC_CLI_PATH to the built stc entry point (dist/stc.mjs)')
    const entry = pathToFileURL(await realpath(cliPath))
    const {main} = await import(new URL('./cli.mjs', entry).href)
    const {listAdbDevices, connectTunnel} = await import(new URL('./client.mjs', entry).href)
    const directory = await mkdtemp(join(tmpdir(), 'stf-adb-https-'))
    t.after(() => rm(directory, {recursive: true, force: true}))
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'
      , '-subj', '/CN=STF gateway interop', '-addext', 'subjectAltName=IP:127.0.0.1'
      , '-keyout', join(directory, 'key.pem'), '-out', join(directory, 'cert.pem')
    ], {stdio: 'ignore'})

    const token = 'isolated-stf-user-credential'
    const internalToken = randomBytes(32).toString('hex')
    const state = {reserved: false, started: false, keyRegistered: false, apiChecks: 0
      , rollbacks: 0}
    const owner = {email: 'developer@example.test', group: 'user-group'
      , reservationId: 'adb-reservation'}
    const backendPackets: string[] = []
    const peers = new Set<net.Socket>()
    const backend = net.createServer(socket => {
      peers.add(socket)
      socket.once('close', () => peers.delete(socket))
      socket.on('error', () => {})
      let buffer = Buffer.alloc(0)
      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk])
        while (buffer.length >= 24) {
          const length = buffer.readUInt32LE(12)
          if (buffer.length < 24 + length) {
            return
          }
          const frame = buffer.subarray(0, 24 + length)
          buffer = buffer.subarray(24 + length)
          const command = frame.toString('ascii', 0, 4)
          backendPackets.push(command)
          if (command === 'CNXN') {
            socket.write(packet('CNXN', 0x01000000, 65535, 'device::ro.product.model=Fixture;\0'))
          }
          else if (command === 'OPEN') {
            assert.equal(frame.subarray(24).toString(), 'shell:echo verified-tunnel\0')
            socket.write(packet('OKAY', 1, frame.readUInt32LE(4)))
            socket.write(packet('WRTE', 1, frame.readUInt32LE(4), 'verified-tunnel\n'))
          }
        }
      })
    })
    const backendPort = await listen(backend)
    t.after(async() => {
      for (const socket of peers) {
        socket.destroy()
      }
      await new Promise<void>(resolve => backend.close(() => resolve()))
    })

    const api = http.createServer((request, response) => {
      assert.equal(request.headers.authorization, `Bearer ${token}`)
      state.apiChecks++
      response.setHeader('Content-Type', 'application/json')
      const device = {
        serial: 'ANDROID-FIXTURE', marketName: 'Fixture phone', platform: 'Android', present: true
      , status: 3, ready: true
      , owner: state.reserved ? owner : null
      , channel: 'device-worker', provider: {name: 'fixture-provider', channel: 'provider-worker'}
      , remoteConnect: state.started, remoteConnectUrl: `stf.example.test:${backendPort}`
      }
      let data: object
      if (request.url === '/api/v1/user') {
        data = {user: {email: owner.email
          , adbKeys: state.keyRegistered ? [{fingerprint: Array(16).fill('01').join(':')}] : []}}
      }
      else if (request.url?.startsWith('/api/v1/devices?fields=')) {
        data = {devices: [device]}
      }
      else if (request.method === 'POST' && request.url?.endsWith('/adbReservation')) {
        assert.equal(state.reserved, false)
        state.reserved = true
        data = {owner, deviceChannel: device.channel}
      }
      else if (request.method === 'POST' && request.url?.endsWith('/remoteConnect')) {
        assert.equal(state.reserved, true)
        state.started = true
        data = {remoteConnectUrl: device.remoteConnectUrl}
      }
      else if (request.method === 'DELETE' &&
          request.url?.startsWith(`/api/v1/user/devices/${device.serial}?`)) {
        const {searchParams} = new URL(request.url, 'http://127.0.0.1')
        assert.equal(searchParams.get('reservationId'), owner.reservationId)
        assert.equal(searchParams.get('deviceChannel'), device.channel)
        assert.equal(state.reserved, true)
        state.reserved = false
        state.rollbacks++
        data = {}
      }
      else if (request.url === `/api/v1/user/devices/${device.serial}` && !state.reserved) {
        response.writeHead(403).end(JSON.stringify({success: false}))
        return
      }
      else {
        data = {device}
      }
      response.end(JSON.stringify({success: true, ...data}))
    })
    const apiPort = await listen(api)
    t.after(() => new Promise<void>(resolve => {
      api.close(() => resolve())
      api.closeAllConnections()
    }))

    let gateway: ReturnType<typeof createGateway> | undefined
    const publicRoute = (request: http.IncomingMessage) => request.url?.startsWith('/adb-tunnel/')
    const certificate = await readFile(join(directory, 'cert.pem'))
    const frontend = https.createServer({
      key: await readFile(join(directory, 'key.pem')), cert: certificate
    }, (request, response) => {
      if (!publicRoute(request)) {
        response.writeHead(404).end()
        return
      }
      gateway!.server.emit('request', request, response)
    })
    frontend.on('upgrade', (request, socket, head) => {
      if (!publicRoute(request)) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
      gateway!.server.emit('upgrade', request, socket, head)
    })
    frontend.on('connection', socket => {
      peers.add(socket)
      socket.once('close', () => peers.delete(socket))
    })
    const port = await listen(frontend)
    const server = `https://127.0.0.1:${port}`
    gateway = createGateway({
      access: new StfAccess({stfUrl: `http://127.0.0.1:${apiPort}`
        , providers: {'fixture-provider': {host: '127.0.0.1', adbPorts: [backendPort]}}})
    , publicUrl: server, internalToken, pollMs: 25
    })
    const privatePort = await listen(gateway.server)
    t.after(async() => {
      await gateway!.close()
      frontend.closeAllConnections()
      await new Promise<void>(resolve => frontend.close(() => resolve()))
    })

    const caFile = join(directory, 'cert.pem')
    const serial = 'ANDROID-FIXTURE'
    const tokenFile = join(directory, 'token')
    const endpointFile = join(directory, 'adb-endpoint')
    const adb = join(directory, 'adb')
    await writeFile(tokenFile, token, {mode: 0o600})
    // The executable hands the loopback endpoint to the test's in-process SDK daemon fixture.
    // Keep that daemon socket open until the gateway observes the STF release.
    await writeFile(adb, `#!/bin/sh
case "$1" in
  version) printf 'Android Debug Bridge version 1.0.41\\n' ;;
  -H)
    if [ "$5" = connect ]; then
      printf '%s\\n' "$6" > "$STF_TEST_ADB_ENDPOINT_FILE"
      printf 'connected to %s\\n' "$6"
    else
      [ "$5" = disconnect ]
    fi
    ;;
  *) exit 1 ;;
esac
`, {mode: 0o700})

    const cliArgs = [cliPath, 'adb', 'connect', serial, '--server', server
      , '--token-file', tokenFile
      , '--ca-file', caFile, '--adb', adb]
    const env = {...process.env, STF_TEST_ADB_ENDPOINT_FILE: endpointFile
      , ANDROID_USER_HOME: directory}
    function connect(extraArgs: string[] = []) {
      const child = spawn(process.execPath, [...cliArgs, ...extraArgs],
        {env, stdio: ['ignore', 'pipe', 'pipe']})
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdout += chunk
      })
      child.stderr.setEncoding('utf8').on('data', chunk => {
        stderr += chunk
      })
      const result = once(child, 'close').then(([code]) => ({code, stdout, stderr}))
      t.after(async() => {
        child.kill('SIGTERM')
        await result
      })
      return {result, get stdout() {
        return stdout
      }}
    }

    const devices = async() => {
      let output = ''
      await main(['adb', 'list', '--ca-file', caFile], {
        readLogin: async() => ({server, token, email: owner.email})
        , listAdbDevices
        , connectTunnel
        , print: (message: string) => {
          output += message
        }
      })
      return output
    }
    assert.equal(await devices(), `SERIAL\tDEVICE\tSTATUS\n${serial}\tFixture phone\tAvailable\n`)
    assert.equal(state.reserved, false)
    assert.equal(state.started, false)
    const missingKey = await connect().result
    assert.equal(missingKey.code, 1)
    assert.match(missingKey.stderr, /no registered ADB key.*Settings > Keys > ADB Keys/)
    await assert.rejects(access(endpointFile), {code: 'ENOENT'})
    assert.equal(state.reserved, false)
    assert.equal(state.started, false)
    state.keyRegistered = true

    const cli = connect()
    const endpoint = await Promise.race([
      waitFor(async() => (await readFile(endpointFile, 'utf8').catch(error => {
        if (error.code === 'ENOENT') {
          return ''
        }
        throw error
      })).trim())
    , cli.result.then(result => {
      throw new Error(`stc exited early: ${result.stderr}`)
    })
    ])
    assert.match(endpoint, /^127\.0\.0\.1:[1-9]\d{0,4}$/)
    const local = net.createConnection({host: '127.0.0.1', port: Number(endpoint.split(':')[1])})
    peers.add(local)
    local.once('close', () => peers.delete(local))
    local.on('error', () => {})
    const received: Buffer[] = []
    local.on('data', (data: Buffer) => received.push(data))
    await once(local, 'connect')
    local.write(packet('CNXN', 0x01000000, 65535, 'host::features=\0'))
    await waitFor(() => cli.stdout.includes(`Connected ${serial} as ${endpoint}`))
    await waitFor(() => Buffer.concat(received).includes(Buffer.from('device::')))
    local.write(packet('OPEN', 1, 0, 'shell:echo verified-tunnel\0'))
    await waitFor(() => Buffer.concat(received).includes(Buffer.from('verified-tunnel\n')))
    assert.deepEqual(backendPackets, ['CNXN', 'OPEN'])
    assert.equal(state.started, true)
    assert.ok(state.apiChecks >= 9)
    assert.equal(await devices(),
      `SERIAL\tDEVICE\tSTATUS\n${serial}\tFixture phone\tReserved by you\n`)
    const statusUrl = `http://127.0.0.1:${privatePort}/internal/v1/active`
    const userStatus = await fetch(statusUrl, {headers: {Authorization: `Bearer ${token}`}})
    assert.equal(userStatus.status, 401)
    assert.doesNotMatch(await userStatus.text(), /developer@example\.test|adb-reservation/)
    const active = async() => {
      const response = await fetch(statusUrl, {headers: {Authorization: `Bearer ${internalToken}`}})
      assert.equal(response.status, 200)
      return response.json()
    }
    assert.deepEqual(await active(),
      {devices: [{serial, ownerEmail: owner.email, reservationId: owner.reservationId}]})
    const publicStatus = await new Promise<number | undefined>((resolve, reject) => {
      https.get(new URL('/internal/v1/active', server), {
        ca: certificate
        , headers: {Authorization: `Bearer ${internalToken}`}
      }, response => {
        response.resume()
        resolve(response.statusCode)
      }).once('error', reject)
    })
    assert.equal(publicStatus, 404)

    state.reserved = false
    const result = await cli.result
    assert.equal(result.code, 1)
    assert.match(result.stderr, /STF tunnel stream closed/)
    assert.deepEqual(await active(), {devices: []})
    assert.equal(state.rollbacks, 0)

    const busy = net.createServer()
    const busyPort = await listen(busy)
    t.after(() => new Promise<void>(resolve => busy.close(() => resolve())))
    const failed = await connect(['--local-port', String(busyPort)]).result
    assert.equal(failed.code, 1)
    assert.match(failed.stderr, /Cannot open the local ADB listener/)
    await waitFor(() => state.rollbacks === 1)
    assert.equal(state.reserved, false)
    assert.deepEqual(await active(), {devices: []})
  })
