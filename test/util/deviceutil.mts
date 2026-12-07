import * as chai from 'chai'
var expect = chai.expect

import deviceutil from '../../lib/util/deviceutil.js'

describe('deviceutil', function() {
  describe('maintenanceAllows', function() {
    var flagged = {maintenance: {email: 'admin@example.test', name: 'Admin', reason: 'x', since: 1}}
    var admin = {privilege: 'admin'}
    var user = {privilege: 'user'}

    it('should allow anyone a device that is not in maintenance', function() {
      expect(deviceutil.maintenanceAllows({maintenance: null}, user, 'automation')).to.be.true
      expect(deviceutil.maintenanceAllows({}, undefined)).to.be.true
      expect(deviceutil.maintenanceAllows(null, user)).to.be.true
    })

    it('should refuse a device in maintenance to a user, whatever the usage', function() {
      expect(deviceutil.maintenanceAllows(flagged, user)).to.be.false
      expect(deviceutil.maintenanceAllows(flagged, user, 'adb')).to.be.false
      expect(deviceutil.maintenanceAllows(flagged, user, 'automation')).to.be.false
    })

    // A lookup that did not load the privilege must not let the device through
    it('should refuse a device in maintenance when the privilege is unknown', function() {
      expect(deviceutil.maintenanceAllows(flagged, {})).to.be.false
      expect(deviceutil.maintenanceAllows(flagged, null)).to.be.false
    })

    it('should let an administrator take a device in maintenance by hand', function() {
      expect(deviceutil.maintenanceAllows(flagged, admin)).to.be.true
      expect(deviceutil.maintenanceAllows(flagged, admin, null)).to.be.true
      expect(deviceutil.maintenanceAllows(flagged, admin, 'manual')).to.be.true
    })

    // Test runners often hold admin tokens, and the point of the flag is that tests stop getting
    // the device
    it('should refuse automation and ADB reservations even to an administrator', function() {
      expect(deviceutil.maintenanceAllows(flagged, admin, 'automation')).to.be.false
      expect(deviceutil.maintenanceAllows(flagged, admin, 'adb')).to.be.false
    })

    // The control page re-invites a device its owner already holds when it loads or reconnects
    it('should let whoever holds a device in maintenance take it again', function() {
      var held = Object.assign({owner: {email: 'holder@example.test'}}, flagged)
      expect(deviceutil.maintenanceAllows(held, {email: 'holder@example.test', privilege: 'user'}))
        .to.be.true
      expect(deviceutil.maintenanceAllows(held, {email: 'other@example.test', privilege: 'user'}))
        .to.be.false
    })
  })

  describe('isAddable', function() {
    function free(extra?: object): deviceutil.Holdable {
      return Object.assign(
        {present: true, ready: true, status: 3, using: false, owner: null}, extra)
    }

    it('should allow a device that is present, ready, online and unowned', function() {
      expect(deviceutil.isAddable(free())).to.be.true
    })

    // The window between a device becoming ready and its held owner being put back: the row says
    // ready and unowned, and without this anyone polling could take it out from under them
    it('should refuse a device that is being held for someone', function() {
      expect(deviceutil.isAddable(free({claimed: true}))).to.be.false
    })

    // The API reserves for whoever asks, so a claimant whose restore was lost can take the device
    // back themselves instead of waiting for the claim to expire
    it('should allow the user a device is being held for to take it', function() {
      expect(deviceutil.isAddable(free({claimed: true, claimedByYou: true}))).to.be.true
    })

    // `ready` stays set while adb reports the device offline or unauthorized, until the provider
    // stops the worker, so `status` is what tells whether the device can be used
    it('should refuse a device that adb does not report as online', function() {
      expect(deviceutil.isAddable(free({status: 1}))).to.be.false
      expect(deviceutil.isAddable(free({status: 2}))).to.be.false
      expect(deviceutil.isAddable(free({status: 4}))).to.be.false
      expect(deviceutil.isAddable(free({status: 5}))).to.be.false
    })

    it('should refuse a device in maintenance unless an administrator takes it by hand'
    , function() {
      var maintenance = {email: 'admin@example.test', name: 'Admin', reason: 'x', since: 1}
      expect(deviceutil.isAddable(free({maintenance}), {privilege: 'user'})).to.be.false
      expect(deviceutil.isAddable(free({maintenance}))).to.be.false
      expect(deviceutil.isAddable(free({maintenance}), {privilege: 'admin'})).to.be.true
      expect(deviceutil.isAddable(free({maintenance}), {privilege: 'admin'}, 'automation'))
        .to.be.false
    })

    it('should refuse a device that is absent, not ready, in use or owned', function() {
      expect(deviceutil.isAddable(free({present: false}))).to.be.false
      expect(deviceutil.isAddable(free({ready: false}))).to.be.false
      expect(deviceutil.isAddable(free({using: true}))).to.be.false
      expect(deviceutil.isAddable(free({owner: {email: 'someone@example.com'}}))).to.be.false
    })
  })

  // What datautil reports to readers as `claimed`, and what the processor checks before it reads
  // the users table. Anything it lets through is still subject to the group check in isRestorable.
  // The API's owned-device endpoints (release, remote connect) let an administrator act on
  // someone else's device, which `using` no longer says is theirs
  describe('isOwnedByUser', function() {
    var admin = {email: 'admin@example.com', privilege: 'admin'}
    var user = {email: 'user@example.com', privilege: 'user'}

    function held(email: string, extra?: object): deviceutil.Holdable {
      return Object.assign({present: true, ready: true, status: 3, owner: {email}}, extra)
    }

    it('should let the owner act on their device', function() {
      expect(deviceutil.isOwnedByUser(held(user.email, {using: true}), user)).to.be.ok
    })

    it('should let an administrator act on someone else\'s device', function() {
      expect(deviceutil.isOwnedByUser(
        held(user.email, {using: false, adminAccess: true}), admin)).to.be.ok
    })

    it('should not let a regular user act on someone else\'s device', function() {
      expect(deviceutil.isOwnedByUser(
        held(admin.email, {using: false, adminAccess: false}), user)).to.not.be.ok
    })

    it('should not let anyone act on a device nobody holds', function() {
      var free = {present: true, ready: true, status: 3, owner: null, using: false}
      expect(deviceutil.isOwnedByUser(free, admin)).to.not.be.ok
    })
  })

  describe('isClaimLive', function() {
    var NOW = 1000

    function device(extra?: object): deviceutil.Claimable {
      return Object.assign({
        owner: null
      , group: {id: 'group1'}
      , restoreOwner: {email: 'user@example.com', usage: null, expiresAt: NOW + 1}
      }, extra)
    }

    it('should hold a device whose claim has not expired', function() {
      expect(deviceutil.isClaimLive(device(), NOW)).to.be.true
    })

    // The claim is only ever settled when a device next goes ready, so a device that never comes
    // back would otherwise stay unaddable for good rather than for the length of the claim
    it('should stop holding a device once the claim expires', function() {
      expect(deviceutil.isClaimLive(device(), NOW + 1)).to.be.false
      expect(deviceutil.isClaimLive(device(), NOW + 100000)).to.be.false
    })

    it('should refuse a claim with no readable expiry rather than hold the device for ever',
      function() {
        expect(deviceutil.isClaimLive(device({restoreOwner: {email: 'user@example.com'}}), NOW))
          .to.be.false
      })

    it('should refuse a device that is unclaimed, already owned, or out of its group', function() {
      expect(deviceutil.isClaimLive(device({restoreOwner: null}), NOW)).to.be.false
      expect(deviceutil.isClaimLive(device({owner: {email: 'other@example.com'}}), NOW)).to.be.false
      expect(deviceutil.isClaimLive(device({group: null}), NOW)).to.be.false
    })

    it('should refuse a missing device', function() {
      expect(deviceutil.isClaimLive(null, NOW)).to.be.false
    })
  })

  describe('isClaimedForOther', function() {
    var NOW = 1000

    function device(extra?: object): deviceutil.Claimable {
      return Object.assign({
        owner: null
      , group: {id: 'group1'}
      , restoreOwner: {email: 'user@example.com', expiresAt: NOW + 1}
      }, extra)
    }

    it('should keep a claimed device from everyone but the claimant', function() {
      expect(deviceutil.isClaimedForOther(device(), 'other@example.com', NOW)).to.be.true
      expect(deviceutil.isClaimedForOther(device(), 'user@example.com', NOW)).to.be.false
    })

    it('should keep nothing once the claim expires or the device is unclaimed', function() {
      expect(deviceutil.isClaimedForOther(device(), 'other@example.com', NOW + 1)).to.be.false
      expect(deviceutil.isClaimedForOther(device({restoreOwner: null}), 'other@example.com', NOW))
        .to.be.false
      expect(deviceutil.isClaimedForOther(null, 'other@example.com', NOW)).to.be.false
    })
  })

  describe('isRestorable', function() {
    var NOW = 1000
    var claim = {email: 'user@example.com', usage: null, expiresAt: NOW + 1}

    function device(extra?: object): deviceutil.Claimable {
      return Object.assign({
        owner: null
      , group: {id: 'group1'}
      , restoreOwner: claim
      }, extra)
    }

    function user(groups: string[]) {
      return {
        email: 'user@example.com'
      , name: 'User'
      , group: 'channel1'
      , groups: {subscribed: groups}
      } as unknown as deviceutil.Viewer
    }

    it('should restore a claim whose user may still use the device', function() {
      expect(deviceutil.isRestorable(device(), user(['group1']), NOW)).to.be.true
    })

    it('should not restore a claim that has expired', function() {
      expect(deviceutil.isRestorable(device(), user(['group1']), NOW + 1)).to.be.false
    })

    // Guards the negated expiry comparison: `expiresAt <= now` would let these through
    it('should not restore a claim with no expiry', function() {
      expect(deviceutil.isRestorable(device({restoreOwner: {email: claim.email}}), user(['group1'])
      , NOW)).to.be.false
    })

    it('should not restore a device nobody claimed', function() {
      expect(deviceutil.isRestorable(device({restoreOwner: null}), user(['group1']), NOW))
        .to.be.false
    })

    it('should not restore a claim whose user no longer exists', function() {
      expect(deviceutil.isRestorable(device(), null, NOW)).to.be.false
    })

    // The device can be moved between groups, or the user unsubscribed, while it is away
    it('should not restore a claim whose user lost access to the group', function() {
      expect(deviceutil.isRestorable(device(), user(['group2']), NOW)).to.be.false
    })

    it('should not restore a device that someone else took in the meantime', function() {
      var taken = device({owner: {email: 'other@example.com'}})
      expect(deviceutil.isRestorable(taken, user(['group1']), NOW)).to.be.false
    })

    it('should not restore a device that has no group', function() {
      expect(deviceutil.isRestorable(device({group: null}), user(['group1']), NOW)).to.be.false
    })

    // A user record from before groups were recorded, rather than one subscribed to nothing
    it('should not restore when the user has no subscriptions recorded', function() {
      expect(deviceutil.isRestorable(device(), {email: 'user@example.com'} as deviceutil.Viewer
      , NOW)).to.be.false
    })
  })
})
