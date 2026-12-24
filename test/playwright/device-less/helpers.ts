//
// Helpers for the checks that run against fake devices.
//

import {expect} from '@playwright/test'
import type {APIRequestContext} from '@playwright/test'

export interface User {
  name: string
  email: string
}

export interface Device {
  serial: string
  present: boolean
}

// The administrator `stf migrate` creates unless STF_ADMIN_NAME and STF_ADMIN_EMAIL say otherwise
export const ADMIN: User = {
  name: process.env.STF_ADMIN_NAME || 'administrator'
, email: process.env.STF_ADMIN_EMAIL || 'administrator@fakedomain.com'
}

export const USER: User = {name: 'ci_plain_user', email: 'ci_plain_user@ci.local'}

// Signs in the way the login form does. The session cookie stays in the request context, which a
// page shares when it is page.request.
export async function signIn(request: APIRequestContext, user: User) {
  await request.get('/auth/mock/')
  const {cookies} = await request.storageState()
  const xsrf = cookies.find(cookie => cookie.name === 'XSRF-TOKEN')
  expect(xsrf, 'XSRF-TOKEN cookie of the login page').toBeTruthy()

  const login = await request.post('/auth/api/v1/mock', {
    headers: {'X-XSRF-TOKEN': decodeURIComponent(xsrf!.value)}
  , data: user
  })
  expect(login.status(), await login.text()).toBe(200)
  const {redirect} = await login.json() as {redirect: string}
  expect((await request.get(redirect)).status()).toBe(200)
}

export async function fakeDevices(request: APIRequestContext) {
  const response = await request.get('/api/v1/devices')
  expect(response.status()).toBe(200)
  const {devices} = await response.json() as {devices: Device[]}
  const fake = devices.filter(device => device.serial.startsWith('fake-'))
  expect(fake.length, 'run `stf generate-fake-device -n 2` first').toBeGreaterThanOrEqual(2)
  return {devices, fake}
}
