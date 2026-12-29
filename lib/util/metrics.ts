/**
* Copyright © 2026 Matan Baruch <matan.baruch@unity3d.com> - Licensed under the Apache license 2.0
**/

import client from 'prom-client'

import apiutil from './apiutil.js'
import wire from '../wire/index.js'

type Counts = {[label: string]: number}

type DeviceState =
  'absent' | 'present' | 'offline' | 'unauthorized' | 'preparing' | 'available' | 'busy'
  | 'maintenance'

interface MetricsBattery {
  health?: string
  level?: number
  scale?: number
  temp?: number | null
  voltage?: number | null
}

interface MetricsDevice {
  serial?: string
  model?: string
  manufacturer?: string
  battery?: MetricsBattery | null
  present?: boolean
  ready?: boolean
  status?: number
  owner?: object | null
  maintenance?: object | null
  provider?: {name?: string} | null
}

interface MetricsUser {
  privilege: string
}

interface MetricsGroup {
  isActive?: boolean
  state: string
  class: string
}

interface DeviceStats {
  total: number
  available: number
  busy: number
  providers: number
  byState: Counts
}

interface UserStats {
  total: number
  byPrivilege: Counts
}

interface GroupStats {
  total: number
  active: number
  byState: Counts
  byClass: Counts
}

interface Metrics {
  DEVICE_STATES: DeviceState[]
  GROUP_STATES: string[]
  GROUP_CLASSES: string[]
  USER_PRIVILEGES: string[]
  BATTERY_HEALTHS: string[]
  deviceState(device: MetricsDevice): DeviceState
  aggregateDevices(devices: MetricsDevice[]): DeviceStats
  aggregateUsers(users: MetricsUser[]): UserStats
  aggregateGroups(groups: MetricsGroup[]): GroupStats
  update(devices: MetricsDevice[], users: MetricsUser[], groups: MetricsGroup[]): void
  register: client.Registry
  gauges: typeof gauges
}

const metrics: Metrics = Object.create(null)

// Aggregate device states, computed the same way as the device list does in
// res/app/components/stf/device/enhance-device/enhance-device-service.js; the 'using' and
// 'automation' states are not computed here since they only make sense for a given user session
metrics.DEVICE_STATES = [
  'absent'
, 'present'
, 'offline'
, 'unauthorized'
, 'preparing'
, 'available'
, 'busy'
, 'maintenance'
]

metrics.GROUP_STATES = [apiutil.PENDING, apiutil.READY, apiutil.WAITING]
metrics.GROUP_CLASSES = Object.keys(apiutil.CLASS_DURATION)
metrics.USER_PRIVILEGES = [apiutil.ROOT, apiutil.ADMIN, apiutil.USER]

// The battery health labels STFService sends (BatteryMonitor.healthLabel); it reports any other
// Android health constant as 'unknown_<n>', which is dropped
metrics.BATTERY_HEALTHS = [
  'good'
, 'overheat'
, 'dead'
, 'over_voltage'
, 'unspecified_failure'
, 'cold'
, 'unknown'
]

const register = new client.Registry()

register.setDefaultLabels({app: 'stf'})
client.collectDefaultMetrics({register: register})

const gauges = {
  devicesTotal: new client.Gauge({
    name: 'stf_devices_total'
  , help: 'Number of devices known to STF, whether they are present or not'
  , registers: [register]
  })
, devicesByState: new client.Gauge({
    name: 'stf_devices_by_state'
  , help: 'Number of devices per aggregate device state'
  , labelNames: ['state']
  , registers: [register]
  })
, devicesAvailable: new client.Gauge({
    name: 'stf_devices_available'
  , help: 'Number of devices in the available state'
  , registers: [register]
  })
, devicesBusy: new client.Gauge({
    name: 'stf_devices_busy'
  , help: 'Number of devices in the busy state'
  , registers: [register]
  })
, providersTotal: new client.Gauge({
    name: 'stf_providers_total'
  , help: 'Number of distinct providers serving at least one present device'
  , registers: [register]
  })
, usersTotal: new client.Gauge({
    name: 'stf_users_total'
  , help: 'Number of users known to STF'
  , registers: [register]
  })
, usersByPrivilege: new client.Gauge({
    name: 'stf_users_by_privilege'
  , help: 'Number of users per privilege'
  , labelNames: ['privilege']
  , registers: [register]
  })
, groupsTotal: new client.Gauge({
    name: 'stf_groups_total'
  , help: 'Number of groups known to STF'
  , registers: [register]
  })
, groupsActive: new client.Gauge({
    name: 'stf_groups_active'
  , help: 'Number of groups which are currently active'
  , registers: [register]
  })
, groupsByState: new client.Gauge({
    name: 'stf_groups_by_state'
  , help: 'Number of groups per group state'
  , labelNames: ['state']
  , registers: [register]
  })
, groupsByClass: new client.Gauge({
    name: 'stf_groups_by_class'
  , help: 'Number of groups per group class'
  , labelNames: ['class']
  , registers: [register]
  })
  // The per device series are labelled by serial only, so that they survive a device moving to
  // another provider; join them with stf_device_info to get the model or the provider
, deviceInfo: new client.Gauge({
    name: 'stf_device_info'
  , help: 'Always 1, one series per present device, to join the per device series on the serial'
  , labelNames: ['serial', 'model', 'manufacturer', 'provider']
  , registers: [register]
  })
, batteryLevel: new client.Gauge({
    name: 'stf_device_battery_level_ratio'
  , help: 'Battery charge of each present device, from 0 to 1'
  , labelNames: ['serial']
  , registers: [register]
  })
, batteryTemperature: new client.Gauge({
    name: 'stf_device_battery_temperature_celsius'
  , help: 'Battery temperature of each present device'
  , labelNames: ['serial']
  , registers: [register]
  })
, batteryVoltage: new client.Gauge({
    name: 'stf_device_battery_voltage_volts'
  , help: 'Battery voltage of each present device'
  , labelNames: ['serial']
  , registers: [register]
  })
, batteryHealth: new client.Gauge({
    name: 'stf_device_battery_health'
  , help: 'Battery health of each present device: 1 for the current health, 0 for the others'
  , labelNames: ['serial', 'health']
  , registers: [register]
  })
}

const deviceGauges = [
  gauges.deviceInfo
, gauges.batteryLevel
, gauges.batteryTemperature
, gauges.batteryVoltage
, gauges.batteryHealth
]

const BATTERY_STATES: DeviceState[] = ['available', 'busy', 'maintenance']

function isReading(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function setDevice(device: MetricsDevice & {serial: string}) {
  const serial = device.serial
  const battery = device.battery

  gauges.deviceInfo.set({
    serial
  , model: device.model || ''
  , manufacturer: device.manufacturer || ''
  , provider: (device.provider && device.provider.name) || ''
  }, 1)

  // STFService only runs on an online and ready device: any other one holds an old reading
  if (!battery || !BATTERY_STATES.includes(metrics.deviceState(device))) {
    return
  }
  // STFService reads every battery extra with a default of 0, so a zero scale or voltage means
  // that the device did not report it; a temperature of 0 is only trusted along with a voltage
  if (isReading(battery.level) && isReading(battery.scale) && battery.scale > 0) {
    gauges.batteryLevel.set({serial}, battery.level / battery.scale)
  }
  if (isReading(battery.voltage) && battery.voltage > 0) {
    gauges.batteryVoltage.set({serial}, battery.voltage)
    if (isReading(battery.temp)) {
      gauges.batteryTemperature.set({serial}, battery.temp)
    }
  }
  metrics.BATTERY_HEALTHS.forEach(function(health) {
    gauges.batteryHealth.set({serial, health}, health === battery.health ? 1 : 0)
  })
}

function setDevices(devices: MetricsDevice[]) {
  deviceGauges.forEach(function(gauge) {
    gauge.reset()
  })
  devices.forEach(function(device) {
    // An absent device keeps its last reading in the database, which would never change again
    if (device.present && device.serial) {
      setDevice(device as MetricsDevice & {serial: string})
    }
  })
}

function zeroFill(values: string[]) {
  return values.reduce(function(counts: Counts, value) {
    counts[value] = 0
    return counts
  }, Object.create(null))
}

// Counts only the already known label values so that a corrupted database row can't create an
// unbounded number of time series
function count(counts: Counts, value: string) {
  const current = counts[value]

  if (typeof current === 'number') {
    counts[value] = current + 1
  }
}

function setLabeled(gauge: client.Gauge, label: string, counts: Counts) {
  gauge.reset()
  Object.keys(counts).forEach(function(value) {
    const labels = Object.create(null)

    labels[label] = value
    gauge.set(labels, counts[value]!)
  })
}

metrics.deviceState = function(device: MetricsDevice) {
  if (!device.present) {
    return 'absent'
  }
  switch (device.status) {
    case wire.DeviceStatus.OFFLINE:
      return 'offline'
    case wire.DeviceStatus.UNAUTHORIZED:
      return 'unauthorized'
    case wire.DeviceStatus.ONLINE:
      if (!device.ready) {
        return 'preparing'
      }
      if (device.owner) {
        return 'busy'
      }
      // Whoever holds a flagged device keeps it, so it is busy until they release it
      return device.maintenance ? 'maintenance' : 'available'
    default:
      return 'present'
  }
}

metrics.aggregateDevices = function(devices: MetricsDevice[]) {
  const stats = {
    total: devices.length
  , available: 0
  , busy: 0
  , providers: 0
  , byState: zeroFill(metrics.DEVICE_STATES)
  }
  const providers = Object.create(null)

  devices.forEach(function(device) {
    const state = metrics.deviceState(device)

    count(stats.byState, state)

    if (state === 'available') {
      stats.available += 1
    }
    if (state === 'busy') {
      stats.busy += 1
    }
    if (device.present && device.provider && device.provider.name) {
      providers[device.provider.name] = true
    }
  })
  stats.providers = Object.keys(providers).length
  return stats
}

metrics.aggregateUsers = function(users: MetricsUser[]) {
  const stats = {
    total: users.length
  , byPrivilege: zeroFill(metrics.USER_PRIVILEGES)
  }

  users.forEach(function(user) {
    count(stats.byPrivilege, user.privilege)
  })
  return stats
}

metrics.aggregateGroups = function(groups: MetricsGroup[]) {
  const stats = {
    total: groups.length
  , active: 0
  , byState: zeroFill(metrics.GROUP_STATES)
  , byClass: zeroFill(metrics.GROUP_CLASSES)
  }

  groups.forEach(function(group) {
    if (group.isActive) {
      stats.active += 1
    }
    count(stats.byState, group.state)
    count(stats.byClass, group.class)
  })
  return stats
}

metrics.update = function(
  devices: MetricsDevice[]
, users: MetricsUser[]
, groups: MetricsGroup[]
) {
  const deviceStats = metrics.aggregateDevices(devices)
  const userStats = metrics.aggregateUsers(users)
  const groupStats = metrics.aggregateGroups(groups)

  gauges.devicesTotal.set(deviceStats.total)
  gauges.devicesAvailable.set(deviceStats.available)
  gauges.devicesBusy.set(deviceStats.busy)
  gauges.providersTotal.set(deviceStats.providers)
  setLabeled(gauges.devicesByState, 'state', deviceStats.byState)
  setDevices(devices)

  gauges.usersTotal.set(userStats.total)
  setLabeled(gauges.usersByPrivilege, 'privilege', userStats.byPrivilege)

  gauges.groupsTotal.set(groupStats.total)
  gauges.groupsActive.set(groupStats.active)
  setLabeled(gauges.groupsByState, 'state', groupStats.byState)
  setLabeled(gauges.groupsByClass, 'class', groupStats.byClass)
}

metrics.register = register
metrics.gauges = gauges

export default metrics
