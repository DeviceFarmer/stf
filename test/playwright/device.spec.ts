//
// Tests that need a real (emulated) device attached to stf local.
//
// Skipped entirely unless STF_DEVICE_SERIAL is set, so the same suite runs in
// the device-less integration job.
//
// Test titles carry a [check:<key>] tag; .github/scripts/playwright-checks.mts
// turns those into the per-Android-version columns of the PR report.
//

import {execFileSync} from 'child_process'
import crypto from 'crypto'
import fs from 'fs'

import {test, expect} from '@playwright/test'
import type {Page} from '@playwright/test'
import {h264Failure} from './h264-log.mts'
import * as h from './helpers.ts'

const SERIAL = process.env.STF_DEVICE_SERIAL

test.describe('STF against a real device', function() {
  // No retries. In serial mode a retry reruns the whole group, and by then this
  // user already holds the device, so the tile reads state-using instead of
  // state-available. A late touch or shell failure would come back looking like
  // a failure at the claim layer, which defeats the point of the layered report.
  test.describe.configure({mode: 'serial', retries: 0})
  test.skip(!SERIAL, 'STF_DEVICE_SERIAL is not set')

  let page: Page

  test.beforeAll(async function({browser}, testInfo) {
    const context = await browser.newContext({
      viewport: {width: 1600, height: 1000}
      // browser.newContext does not inherit the config's `use` options, so the
      // recording has to be asked for here. One video covers the whole group,
      // since the context outlives the individual tests.
    , recordVideo: {
        dir: testInfo.outputPath('session')
      , size: {width: 1280, height: 800}
      }
    })
    page = await context.newPage()
    await h.trackScreenSocket(page)
    await h.login(page)
    // Start on minicap, or a stf with scrcpy-server would stream H.264 from the
    // first test on and nothing would cover minicap. The H.264 test lifts this.
    await page.evaluate(function() {
      localStorage.setItem('stf.screenCodec', 'jpeg')
    })
  })

  test.afterAll(async function() {
    if (page) {
      await page.context().close()
    }
  })

  test('[check:stf_device_present] the device shows up in the device list',
    async function() {
      await page.goto('/#/devices')
      await h.waitForDeviceTile(page)

      const tile = page.locator(h.SEL.deviceTiles).filter({
        has: page.locator('a[href="#/control/' + SERIAL + '"]')
      })
      await expect(tile, 'a tile for ' + SERIAL).toHaveCount(1, {
        timeout: 180000
      })
      await expect(tile.locator('.device-name')).not.toHaveText('')
    })

  test('[check:stf_device_usable] the device can be claimed with Use',
    async function() {
      const tile = page.locator(h.SEL.deviceTiles).filter({
        has: page.locator('a[href="#/control/' + SERIAL + '"]')
      })

      // state-available means STF has it present, ready and unclaimed.
      // Anything else (preparing, offline, unauthorized) is not usable.
      await expect(
        tile.locator(h.SEL.availableMarker)
      , 'STF offers ' + SERIAL + ' as available'
      ).toHaveCount(1, {timeout: 240000})

      await tile.locator(h.SEL.deviceName).first().click()

      await page.waitForURL(new RegExp('#/control/'), {timeout: 90000})
      await expect(page.locator(h.SEL.screen)).toBeVisible({timeout: 60000})

      // Stop Using only renders once the group invite went through, so this is
      // the proof that we actually hold the device rather than just landing on
      // its page.
      await expect(
        page.locator(h.SEL.stopUsing)
      , 'the device was handed over to us'
      ).toBeVisible({timeout: 90000})

      // Force Native, otherwise a persisted Web setting removes the shell.
      const toggle = page.locator(h.SEL.nativeToggle)
      if (await toggle.count()) {
        await toggle.click()
      }
    })

  test('[check:screen_stream] minicap frames reach the browser canvas',
    async function() {
      const canvas = page.locator(h.SEL.canvas)
      await expect(canvas).toBeVisible({timeout: 60000})

      // The canvas keeps its default 300x150 intrinsic size until the first
      // frame is decoded, so any other size is the frames-arrived signal. Do
      // not compare against a width, some AVDs are only 320px wide.
      //
      // minicap runs with -S (skip frames when nothing changes), and the
      // emulator boots with animations disabled. On API 31+ (VirtualDisplay +
      // ImageReader), if the launcher is already static when minicap attaches,
      // no buffer is emitted until SurfaceFlinger composites a change. Nudge
      // the screen periodically if no initial frame has arrived after 5s.
      let nextNudge = Date.now() + 5000
      await expect.poll(async function() {
        const size = await canvas.evaluate(function(el: HTMLCanvasElement) {
          return el.width + 'x' + el.height
        })
        if (size === '300x150' && Date.now() >= nextNudge) {
          nextNudge = Date.now() + 10000
          await h.nudgeScreen(page)
        }
        return size
      }, {timeout: 120000, message: 'canvas never received a frame'})
        .not.toBe('300x150')

      await expect(page.locator(h.SEL.screen), 'the frames come from minicap')
        .toHaveAttribute('data-screen-codec', 'jpeg')
      await expect(page.locator(h.SEL.screenError)).toHaveCount(0)

      // One frame is not a stream. Nudge the device so the picture has to
      // change, then confirm the pixels really did.
      const before = await canvas.evaluate(function(el: HTMLCanvasElement) {
        return el.toDataURL()
      })
      await h.nudgeScreen(page, 2500)

      await expect.poll(async function() {
        const now = await canvas.evaluate(function(el: HTMLCanvasElement) {
          return el.toDataURL()
        })
        return now !== before
      }, {timeout: 60000, message: 'canvas pixels never changed'})
        .toBeTruthy()
    })

  test('[check:touch_roundtrip] a tap in the browser becomes a touch on the device',
    async function({}, testInfo) {
      const ranges = await h.touchAxisRanges(SERIAL)
      let positions: h.TouchPositions = {device: null, x: [], y: []}
      let fractions: h.Fractions | null = null
      const recorder = h.recordDeviceScreen(SERIAL)
      const capture = h.captureInputEvents(SERIAL)
      try {
        await page.waitForTimeout(1000)

        await h.tapDeviceScreen(page, 0.5, 0.5)
        await page.waitForTimeout(2000)

        const log = await capture.stop()
        expect(
          h.isPermissionProblem(log) || h.isCaptureBroken(log)
        , 'the getevent capture itself did not work, so this says nothing ' +
          'about touch:\n' + log.slice(0, 2000)
        ).toBeFalsy()
        expect(
          h.hasTouchEvents(log)
        , 'getevent saw no touch events on ' + SERIAL + ' during the tap:\n' +
          log.slice(0, 2000)
        ).toBeTruthy()

        positions = h.parseTouchPositions(log)
        fractions = h.toFractions(positions, ranges)

        // A tap that reached /dev/input proves minitouch ran. It does not prove
        // the coordinates survived the browser -> canvas -> minitouch transform,
        // and a transform that collapses every gesture onto an edge would still
        // pass the check above.
        expect(
          positions.x.length && positions.y.length
        , 'the tap produced no absolute position on either axis:\n' +
          log.slice(0, 2000)
        ).toBeTruthy()

        if (fractions) {
          expect(
            fractions.x[0]
          , 'the tap was aimed at the middle but landed at x=' + fractions.x[0]
          ).toBeCloseTo(0.5, 1)
          expect(
            fractions.y[0]
          , 'the tap was aimed at the middle but landed at y=' + fractions.y[0]
          ).toBeCloseTo(0.5, 1)
        }
        else {
          console.log('axis ranges unknown on ' + SERIAL + ', tap position ' +
            'checked for presence but not for where it landed')
        }
      }
      finally {
        await h.attachCapture(
          testInfo, 'getevent-tap', capture
        , h.describeGesture(positions, fractions, 'tap at 0.5, 0.5')
        )
        await h.saveRecording(recorder, testInfo, 'device-tap')
      }
    })

  test('[check:touch_roundtrip] a swipe in the browser becomes motion on the device',
    async function({}, testInfo) {
      const ranges = await h.touchAxisRanges(SERIAL)
      let positions: h.TouchPositions = {device: null, x: [], y: []}
      let fractions: h.Fractions | null = null
      const recorder = h.recordDeviceScreen(SERIAL)
      const capture = h.captureInputEvents(SERIAL)
      try {
        await page.waitForTimeout(1000)

        await h.swipeDeviceScreen(page, [0.5, 0.75], [0.5, 0.25])
        await page.waitForTimeout(2000)

        const log = await capture.stop()
        expect(
          h.isPermissionProblem(log) || h.isCaptureBroken(log)
        , 'the getevent capture itself did not work, so this says nothing ' +
          'about touch:\n' + log.slice(0, 2000)
        ).toBeFalsy()
        const moves = (log.match(/ABS_MT_POSITION_Y|ABS_Y/g) || []).length
        expect(
          moves
        , 'getevent saw ' + moves + ' motion events during the swipe:\n' +
          log.slice(0, 2000)
        ).toBeGreaterThan(1)

        positions = h.parseTouchPositions(log)
        fractions = h.toFractions(positions, ranges)

        // The swipe runs bottom to top, so Y has to fall. Counting events alone
        // cannot tell an upward swipe from a downward one, from two unrelated
        // taps, or from a gesture that never moved.
        const ys = positions.y
        expect(
          ys[ys.length - 1]
        , 'the swipe ran bottom to top, so the last Y (' + ys[ys.length - 1] +
          ') must be above the first (' + ys[0] + ')'
        ).toBeLessThan(ys[0]!)
        const descending = ys.every(function(y, i) {
          return i === 0 || y <= ys[i - 1]!
        })
        expect(
          descending
        , 'the swipe Y samples are not monotonic, so this was not one clean ' +
          'gesture: ' + ys.join(' ')
        ).toBeTruthy()

        if (fractions) {
          expect(
            fractions.y[0]
          , 'the swipe should start at 0.75 down the screen'
          ).toBeCloseTo(0.75, 1)
          expect(
            fractions.y[fractions.y.length - 1]
          , 'the swipe should end at 0.25 down the screen'
          ).toBeCloseTo(0.25, 1)
        }
        else {
          console.log('axis ranges unknown on ' + SERIAL + ', swipe checked ' +
            'for direction but not for distance')
        }
      }
      finally {
        await h.attachCapture(
          testInfo, 'getevent-swipe', capture
        , h.describeGesture(positions, fractions, 'swipe from 0.5,0.75 to 0.5,0.25')
        )
        await h.saveRecording(recorder, testInfo, 'device-swipe')
      }
    })

  test('[check:device_shell] the shell widget runs a command on the device',
    async function() {
      // stf remembers the pane, and an earlier run can have left another one open.
      await h.openPane(page, 'Dashboard')
      const input = page.locator(h.SEL.shellInput)
      await expect(input, 'shell widget is present').toBeVisible({
        timeout: 30000
      })

      await input.fill('getprop ro.build.version.sdk')
      await input.press('Enter')

      await expect(page.locator(h.SEL.shellResults))
        .toHaveText(/\d+/, {timeout: 60000})
    })

  // After the checks of the layers that STF cannot do without, so a failure here
  // does not hide those. One test, not a second one later on, because a failure in
  // between would skip that one unnoticed.
  //
  // STF_SCRCPY_SERVER here only says that stf was started with the jar
  // (--scrcpy-server or the same variable), so the device can stream H.264.
  // STF_LOG is the log of that stf. With it, the devices in h264-log.mts may show
  // minicap instead, if the log says why. Without it, H.264 is required, and a
  // stream that stf had to restart goes unnoticed.
  test('[check:h264_screen] the screen streams H.264, or minicap where the encoder fails',
    async function({}, testInfo) {
      await page.evaluate(function() {
        localStorage.removeItem('stf.screenCodec')
      })
      test.skip(!process.env.STF_SCRCPY_SERVER,
        'STF_SCRCPY_SERVER is not set, so stf has no scrcpy-server for H.264')
      const decodes = await page.evaluate(async function() {
        if (typeof VideoDecoder === 'undefined') {
          return false
        }
        const support = await VideoDecoder.isConfigSupported({codec: 'avc1.42E01E'})
        return !!support.supported
      })
      test.skip(!decodes, 'this browser cannot decode H.264 with WebCodecs')

      function stfLog() {
        return process.env.STF_LOG ? fs.readFileSync(process.env.STF_LOG, 'utf8') : ''
      }
      const logStart = stfLog().length
      const newLog = () => stfLog().slice(logStart)

      const screen = page.locator(h.SEL.screen)
      async function reloadUntilFrame() {
        await page.reload()
        await expect(page.locator(h.SEL.stopUsing), 'we still hold the device')
          .toBeVisible({timeout: 90000})

        let nextNudge = Date.now() + 5000
        await expect.poll(async function() {
          const shown = await screen.getAttribute('data-screen-codec')
          if (!shown && Date.now() >= nextNudge) {
            nextNudge = Date.now() + 10000
            await h.nudgeScreen(page)
          }
          return shown
        }, {timeout: 60000, message: 'no frame was drawn after the reload'})
          .toMatch(/^(h264|jpeg)$/)
      }
      const goHome = () => h.pressDeviceKey(page, 'home')

      // The swipe of an earlier test leaves the app list open on some versions, and that
      // looks much like Settings. Again after the reload, which can show the recent apps.
      await goHome()
      await h.waitForStillScreen(page)
      await reloadUntilFrame()
      const codec = await screen.getAttribute('data-screen-codec')
      const shownAt = Date.now()
      await goHome()
      await h.waitForStillScreen(page)
      const launcher = await h.takePicture(page)

      // stf restarts a crashed encoder and the page goes on showing H.264, or a frozen
      // picture, so ask the log. Once it names a failure, the picture says no more.
      const streamFailed = () => codec === 'h264' && h264Failure(newLog()) !== null

      // Not just any change: Settings draws in steps, and a late one must not pass for
      // the launcher, or the next step would open Settings on top of itself.
      async function expectLauncher(shown: boolean, message: string) {
        await expect.poll(async function() {
          return streamFailed() || (await h.changedSince(page, launcher) < 0.5) === shown
        }, {timeout: 30000, message}).toBe(true)
      }

      // Use the stream for a while: an encoder can draw one frame and crash.
      do {
        await h.openSettings(SERIAL!)
        await expectLauncher(false, 'the canvas never showed the settings')
        await goHome()
        await expectLauncher(true, 'the canvas never went back to the launcher')
      } while (codec === 'h264' && !streamFailed() && Date.now() - shownAt < 8000)

      // In Settings, because the launcher of some versions does not react to a swipe
      await h.openSettings(SERIAL!)
      await expectLauncher(false, 'the canvas never showed the settings for the swipe')
      await h.waitForStillScreen(page)
      const beforeSwipe = await h.takePicture(page)
      // Up, and down if that shows nothing: an earlier run can have left the list at its end.
      let from = 0.75
      let swipedAt = 0
      await expect.poll(async function() {
        if (Date.now() - swipedAt > 8000) {
          await h.swipeDeviceScreen(page, [0.5, from], [0.5, 1 - from])
          from = 1 - from
          swipedAt = Date.now()
        }
        return streamFailed() || await h.changedSince(page, beforeSwipe) > 0.01
      }, {timeout: 30000, message: 'the canvas never showed the swipe'}).toBe(true)
      await goHome()

      if (process.env.STF_LOG) {
        expect(newLog(), 'STF_LOG has the log of the device').toContain('Starting scrcpy-server')
      }
      if (codec !== 'h264' || streamFailed()) {
        // On a slow machine the browser gives up on H.264 before the log says why, and stf
        // stops trying without a viewer. A reload asks for H.264 again.
        testInfo.setTimeout(testInfo.timeout + 120000)
        for (let i = 0; i < 3 && h.h264Undecided(SERIAL!, newLog()); i++) {
          await reloadUntilFrame()
        }
        testInfo.annotations.push({
          type: 'not-applicable'
        , description: h.acceptH264Failure(SERIAL!, newLog())
        })
        return
      }
      await expect(screen, 'still on the same stream').toHaveAttribute('data-screen-codec', codec)
      await expect(page.locator(h.SEL.screenError)).toHaveCount(0)
    })

  test('[check:file_upload] the File Explorer uploads a file to the device',
    async function() {
      // /data/local/tmp is writable by the shell user on every API level, unlike
      // the shared storage, which moved around between versions. The name has
      // spaces, quotes and $ in it, so the device-side rename must quote it.
      const dir = '/data/local/tmp'
      const name = `stf upload 'e2e' $HOME ${Date.now()}.bin`
      const bytes = crypto.randomBytes(300 * 1024)

      await h.openPane(page, 'File Explorer')
      const location = page.locator('.stf-explorer input[name="path"]')
      await location.fill(dir)
      await location.press('Enter')
      await expect(page.locator('.stf-explorer .mantine-Breadcrumbs-root'))
        .toContainText('tmp', {timeout: 30000})

      try {
        // Together, or a click that hangs leaves the wait to reject on its own, which
        // fails the test before the cleanup below.
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser')
        , page.click('.stf-explorer-upload')
        ])
        await chooser.setFiles({name, mimeType: 'application/octet-stream', buffer: bytes})

        await expect(
          page.locator('.stf-explorer-table tr').filter({hasText: name})
        , 'the uploaded file is listed'
        ).toHaveCount(1, {timeout: 90000})

        const stored = execFileSync('adb', ['-s', SERIAL!, 'exec-out', 'cat', `${dir}/${name}`], {
          maxBuffer: 4 * 1024 * 1024
        , timeout: 30000
        })
        expect(stored.equals(bytes), 'the device has the same bytes').toBe(true)
        const left = await h.shell(SERIAL!, `ls -a ${dir}`)
        expect(left, 'the listing is complete').toContain(name)
        expect(left, 'no temporary file is left behind').not.toContain('.stf-upload-')
      }
      finally {
        // Not a failure of the upload, and it must not replace one.
        await h.shell(SERIAL!, `rm -f ${dir}/stf\\ upload*`).catch(function(err) {
          console.log('could not remove the uploaded file: ' + err)
        })
      }
    })

  test('[check:app_install] an APK dropped on the dashboard is installed and started',
    async function({}, testInfo) {
      const apk = testInfo.outputPath('app.apk')
      await h.buildApp(apk)
      const packages = () => h.shell(SERIAL!, 'pm list packages ' + h.APP)
      // Only there after an earlier run against an stf without cleanup.
      await h.run('adb', ['-s', SERIAL!, 'uninstall', h.APP], 60000)
      expect(await packages(), 'the app is not installed yet').toBe('')
      const before = await h.appState(SERIAL!)

      await h.openPane(page, 'Dashboard')
      await page.locator(h.SEL.installFile).setInputFiles(apk)
      // The status names the package once it is installed, or the error.
      const status = page.locator(h.SEL.installStatus)
      await expect(status).toContainText(/Uninstall|Oops/, {timeout: 120000})
      await expect(status, 'the installation succeeded').toContainText(h.APP)

      expect(await packages(), 'the app is installed').toBe('package:' + h.APP)
      await expect.poll(async function() {
        const state = await h.appState(SERIAL!)
        return !!state && state.run !== before?.run
      }, {timeout: 30000, message: 'stf did not start the app'}).toBe(true)
    })

  // The tests below use the app that the one above left in the foreground.
  async function expectApp(what: string, reached: (state: h.AppState) => boolean) {
    let state: h.AppState | null = null
    await expect.poll(async function() {
      state = await h.appState(SERIAL!)
      return !!state && reached(state)
    }, {timeout: 20000, message: what}).toBe(true).catch(function(err: Error) {
      err.message += '\nThe app says ' + JSON.stringify(state)
      throw err
    })
  }

  test('[check:device_input] text, BACK and the mouse wheel reach the app',
    async function() {
      const text = 'Stf ci 42, ok?'
      await h.tapDeviceScreen(page, 0.5, 0.15)
      await page.waitForTimeout(500)
      await page.keyboard.type(text, {delay: h.KEY_DELAY})
      await expectApp('the text did not arrive', state => state.text === text)
      // Text and other keys take different ways to the device.
      await page.keyboard.press('Backspace', {delay: h.KEY_DELAY})
      await expectApp('Backspace did not arrive', state => state.text === text.slice(0, -1))

      const {back} = (await h.appState(SERIAL!))!
      await h.pressDeviceKey(page, 'back')
      await expectApp('BACK did not arrive once', state => state.back === back + 1)

      await h.wheelDeviceScreen(page, 0.5, 0.6, 400)
      await expectApp('the wheel did not scroll down', state => state.scroll > 0)
      // Until the finger has lifted and the last of it arrived.
      let scroll = 0
      await expect.poll(async function() {
        const before = scroll
        scroll = (await h.appState(SERIAL!))!.scroll
        return scroll > 0 && scroll === before
      }, {message: 'the page did not stop', intervals: [1000]}).toBe(true)
      await h.wheelDeviceScreen(page, 0.5, 0.6, -200)
      await expectApp('the wheel did not scroll back up', state => state.scroll < scroll)
    })

  test('[check:screenshot] a screenshot shows the screen in full size', async function() {
    await h.openPane(page, 'Screenshots')
    const images = page.locator(h.SEL.screenshotImage)
    const before = await images.count()
    await page.locator('.stf-screenshots').getByRole('button', {name: 'Screenshot'}).click()
    await expect(images).toHaveCount(before + 1, {timeout: 60000})

    const newest = images.first()
    await expect.poll(function() {
      return newest.evaluate((image: HTMLImageElement) => image.naturalWidth)
    }, {message: 'the thumbnail did not load'}).toBeGreaterThan(0)
    const shot = await newest.evaluate(async function(image: HTMLImageElement) {
      const full = new Image()
      full.src = image.closest('a')!.href
      await full.decode()
      const canvas = document.createElement('canvas')
      canvas.width = full.naturalWidth
      canvas.height = full.naturalHeight
      const context = canvas.getContext('2d')!
      context.drawImage(full, 0, 0)
      const middle = context.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      return {size: canvas.width + 'x' + canvas.height, color: Array.from(middle.slice(0, 3))}
    })
    // "Override size" comes second, if there is one.
    const sizes = (await h.shell(SERIAL!, 'wm size')).match(/\d+x\d+/g)!
    expect(shot.size, 'the size of the display').toBe(sizes.pop())
    // The page of the app, give or take what JPEG does to it.
    ;[0xc0, 0x20, 0x80].forEach(function(value, i) {
      expect(Math.abs(shot.color[i]! - value), 'color ' + shot.color).toBeLessThan(24)
    })
  })

  // Last, because stf clears the log of the device when it starts to read it.
  test('[check:device_logs] a line logged on the device shows up in the Logs pane',
    async function({}, testInfo) {
      await testInfo.attach('logcat-before', {
        body: (await h.run('adb', ['-s', SERIAL!, 'logcat', '-d', '-v', 'time'], 60000)).stdout
      , contentType: 'text/plain'
      })
      const line = 'stf-ci-line-' + Date.now()
      await h.openPane(page, 'Logs')
      const pane = page.locator('.stf-logs')
      // The table renders only the rows in view, so filter it.
      await pane.locator('input[name="message"]').fill(line)
      await pane.getByRole('button', {name: 'Get', exact: true}).click()
      await expect(pane.getByRole('button', {name: 'Stop', exact: true})).toBeVisible()

      // The button changes before stf reads the log, and what came earlier is cleared.
      await expect.poll(async function() {
        await h.shell(SERIAL!, 'log -t stf-ci ' + line)
        return await page.locator(h.SEL.logRows).filter({hasText: line}).count()
      }, {timeout: 30000, message: 'the line never showed up'}).toBeGreaterThan(0)
      await pane.getByRole('button', {name: 'Stop', exact: true}).click()
      await expect(pane.getByRole('button', {name: 'Get', exact: true})).toBeVisible()
    })

  // Needs a real browser, because pointer-events in CSS decides what a click hits.
  test('[check:playwright_ui] a click on Retry brings back a disconnected screen',
    async function() {
      await h.closeScreenSocket(page)
      const status = page.locator(h.SEL.screenStatus)
      await expect(status).toContainText('Screen disconnected')
      await status.getByRole('button', {name: 'Retry'}).click({timeout: 10000})

      let nextNudge = Date.now() + 5000
      await expect.poll(async function() {
        const frames = await page.locator(h.SEL.screen + '.has-frame').count()
        if (!frames && Date.now() >= nextNudge) {
          nextNudge = Date.now() + 10000
          await h.nudgeScreen(page)
        }
        return frames
      }, {timeout: 60000, message: 'no frame was drawn after Retry'}).toBe(1)
      await expect(status).toHaveCount(0)
    })

  test('[check:playwright_ui] releasing the device returns to the device list',
    async function() {
      await page.click(h.SEL.stopUsing)
      await page.waitForURL(/#\/devices/, {timeout: 60000})
      await expect(page.locator(h.SEL.deviceList)).toBeVisible()
      // Search used to take focus whenever the list mounted, including here (#1246).
      const search = page.locator(h.SEL.deviceSearch)
      await expect(search).toBeVisible()
      await expect(search).not.toBeFocused()
    })
})
