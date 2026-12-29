import {afterEach, describe, expect, it} from 'vitest'
import {appState} from '../app-state'
import {
  canReleaseWithoutWorker, canViewDevice, computeState, enhanceDevice, hasControlAccess, isNetworkSerial
  , setDeviceImage, userProfileUrl
} from './enhance'
import type {Device} from './types'

function device(overrides: Partial<Device>): Device {
  return {
    serial: 'serial'
    , present: true
    , ready: true
    , status: 3
    , channel: 'channel'
    , group: {id: 'g', name: 'g', owner: {email: 'owner@example.com'}}
    , ...overrides
  } as Device
}

describe('enhanceDevice', () => {
  it('computes the aggregate state', () => {
    expect(computeState(device({present: false}))).toBe('absent')
    expect(computeState(device({status: 1}))).toBe('offline')
    expect(computeState(device({status: 2}))).toBe('unauthorized')
    expect(computeState(device({ready: false}))).toBe('preparing')
    expect(computeState(device({}))).toBe('available')
    expect(computeState(device({owner: {email: 'x'}}))).toBe('busy')
    expect(computeState(device({owner: {email: 'x'}, using: true}))).toBe('using')
    expect(computeState(device({owner: {email: 'x'}, using: true, usage: 'automation'}))).toBe('automation')
  })

  it('lets only its owner release a device that waits for its next worker', () => {
    const {user} = appState
    appState.user = {email: 'me@example.com', privilege: 'admin'} as typeof appState.user
    const waiting = {status: 4, owner: {email: 'me@example.com', reservationId: 'r'}}
    const can = (overrides: object) => canReleaseWithoutWorker(enhanceDevice(device({...waiting, ...overrides})))
    try {
      expect(can({})).toBe(true)
      for (const other of [{status: 3}, {status: 1}, {present: false}, {ready: false}, {platform: 'iOS'}
        , {usage: 'automation'}, {owner: null}, {owner: {email: 'me@example.com'}}, {channel: undefined}
        , {owner: {email: 'other@example.com', reservationId: 'r'}}]) {
        expect(can(other), JSON.stringify(other)).toBe(false)
      }
      // Kept for its owner after an orderly end of the worker or during a reboot
      const kept = {owner: null, claimedByYou: true, claimExpiresAt: Date.now() + 60000}
      expect(can(kept)).toBe(true)
      expect(can({...kept, present: false, ready: false})).toBe(true)
      expect(can({...kept, claimedByYou: false})).toBe(false)
      expect(can({...kept, claimExpiresAt: Date.now() - 1})).toBe(false)
      expect(can({...kept, owner: {email: 'other@example.com', reservationId: 'r'}})).toBe(false)
    }
    finally {
      appState.user = user
    }
  })

  // A device back from a reboot is ready and unowned before its previous user gets it back
  it('shows a device kept for someone else as busy, and as usable to the one it is kept for', () => {
    const claim = {claimed: true, claimExpiresAt: Date.now() + 60000}
    const kept = enhanceDevice(device({...claim, claimedByYou: false}))
    expect(kept.state).toBe('busy')
    expect(kept.usable).toBe(false)

    const own = enhanceDevice(device({...claim, claimedByYou: true}))
    expect(own.state).toBe('available')
    expect(own.usable).toBe(true)

    const expired = enhanceDevice(device({claimed: true, claimExpiresAt: Date.now() - 1}))
    expect(expired.state).toBe('available')
    expect(expired.usable).toBe(true)
  })

  describe('in maintenance', () => {
    const maintenance = {email: 'admin@example.com', name: 'Admin', reason: 'Stuck dialog', since: 1}
    const privilege = appState.user.privilege
    afterEach(() => {
      appState.user.privilege = privilege
    })

    it('reads as maintenance once free and cannot be taken by a user', () => {
      appState.user.privilege = 'user'
      const flagged = enhanceDevice(device({maintenance}))
      expect(flagged.state).toBe('maintenance')
      expect(flagged.usable).toBe(false)
      expect(flagged.enhancedStatePassive).toBe('Maintenance')
    })

    it('can still be taken by hand by an administrator', () => {
      appState.user.privilege = 'admin'
      const flagged = enhanceDevice(device({maintenance}))
      expect(flagged.state).toBe('maintenance')
      expect(flagged.usable).toBe(true)
    })

    // Whoever holds a flagged device keeps it until they release it
    it('keeps the state of a device someone holds', () => {
      appState.user.privilege = 'user'
      const mine = enhanceDevice(device({maintenance, owner: {email: 'me@example.com'}, using: true}))
      expect(mine.state).toBe('using')
      expect(mine.usable).toBe(true)
      expect(computeState(device({maintenance, owner: {email: 'x'}}))).toBe('busy')
      expect(computeState(device({maintenance, claimed: true, claimExpiresAt: Date.now() + 60000})))
        .toBe('busy')
    })
  })

  it('derives usability and display fields', () => {
    const busy = enhanceDevice(device({owner: {email: 'other@example.com'}, using: true, model: 'Pixel'}))
    expect(busy.usable).toBe(true)
    expect(busy.state).toBe('using')

    const stolen = enhanceDevice(device({owner: {email: 'other@example.com'}, using: false}))
    expect(stolen.usable).toBe(false)
    expect(stolen.state).toBe('busy')

    const named = enhanceDevice(device({marketName: 'Galaxy', model: 'SM-1', image: 'x.jpg'}))
    expect(named.enhancedName).toBe('Galaxy')
    expect(named.enhancedImage120).toBe('/static/app/devices/icon/x120/x.jpg?m=Galaxy')
    expect(named.enhancedImage24).toBe('/static/app/devices/icon/x24/x.jpg?m=Galaxy')
    expect(named.enhancedStateAction).toBe('Use')
    expect(named.enhancedGroupOwnerProfileUrl).toBe('mailto:owner@example.com')
  })

  // The API's `using` is the viewer's own lease; an administrator's access to someone else's
  // device arrives separately so that it reads as Busy without losing the control page
  it('shows someone else\'s device as busy to an administrator who can still view it', () => {
    const held = enhanceDevice(device({owner: {email: 'other@example.com'}, using: false
      , adminAccess: true}))
    expect(held.state).toBe('busy')
    expect(held.using).toBe(false)
    expect(held.usable).toBe(false)
    expect(held.adminAccess).toBe(true)
    expect(hasControlAccess(held)).toBe(true)
    expect(canViewDevice(held)).toBe(true)

    const other = enhanceDevice(device({owner: {email: 'other@example.com'}, using: false
      , adminAccess: false}))
    expect(other.state).toBe('busy')
    expect(hasControlAccess(other)).toBe(false)
    expect(canViewDevice(other)).toBe(false)

    const own = enhanceDevice(device({owner: {email: 'me@example.com'}, using: true}))
    expect(own.state).toBe('using')
    expect(hasControlAccess(own)).toBe(true)
    expect(canViewDevice(own)).toBe(true)
  })

  it('drops admin access once nobody holds the device or it goes offline', () => {
    expect(enhanceDevice(device({owner: null, adminAccess: true})).adminAccess).toBe(false)
    expect(enhanceDevice(device({owner: {email: 'x'}, status: 1, adminAccess: true})).adminAccess)
      .toBe(false)
    expect(enhanceDevice(device({owner: {email: 'x'}, ready: false, adminAccess: true})).adminAccess)
      .toBe(false)
  })

  it('shows automation for other owners without granting control or hiding the screen', () => {
    const automatic = enhanceDevice(device({owner: {email: 'ci@example.test'}, using: false, usage: 'automation'}))
    expect(automatic.state).toBe('automation')
    expect(automatic.usable).toBe(false)
    expect(automatic.enhancedStatePassive).toBe('Automated')
    expect(canViewDevice(automatic)).toBe(true)
    const released = enhanceDevice({...automatic, owner: null})
    expect(released.state).toBe('available')
    expect(canViewDevice(released)).toBe(false)
    expect(canViewDevice({...automatic, ready: false})).toBe(false)
  })

  it('passes live display, sdk, manufacturer, and marketName query parameters in setDeviceImage', () => {
    const live = device({
      image: 'Pixel_9.svg?dpi=3'
      , display: {width: 1080, height: 2424, rotation: 0, xdpi: 422, ydpi: 422}
      , sdk: '35'
      , manufacturer: 'Google'
      , marketName: 'Pixel 9'
    })
    setDeviceImage(live)
    expect(live.enhancedImage120).toBe(
      '/static/app/devices/icon/x120/Pixel_9.svg?dpi=3&w=1080&h=2424&xd=422&yd=422&sdk=35&b=Google&m=Pixel+9'
    )
    expect(live.enhancedImage24).toBe(
      '/static/app/devices/icon/x24/Pixel_9.svg?dpi=3&w=1080&h=2424&xd=422&yd=422&sdk=35&b=Google&m=Pixel+9'
    )

    const bare = device({})
    setDeviceImage(bare)
    expect(bare.enhancedImage120).toBe('/static/app/devices/icon/x120/generic-phone-v1.svg')
    expect(bare.enhancedImage24).toBe('/static/app/devices/icon/x24/generic-phone-v1.svg')

    const ios = device({
      platform: 'iOS'
      , image: 'iOS.jpg'
      , sdk: '17.4'
      , manufacturer: 'Apple'
      , marketName: 'iPhone 15'
    })
    setDeviceImage(ios)
    expect(ios.enhancedImage120).toBe('/static/app/devices/icon/x120/iOS.jpg?b=Apple&m=iPhone+15')

    const unknownSdk = device({
      image: 'Pixel_8.svg'
      , sdk: 'unknown'
      , manufacturer: 'Google'
    })
    setDeviceImage(unknownSdk)
    expect(unknownSdk.enhancedImage120).toBe('/static/app/devices/icon/x120/Pixel_8.svg?b=Google')
  })

  it('builds battery details', () => {
    const charged = enhanceDevice(device({battery: {
      health: 'good', level: 50, scale: 100, source: 'usb', status: 'charging', temp: 30, voltage: 4
    }}))
    expect(charged.enhancedBatteryPercentage).toBe('50%')
    expect(charged.enhancedBatteryHealth).toBe('Good')
    expect(charged.enhancedBatteryTemp).toBe('30°C')
  })

  it('links non email owners to the user page', () => {
    expect(userProfileUrl('someone')).toBe('/#/user/someone')
  })
})

describe('isNetworkSerial', () => {
  it.each([
    '192.0.2.1:5555', 'localhost:5555', '[2001:db8::1]:5555'
  , 'adb-0A1B2C3D-x1Y2z3._adb-tls-connect._tcp', 'adb-0A1B2C3D-x1Y2z3 (2)._adb-tls-connect._tcp.'
  ])('knows %s as a network address', (serial) => {
    expect(isNetworkSerial(serial)).toBe(true)
  })

  it.each(['emulator-5554', '0A1B2C3D', '00008140-0001'])('does not take %s for one', (serial) => {
    expect(isNetworkSerial(serial)).toBe(false)
  })
})
