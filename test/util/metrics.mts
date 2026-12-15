import * as chai from 'chai'
var expect = chai.expect

import apiutil from '../../lib/util/apiutil.js'
import wire from '../../lib/wire/index.js'
import metrics from '../../lib/util/metrics.js'

function device(properties?: object): Parameters<typeof metrics.deviceState>[0] {
  return Object.assign({
    serial: 'serial'
  , present: true
  , ready: true
  , status: wire.DeviceStatus.ONLINE
  , owner: null
  }, properties)
}

describe('Metrics', function() {
  describe('deviceState', function() {
    it('should report an unplugged device as absent whatever its other fields', function() {
      expect(metrics.deviceState(device({present: false}))).to.equal('absent')
      expect(metrics.deviceState(device({
        present: false
      , owner: {email: 'someone@example.org'}
      }))).to.equal('absent')
    })

    it('should report the adb status of a present device', function() {
      expect(metrics.deviceState(device({status: wire.DeviceStatus.OFFLINE})))
        .to.equal('offline')
      expect(metrics.deviceState(device({status: wire.DeviceStatus.UNAUTHORIZED})))
        .to.equal('unauthorized')
    })

    it('should report a not yet prepared online device as preparing', function() {
      expect(metrics.deviceState(device({ready: false}))).to.equal('preparing')
    })

    it('should report a ready online device as available or busy according to its owner',
      function() {
        expect(metrics.deviceState(device())).to.equal('available')
        expect(metrics.deviceState(device({owner: {email: 'someone@example.org'}})))
          .to.equal('busy')
      }
    )

    // A flagged device cannot be taken, so it must not count towards the available capacity
    it('should report a free device in maintenance as maintenance, and a held one as busy'
    , function() {
      var maintenance = {email: 'admin@example.org', name: 'Admin', reason: 'x', since: 1}
      expect(metrics.deviceState(device({maintenance}))).to.equal('maintenance')
      expect(metrics.deviceState(device({maintenance, owner: {email: 'someone@example.org'}})))
        .to.equal('busy')
    })

    it('should report a device being connected or authorized as present', function() {
      expect(metrics.deviceState(device({status: wire.DeviceStatus.CONNECTING})))
        .to.equal('present')
      expect(metrics.deviceState(device({status: wire.DeviceStatus.AUTHORIZING})))
        .to.equal('present')
    })
  })

  describe('aggregateDevices', function() {
    it('should zero fill every known state so that no time serie ever disappears', function() {
      var stats = metrics.aggregateDevices([])

      expect(Object.keys(stats.byState).sort()).to.deep.equal(metrics.DEVICE_STATES.slice().sort())
      metrics.DEVICE_STATES.forEach(function(state) {
        expect(stats.byState[state]).to.equal(0)
      })
    })

    it('should count the devices per state', function() {
      var stats = metrics.aggregateDevices([
        device()
      , device({owner: {email: 'someone@example.org'}})
      , device({ready: false})
      , device({present: false})
      , device({maintenance: {email: 'admin@example.org', name: 'Admin', reason: 'x', since: 1}})
      ])

      expect(stats.total).to.equal(5)
      expect(stats.byState.maintenance).to.equal(1)
      expect(stats.available).to.equal(1)
      expect(stats.busy).to.equal(1)
      expect(stats.byState.available).to.equal(1)
      expect(stats.byState.busy).to.equal(1)
      expect(stats.byState.preparing).to.equal(1)
      expect(stats.byState.absent).to.equal(1)
    })

    it('should count the distinct providers of the present devices only', function() {
      var stats = metrics.aggregateDevices([
        device({provider: {name: 'provider1'}})
      , device({provider: {name: 'provider1'}})
      , device({provider: {name: 'provider2'}})
      , device({present: false, provider: {name: 'provider3'}})
      , device({provider: null})
      ])

      expect(stats.providers).to.equal(2)
    })
  })

  describe('aggregateUsers', function() {
    it('should count the users per privilege and ignore the unknown ones', function() {
      var stats = metrics.aggregateUsers([
        {privilege: apiutil.ADMIN}
      , {privilege: apiutil.USER}
      , {privilege: apiutil.USER}
      , {privilege: 'wat'}
      ])

      expect(stats.total).to.equal(4)
      expect(stats.byPrivilege[apiutil.ADMIN]).to.equal(1)
      expect(stats.byPrivilege[apiutil.USER]).to.equal(2)
      expect(stats.byPrivilege[apiutil.ROOT]).to.equal(0)
      expect(stats.byPrivilege.wat).to.be.an('undefined')
    })
  })

  describe('aggregateGroups', function() {
    it('should count the active groups using isActive and not the group state', function() {
      var stats = metrics.aggregateGroups([
        {isActive: true, state: apiutil.READY, class: apiutil.STANDARD}
      , {isActive: false, state: apiutil.READY, class: apiutil.ONCE}
      , {isActive: false, state: apiutil.PENDING, class: apiutil.ONCE}
      ])

      expect(stats.total).to.equal(3)
      expect(stats.active).to.equal(1)
      expect(stats.byState[apiutil.READY]).to.equal(2)
      expect(stats.byState[apiutil.PENDING]).to.equal(1)
      expect(stats.byState[apiutil.WAITING]).to.equal(0)
      expect(stats.byClass[apiutil.ONCE]).to.equal(2)
      expect(stats.byClass[apiutil.STANDARD]).to.equal(1)
    })
  })

  describe('update', function() {
    it('should expose the counters using the Prometheus text exposition format', function() {
      metrics.update([device(), device({present: false})], [{privilege: apiutil.ADMIN}], [])

      return metrics.register.metrics().then(function(body) {
        expect(body).to.contain('stf_devices_total{app="stf"} 2')
        expect(body).to.contain('stf_devices_available{app="stf"} 1')
        expect(body).to.contain('stf_users_total{app="stf"} 1')
        expect(body).to.contain('stf_groups_total{app="stf"} 0')
        expect(body).to.contain('stf_devices_by_state{state="absent",app="stf"} 1')
      })
    })

    it('should not leak the previous values of a label', function() {
      metrics.update([device({owner: {email: 'someone@example.org'}})], [], [])

      return metrics.register.metrics()
        .then(function(body) {
          expect(body).to.contain('stf_devices_by_state{state="busy",app="stf"} 1')
          metrics.update([], [], [])
          return metrics.register.metrics()
        })
        .then(function(body) {
          expect(body).to.contain('stf_devices_by_state{state="busy",app="stf"} 0')
        })
    })
  })

  describe('battery', function() {
    var battery = {
      status: 'charging'
    , health: 'good'
    , source: 'usb'
    , level: 80
    , scale: 100
    , temp: 31.5
    , voltage: 4.2
    }

    function scrape(devices: object[]) {
      metrics.update(devices as Parameters<typeof metrics.update>[0], [], [])
      return metrics.register.metrics()
    }

    it('should export the battery readings of a present device by serial', function() {
      return scrape([device({serial: 'a', battery})]).then(function(body) {
        expect(body).to.contain('stf_device_battery_level_ratio{serial="a",app="stf"} 0.8')
        expect(body).to.contain(
          'stf_device_battery_temperature_celsius{serial="a",app="stf"} 31.5')
        expect(body).to.contain('stf_device_battery_voltage_volts{serial="a",app="stf"} 4.2')
      })
    })

    it('should zero fill every known health and drop the unknown ones', function() {
      return scrape([
        device({serial: 'a', battery})
      , device({serial: 'b', battery: Object.assign({}, battery, {health: 'unknown_42'})})
      ]).then(function(body) {
        expect(body).to.contain('stf_device_battery_health{serial="a",health="good",app="stf"} 1')
        expect(body).to.contain(
          'stf_device_battery_health{serial="a",health="overheat",app="stf"} 0')
        metrics.BATTERY_HEALTHS.forEach(function(health) {
          expect(body).to.contain(
            `stf_device_battery_health{serial="b",health="${health}",app="stf"} 0`)
        })
        expect(body).not.to.contain('unknown_42')
      })
    })

    // An unplugged device keeps its last reading in the database, which would never change again
    it('should not export the battery of an absent device', function() {
      return scrape([device({serial: 'a', present: false, battery})]).then(function(body) {
        expect(body).not.to.contain('serial="a"')
      })
    })

    // STFService reads every battery extra with a default of 0, so 0 means not reported
    it('should skip the readings a device did not report', function() {
      return scrape([
        device({serial: 'a'})
      , device({serial: 'b', battery: Object.assign({}, battery, {scale: 0})})
      , device({serial: 'c', battery: Object.assign({}, battery, {temp: 0, voltage: 0})})
      ]).then(function(body) {
        expect(body).not.to.match(/stf_device_battery_\w+\{serial="a"/)
        expect(body).not.to.contain('stf_device_battery_level_ratio{serial="b"')
        expect(body).to.contain('stf_device_battery_voltage_volts{serial="b",app="stf"} 4.2')
        expect(body).to.contain('stf_device_battery_level_ratio{serial="c",app="stf"} 0.8')
        expect(body).not.to.contain('stf_device_battery_temperature_celsius{serial="c"')
        expect(body).not.to.contain('stf_device_battery_voltage_volts{serial="c"')
      })
    })

    it('should keep a real temperature of zero when the voltage is reported', function() {
      return scrape([device({serial: 'a', battery: Object.assign({}, battery, {temp: 0})})])
        .then(function(body) {
          expect(body).to.contain('stf_device_battery_temperature_celsius{serial="a",app="stf"} 0')
        })
    })

    // STFService only runs on an online and ready device, so any other one holds an old reading
    it('should not export the battery of a device STFService does not run on', function() {
      return scrape([
        device({serial: 'a', status: wire.DeviceStatus.UNAUTHORIZED, battery})
      , device({serial: 'b', ready: false, battery})
      , device({serial: 'c', owner: {email: 'someone@example.org'}, battery})
      ]).then(function(body) {
        expect(body).not.to.match(/stf_device_battery_\w+\{serial="[ab]"/)
        expect(body).to.contain('stf_device_info{serial="a"')
        expect(body).to.contain('stf_device_battery_level_ratio{serial="c",app="stf"} 0.8')
      })
    })

    it('should drop the series of a device which went away since the last scrape', function() {
      return scrape([device({serial: 'a', battery})])
        .then(function() {
          return scrape([device({serial: 'b', battery})])
        })
        .then(function(body) {
          expect(body).not.to.contain('serial="a"')
          expect(body).to.contain('stf_device_battery_level_ratio{serial="b",app="stf"} 0.8')
        })
    })
  })

  describe('device info', function() {
    it('should describe every present device for joins on the serial', function() {
      metrics.update([
        device({
          serial: 'a'
        , model: 'Model A'
        , manufacturer: 'Maker'
        , provider: {name: 'provider1'}
        })
      , device({serial: 'b', present: false, provider: {name: 'provider1'}})
      ], [], [])

      return metrics.register.metrics().then(function(body) {
        expect(body).to.contain('stf_device_info{serial="a",model="Model A",manufacturer="Maker",' +
          'provider="provider1",app="stf"} 1')
        expect(body).not.to.contain('serial="b"')
      })
    })
  })
})
