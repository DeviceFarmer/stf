import {execFileSync} from 'node:child_process'
import {expect, test} from '@playwright/test'
import {login, SEL, waitForDeviceTile} from './helpers.ts'

const serial = process.env.STF_DEVICE_SERIAL
const delivery = process.env.STF_SCREEN_VIDEO

test.use({video: 'off'})
test.skip(!serial || (delivery !== 'realtime' && delivery !== 'all'),
  'Set STF_DEVICE_SERIAL and STF_SCREEN_VIDEO to test Android video')

test('decodes Android H.264 in the browser and falls back without MediaSource', async({page}) => {
  let screenSocket = ''
  const starts: string[] = []
  page.on('websocket', socket => {
    socket.on('framereceived', ({payload}) => {
      if (payload === 'avc available') {
        screenSocket = socket.url()
      }
      if (typeof payload === 'string' && payload.startsWith('avc start ')) {
        starts.push(payload)
      }
    })
  })
  await page.addInitScript(() => {
    const root = window as Window & {stfVideoFrames?: number; stfImageFrames?: number}
    root.stfVideoFrames = root.stfImageFrames = 0
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function(image, ...args: number[]) {
      if (this.canvas.matches('.device-screen canvas.screen')) {
        const isVideoFrame = typeof VideoFrame === 'function' && image instanceof VideoFrame
        if (image instanceof HTMLVideoElement || isVideoFrame) {
          root.stfVideoFrames! += 1
        }
        else if (image instanceof ImageBitmap) {
          root.stfImageFrames! += 1
        }
      }
      Reflect.apply(draw, this, [image, ...args])
    }
  })
  const videoFrames = () => page.evaluate(() =>
    (window as Window & {stfVideoFrames?: number}).stfVideoFrames ?? 0)
  const imageFrames = () => page.evaluate(() =>
    (window as Window & {stfImageFrames?: number}).stfImageFrames ?? 0)

  await login(page)
  await waitForDeviceTile(page)
  const tile = page.locator(SEL.deviceTiles).filter({
    has: page.locator(`a[href="#/control/${serial}"]`)
  })
  const stop = page.locator(SEL.stopUsing)
  const recent = page.locator('[device-control-key="app_switch"]')
  const home = page.locator('[device-control-key="home"]')
  const waitForVideo = async(ready: () => boolean) => {
    let nextNudge = Date.now()
    await expect.poll(async() => {
      // Older screenrecord versions do not emit a steady stream on a static screen.
      if (!ready() && Date.now() >= nextNudge) {
        nextNudge = Date.now() + 2000
        await recent.click()
      }
      return ready()
    }).toBe(true)
  }
  try {
    await expect(tile.locator(SEL.availableMarker)).toHaveCount(1, {timeout: 60000})
    await tile.locator(SEL.deviceName).first().click()
    await expect(stop).toBeVisible()
    await waitForVideo(() => starts.some(start => start.includes(`"delivery":"${delivery}"`)))
    await expect.poll(videoFrames).toBeGreaterThan(0)
    await home.click()

    const canvas = page.locator(SEL.canvas)
    const frame = () => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL())
    const before = await frame()
    await recent.click()
    await expect.poll(async() => (await frame()) !== before).toBe(true)
    await home.click()

    if (process.env.STF_VIDEO_TEST_ROTATION && serial) {
      execFileSync('adb', [
        '-s', serial, 'shell', 'am', 'start', '-W', '-a', 'android.settings.SETTINGS'
      ])
      const landscape = page.getByRole('button', {name: 'Landscape', exact: true})
      const portrait = page.getByRole('button', {name: 'Portrait', exact: true})
      const isLandscape = () => canvas.evaluate((el: HTMLCanvasElement) => el.width > el.height)
      try {
        await landscape.click()
        await expect.poll(() => starts.some(start => start.includes('"rotation":90'))).toBe(true)
        await expect.poll(isLandscape).toBe(true)
      }
      finally {
        await portrait.click()
      }
    }

    const previousStarts = starts.length
    await page.getByRole('button', {name: 'Hide Screen'}).click()
    await page.getByRole('button', {name: 'Show Screen'}).click()
    await waitForVideo(() => starts.length > previousStarts)

    // The test runner opens a separate client without the browser's session cookie.
    const denied = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(screenSocket)
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error('Unauthorized viewer received no reply'))
      }, 5000)
      ws.addEventListener('open', () => ws.send('avc on'), {once: true})
      ws.addEventListener('message', ({data}) => {
        if (data !== 'avc available' && data !== 'ping') {
          clearTimeout(timeout)
          ws.close()
          resolve(String(data))
        }
      })
    })
    expect(denied).toBe('avc unavailable')

    await page.addInitScript(() => Object.defineProperty(window, 'MediaSource', {value: undefined}))
    await page.reload()
    await expect(stop).toBeVisible()
    await page.locator('[device-control-key="home"]').click()
    await expect.poll(imageFrames).toBeGreaterThan(0)
    expect(await videoFrames()).toBe(0)
  }
  finally {
    if (await stop.isVisible()) {
      await stop.click()
    }
  }
})
