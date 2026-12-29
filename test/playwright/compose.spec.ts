import {test, expect} from '@playwright/test'
import type {Page} from '@playwright/test'
import {execFile, spawn} from 'child_process'
import {once} from 'events'
import fs from 'fs'
import http from 'http'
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

// The status that a browser with these cookies gets when it opens the screen. 101 is success.
function openScreen(url: string, origin: string, cookie: string) {
  return new Promise<number>(function(resolve, reject) {
    const request = http.get(url.replace(/^ws:/, 'http:'), {
      agent: false
    , timeout: 15000
    , headers: {
        Connection: 'Upgrade'
      , Upgrade: 'websocket'
      , 'Sec-WebSocket-Version': '13'
      , 'Sec-WebSocket-Key': Buffer.alloc(16).toString('base64')
      , Origin: origin
      , ...(cookie ? {Cookie: cookie} : {})
      }
    })
    request.on('upgrade', function(response, socket) {
      socket.destroy()
      resolve(response.statusCode!)
    })
    request.on('response', function(response) {
      response.destroy()
      resolve(response.statusCode!)
    })
    request.on('timeout', () => request.destroy(new Error('no answer to the screen request')))
    request.on('error', reject)
  })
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
    const headers = await h.xsrfHeaders(page)
    // An earlier spec may still hold the device without the reservation that an ADB tunnel needs.
    await api.delete(ownDevice, {headers})
    // This spec can run first, while the provider's worker is still starting on the device.
    await h.waitUntilFree(page, serial!)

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

// Without the --screen-access-* options of the provider everybody gets the screen.
test('[check:compose_screen_access] only the user of the device can open its screen',
  async function({page, browser, baseURL}) {
    const serial = process.env.STF_DEVICE_SERIAL
    test.skip(!serial, 'STF_DEVICE_SERIAL is required')
    test.setTimeout(300000)
    const ownDevice = '/api/v1/user/devices/' + encodeURIComponent(serial!)
    const cookies = async(of: Page) => (await of.context().cookies(baseURL!))
      .map(cookie => cookie.name + '=' + cookie.value).join('; ')
    const otherContext = await browser.newContext({baseURL: baseURL!})
    await h.login(page)
    const headers = await h.xsrfHeaders(page)
    try {
      const other = await otherContext.newPage()
      await h.login(other, h.OTHER_USER)
      await h.waitUntilFree(page, serial!)
      // Manual, because everybody who sees a device in automated use may watch it.
      const claim = await page.request.post('/api/v1/user/devices', {
        headers, data: {serial, usage: 'manual'}
      })
      expect(claim.status(), await claim.text()).toBe(200)

      // Seen by the other user, so that is not what the refusal is about.
      const {device} = await (await other.request.get('/api/v1/devices/' +
        encodeURIComponent(serial!))).json()
      const url = device.display.url as string
      expect(await openScreen(url, baseURL!, await cookies(page)), 'the user of the device')
        .toBe(101)
      expect(await openScreen(url, baseURL!, await cookies(other)), 'another user').toBe(403)
      expect(await openScreen(url, baseURL!, ''), 'a visitor without a session').toBe(403)
    }
    finally {
      await page.request.delete(ownDevice, {headers, timeout: h.RELEASE_TIMEOUT})
      await otherContext.close()
    }
  })
