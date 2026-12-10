import {test, expect} from '@playwright/test'
import {execFile, spawn} from 'child_process'
import {once} from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {promisify} from 'util'
import * as h from './helpers.ts'

const execFileAsync = promisify(execFile)

// The host adb server signs in to devices with its user key, and creates one when it starts.
async function hostAdbPublicKey(env: NodeJS.ProcessEnv) {
  await execFileAsync('adb', ['start-server'], {env})
  const userKey = path.join(os.homedir(), '.android', 'adbkey')
  try {
    return fs.readFileSync(userKey + '.pub', 'utf8').trim()
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
    // Some installations, such as the CI runner, keep only the private half.
    return (await execFileAsync('adb', ['pubkey', userKey], {env})).stdout.trim()
  }
}

test('[check:compose_api] Nginx routes an authenticated request to the API',
  async function({page}) {
    await h.login(page)
    const response = await page.request.get('/api/v1/user')
    expect(response.status()).toBe(200)
    const body = await response.json()
    expect(body.success).toBe(true)
    expect(body.user.email).toBe(h.USER_EMAIL)
  })

test('[check:compose_storage] APK upload, manifest and download cross the storage services',
  async function({request}) {
    const apk = fs.readFileSync(path.resolve(
      __dirname, '../../test-results/compose/STFService.apk'
    ))
    const upload = await request.post('/s/upload/apk', {
      multipart: {
        file: {
          name: 'STFService.apk'
        , mimeType: 'application/vnd.android.package-archive'
        , buffer: apk
        }
      }
    })
    expect(upload.status()).toBe(201)
    const body = await upload.json()
    expect(body.success).toBe(true)
    const href = body.resources.file.href
    const manifest = await request.get(href + '/manifest')
    expect(manifest.status()).toBe(200)
    const metadata = await manifest.json()
    expect(metadata.success).toBe(true)
    expect(metadata.manifest.package).toBe('jp.co.cyberagent.stf')
    const download = await request.get(href)
    expect(download.status()).toBe(200)
    expect(await download.body()).toEqual(apk)
  })

test('[check:compose_storage] the image service fetches and resizes an uploaded PNG',
  async function({request}) {
    const png = fs.readFileSync(path.resolve(
      __dirname, '../../res/common/logo/exports/STF-128.png'
    ))
    const upload = await request.post('/s/upload/image', {
      multipart: {
        file: {name: 'image.png', mimeType: 'image/png', buffer: png}
      }
    })
    expect(upload.status()).toBe(201)
    const body = await upload.json()
    expect(body.success).toBe(true)
    const href = body.resources.file.href
    const original = await request.get(href.replace('/s/image/', '/s/blob/'))
    expect(original.status()).toBe(200)
    expect(await original.body()).toEqual(png)
    const resized = await request.get(href + '?crop=16x16')
    expect(resized.status()).toBe(200)
    const bytes = await resized.body()
    expect(bytes.subarray(0, 8)).toEqual(png.subarray(0, 8))
    expect(bytes.readUInt32BE(16)).toBe(16)
    expect(bytes.readUInt32BE(20)).toBe(16)
  })

// Runs the released stc CLI against the gateway of the adb-gateway profile, through the same
// Nginx entry point as the browser. STC_BIN points at the stc executable.
test('[check:compose_adb_gateway] stc tunnels ADB through the gateway and then turns Remote ADB off'
, async function({page, baseURL}) {
    const stcBin = process.env.STC_BIN
    const serial = process.env.STF_DEVICE_SERIAL
    test.skip(!stcBin || !serial, 'STC_BIN and STF_DEVICE_SERIAL are required')
    const device = '/api/v1/devices/' + encodeURIComponent(serial!) +
      '?fields=serial,owner,remoteConnect,remoteConnectUrl'
    const ownDevice = '/api/v1/user/devices/' + encodeURIComponent(serial!)
    await h.login(page)
    const api = page.request
    const xsrf = (await page.context().cookies()).find(function(cookie) {
      return cookie.name === 'XSRF-TOKEN'
    })
    const headers = xsrf ? {'X-XSRF-TOKEN': decodeURIComponent(xsrf.value)} : {}
    // An earlier spec may still hold the device without the reservation that an ADB tunnel needs.
    await api.delete(ownDevice, {headers})
    // This spec can run first, while the provider's worker is still starting on the device.
    await expect.poll(async function() {
      // A device the provider has not registered yet answers 404 without a device.
      const current = (await (await api.get('/api/v1/devices/' +
        encodeURIComponent(serial!) + '?fields=present,ready,status,owner')).json()).device
      return current?.present === true && current.ready === true && current.status === 3 &&
        current.owner === null
    }, {message: 'the device is ready and free', timeout: 180000, intervals: [1000]}).toBe(true)

    const created = await api.post('/api/v1/user/accessTokens?title=compose-adb-gateway', {headers})
    expect(created.status()).toBe(201)
    const token = (await created.json()).token.id as string
    // Playwright reaches the device through the Compose adb container; stc and its adb client
    // must use the host's own adb server, which can reach the local tunnel port.
    const env = {...process.env}
    delete env.ADB_SERVER_SOCKET
    const publickey = await hostAdbPublicKey(env)
    const key = await api.post('/api/v1/user/adbPublicKeys', {headers, data: {publickey}})
    expect(key.status(), await key.text()).toBe(200)

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stc-'))
    const tokenFile = path.join(directory, 'token')
    fs.writeFileSync(tokenFile, token + '\n', {mode: 0o600})
    const stc = spawn(stcBin!, [
      'adb', 'connect', serial!, '--server', baseURL!, '--token-file', tokenFile
    ], {env})
    let output = ''
    let failed = ''
    // A missing STC_BIN makes spawn fail; record it instead of skipping the cleanup below.
    const exited = once(stc, 'close').catch(function(error) {
      failed = String(error)
    })
    stc.stdout.on('data', function(chunk) {
      output += chunk
    })
    stc.stderr.on('data', function(chunk) {
      output += chunk
    })
    let endpoint: string | undefined
    try {
      await expect.poll(function() {
        endpoint = /Connected \S+ as (127\.0\.0\.1:\d+)/.exec(output)?.[1]
        if (endpoint) {
          return endpoint
        }
        return failed || (stc.exitCode === null ? '' : 'exited: ' + output)
      }, {message: 'stc prints its local ADB endpoint', timeout: 90000})
        .toMatch(/^127\.0\.0\.1:\d+$/)
      const shell = await execFileAsync('adb', [
        '-s', endpoint!, 'shell', 'echo', 'stc-tunnel-ok'
      ], {env})
      expect(shell.stdout.trim()).toBe('stc-tunnel-ok')

      const opened = (await (await api.get(device)).json()).device
      expect(opened.owner?.email).toBe(h.USER_EMAIL)
      expect(opened.remoteConnect).toBe(true)

      await page.goto('/#/devices')
      const badge = page.locator('.mantine-Badge-root', {hasText: /^ADB$/}).first()
      await expect(badge, 'the device list shows the ADB badge').toBeVisible()
      await badge.hover()
      await expect(page.getByText('An stc ADB tunnel is open to this device')).toBeVisible()
    }
    finally {
      stc.kill('SIGINT')
      await Promise.race([exited, new Promise(function(resolve) {
        setTimeout(resolve, 10000)
      })])
      stc.kill('SIGKILL')
      if (endpoint) {
        await execFileAsync('adb', ['disconnect', endpoint], {env}).catch(function() {})
      }
      fs.rmSync(directory, {recursive: true, force: true})
    }

    // The gateway turned Remote ADB on, so it turns it off again; the reservation stays.
    await expect.poll(async function() {
      return (await (await api.get(device)).json()).device.remoteConnect
    }, {message: 'Remote ADB is off after the tunnel closes', timeout: 30000}).toBe(false)
    const closed = (await (await api.get(device)).json()).device
    expect(closed.owner?.email).toBe(h.USER_EMAIL)
    await page.goto('/#/devices')
    await expect(page.locator('.mantine-Badge-root', {hasText: /^ADB$/})).toHaveCount(0)
    await api.delete(ownDevice, {headers})
  })
