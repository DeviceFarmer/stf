//
// An administrator takes a device from its user in the web UI.
//
// Not in device.spec.ts, whose tests share one user and one session. Skipped unless
// STF_DEVICE_SERIAL is set.
//

import {test, expect} from '@playwright/test'
import * as h from './helpers.ts'

const SERIAL = process.env.STF_DEVICE_SERIAL

test('[check:admin_release] an administrator releases the device of another user in the web UI',
  async function({page: admin, browser, baseURL}) {
    test.skip(!SERIAL, 'STF_DEVICE_SERIAL is not set')
    test.setTimeout(300000)
    const ownDevice = '/api/v1/user/devices/' + encodeURIComponent(SERIAL!)
    const userContext = await browser.newContext({baseURL: baseURL!})
    const user = await userContext.newPage()
    await h.login(user, h.OTHER_USER)
    const headers = await h.xsrfHeaders(user)
    const owned = async() => (await user.request.get(ownDevice)).status() === 200
    try {
      await h.login(admin, h.ADMIN)
      // The device suite still holds the device if it failed half way.
      await admin.request.delete(ownDevice, {
        headers: await h.xsrfHeaders(admin), timeout: h.RELEASE_TIMEOUT
      })
      await h.waitUntilFree(admin, SERIAL!)
      const claim = await user.request.post('/api/v1/user/devices', {
        headers, data: {serial: SERIAL, usage: 'manual'}
      })
      expect(claim.status(), await claim.text()).toBe(200)

      const tile = admin.locator(h.SEL.deviceTiles).filter({
        has: admin.locator('a[href="#/control/' + SERIAL + '"]')
      })
      await expect(tile, 'the administrator sees who has the device')
        .toContainText(h.OTHER_USER.name)
      // The menu has the button for every administrator, the tile only in admin mode.
      await tile.click({button: 'right'})
      await admin.getByRole('menuitem', {name: 'Stop Using'}).click()
      const dialog = admin.getByRole('dialog')
      await expect(dialog).toContainText(h.OTHER_USER.name + ' is using this device')
      expect(await owned(), 'nothing happens before the administrator confirms').toBe(true)

      await dialog.getByRole('button', {name: 'Release device'}).click()
      await expect.poll(owned, {
        message: 'the user still has the device', timeout: h.RELEASE_TIMEOUT
      }).toBe(false)
      await expect(tile.locator(h.SEL.availableMarker), 'the device is available again')
        .toHaveCount(1)
    }
    finally {
      await user.request.delete(ownDevice, {headers, timeout: h.RELEASE_TIMEOUT})
      await userContext.close()
    }
  })
