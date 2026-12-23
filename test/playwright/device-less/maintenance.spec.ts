import {test, expect} from '@playwright/test'
import type {APIRequestContext, Page} from '@playwright/test'
import * as h from './helpers.ts'

const REASON = 'battery swap (device-less check)'

async function claim(request: APIRequestContext, serial: string) {
  const response = await request.post('/api/v1/user/devices', {data: {serial}})
  const {description} = await response.json() as {description: string}
  return {status: response.status(), description}
}

// Tiles do not say their serial, and all fake devices can have the same name
async function badgeOf(page: Page, serial: string) {
  await page.locator('input[name="deviceFilter"]').fill('serial:' + serial)
  const tiles = page.locator('ul.devices-icon-view > li')
  await expect(tiles).toHaveCount(1)
  return tiles.locator('.device-maintenance-badge')
}

// The page misses changes made before its websocket is ready. The server sends socket.ip once
// it listens for them.
async function connected(page: Page, load: () => Promise<unknown>) {
  const ready = page.waitForEvent('websocket').then(socket =>
    socket.waitForEvent('framereceived', ({payload}) => payload.includes('socket.ip')))
  await Promise.all([ready, load()])
}

test('a device in maintenance is refused to a user and marked in the device list',
  async function({page, playwright, baseURL}) {
    const admin = await playwright.request.newContext({baseURL: baseURL!})
    await h.signIn(admin, h.ADMIN)
    await h.signIn(page.request, h.USER)

    const {fake} = await h.fakeDevices(admin)
    const flagged = fake[0]!.serial
    const control = fake[1]!.serial
    const maintenance = `/api/v1/devices/${flagged}/maintenance`

    try {
      await connected(page, () => page.goto('/#/devices'))
      await expect(await badgeOf(page, flagged)).toHaveCount(0)

      const refused = await page.request.put(maintenance, {data: {reason: REASON}})
      expect(refused.status(), 'only an administrator can start maintenance').toBe(403)
      const started = await admin.put(maintenance, {data: {reason: REASON}})
      expect(started.status(), await started.text()).toBe(200)

      // Without a reload: the open list hears about it over the websocket
      const badge = page.locator('.device-maintenance-badge')
      await expect(badge).toHaveAttribute('aria-label', new RegExp(
        `^Maintenance: ${REASON.replace(/[()]/g, '\\$&')} \\(${h.ADMIN.name}, `))
      await connected(page, () => page.reload())
      await expect(await badgeOf(page, control)).toHaveCount(0)
      await expect(await badgeOf(page, flagged)).toBeVisible()

      // Fake devices are absent, so neither can be claimed, but maintenance is checked first
      expect(await claim(page.request, flagged))
        .toEqual({status: 403, description: 'Device is under maintenance'})
      expect(await claim(page.request, control))
        .toEqual({status: 403, description: 'Device is being used or not available'})

      // The badge is on screen now, so only the message about the end can remove it
      expect((await admin.delete(maintenance)).status()).toBe(200)
      await expect(badge).toHaveCount(0)
      await expect(page.locator('ul.devices-icon-view > li')).toHaveCount(1)
      expect(await claim(page.request, flagged))
        .toEqual({status: 403, description: 'Device is being used or not available'})
    }
    finally {
      await admin.delete(maintenance)
      await admin.dispose()
    }
  })
