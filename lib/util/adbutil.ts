/**
* Copyright © 2024 code initially contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
**/

import net from 'net'

import adbkit from '@devicefarmer/adbkit'
import type {
  Client
, DeviceClient
, SocketOptions
, StartActivityOptions
, WaitOptions
} from '@devicefarmer/adbkit'
import type {Readable} from 'stream'

interface AdbOptions {
  adbHost: string
  adbPort: number
}

type LogcatOptions = Parameters<DeviceClient['openLogcat']>[0]
type ShellCommand = Parameters<DeviceClient['shell']>[0]

interface AdbWrapper {
  client: Client
  Keycode: typeof adbkit.KeyCodes
  Parser: typeof adbkit.Parser
  util: typeof adbkit.Adb.util
  readdir(serial: string, path: string): ReturnType<DeviceClient['readdir']>
  stat(serial: string, path: string): ReturnType<DeviceClient['stat']>
  openLocal(serial: string, path: string): ReturnType<DeviceClient['openLocal']>
  openLogcat(serial: string, options?: LogcatOptions): ReturnType<DeviceClient['openLogcat']>
  shell(serial: string, command: ShellCommand): ReturnType<DeviceClient['shell']>
  push(
    serial: string
  , contents: string | Readable
  , path: string
  , mode?: number
  ): ReturnType<DeviceClient['push']>
  pull(serial: string, path: string): ReturnType<DeviceClient['pull']>
  install(serial: string, apk: string | Readable): ReturnType<DeviceClient['install']>
  installRemote(serial: string, apk: string): ReturnType<DeviceClient['installRemote']>
  uninstall(serial: string, pkg: string): ReturnType<DeviceClient['uninstall']>
  clear(serial: string, pkg: string): ReturnType<DeviceClient['clear']>
  reboot(serial: string): ReturnType<DeviceClient['reboot']>
  waitBootComplete(
    serial: string
  , options?: WaitOptions
  ): ReturnType<DeviceClient['waitBootComplete']>
  getPackages(serial: string): ReturnType<DeviceClient['getPackages']>
  getProperties(serial: string): ReturnType<DeviceClient['getProperties']>
  startActivity(
    serial: string
  , options: StartActivityOptions
  ): ReturnType<DeviceClient['startActivity']>
  createTcpUsbBridge(
    serial: string
  , options: SocketOptions
  ): ReturnType<Client['createTcpUsbBridge']>
  trackDevices(signal?: AbortSignal): ReturnType<Client['trackDevices']>
}

// Firewalls and NAT forget a TCP connection that stays idle for too long, and its next use then
// fails. Probe idle connections to the ADB server often enough to stay known, but give up only
// after 5 minutes without an answer, so that a short network outage doesn't end them.
const KEEPALIVE_DELAY = 60 * 1000
const KEEPALIVE_INTERVAL = 30 * 1000
const KEEPALIVE_COUNT = 10

function configureConnections(client: Client, trackerSignal?: AbortSignal) {
  if (trackerSignal) {
    client.options.signal = trackerSignal
  }
  // Older Node.js versions can't set the interval and count, and would give up after 10 seconds.
  // An idle connection survives longer outages than that without any probes.
  const keepAlive = net.Socket.prototype.setKeepAlive.length >= 4
  if (!keepAlive && !trackerSignal) {
    return
  }
  const connection = client.connection
  client.connection = async function() {
    const conn = await connection.call(client)
    if (keepAlive) {
      conn.socket.setKeepAlive(true, KEEPALIVE_DELAY, KEEPALIVE_INTERVAL, KEEPALIVE_COUNT)
    }
    if (trackerSignal) {
      // adbkit ends the writable side on tracker.end(). Don't wait for a silent server's FIN.
      conn.socket.once('finish', () => conn.destroy())
    }
    return conn
  }
}

function createClient(options?: AdbOptions, trackerSignal?: AbortSignal): Client {
  const client = typeof options === 'undefined' ?
    adbkit.Adb.createClient() :
    adbkit.Adb.createClient({
      host: options.adbHost
    , port: options.adbPort
    })
  configureConnections(client, trackerSignal)
  return client
}

export default function(options?: AdbOptions): AdbWrapper {
  return {
    client: createClient(options)
  , Keycode: adbkit.KeyCodes
  , Parser: adbkit.Parser
  , util: adbkit.Adb.util
  , readdir: function(serial, path) {
      return this.client.getDevice(serial).readdir(path)
    }
  , stat: function(serial, path) {
      return this.client.getDevice(serial).stat(path)
    }
  , openLocal: function(serial, path) {
      return this.client.getDevice(serial).openLocal(path)
    }
  , openLogcat: function(serial, options) {
      return this.client.getDevice(serial).openLogcat(options)
    }
  , shell: function(serial, command) {
      return this.client.getDevice(serial).shell(command)
    }
  , push: function(serial, contents, path, mode) {
      return this.client.getDevice(serial).push(contents, path, mode)
    }
  , pull: function(serial, path) {
      return this.client.getDevice(serial).pull(path)
    }
  , install: function(serial, apk) {
      return this.client.getDevice(serial).install(apk)
    }
  , installRemote: function(serial, apk) {
      return this.client.getDevice(serial).installRemote(apk)
    }
  , uninstall: function(serial, pkg) {
      return this.client.getDevice(serial).uninstall(pkg)
    }
  , clear: function(serial, pkg) {
      return this.client.getDevice(serial).clear(pkg)
    }
  , reboot: function(serial) {
      return this.client.getDevice(serial).reboot()
    }
  , waitBootComplete: function(serial, options) {
      return this.client.getDevice(serial).waitBootComplete(options)
    }
  , getPackages: function(serial) {
      return this.client.getDevice(serial).getPackages()
    }
  , getProperties: function(serial) {
      return this.client.getDevice(serial).getProperties()
    }
  , startActivity: function(serial, options) {
      return this.client.getDevice(serial).startActivity(options)
    }
  , createTcpUsbBridge: function(serial, options) {
      return this.client.createTcpUsbBridge(serial, options)
    }
  , trackDevices: function(signal) {
      if (!signal) {
        return this.client.trackDevices()
      }
      // adbkit has no tracker to end until ADB replies OKAY. Give this connection its own
      // signal without changing the options of concurrent connections.
      return createClient(options, signal).trackDevices()
    }
  }
}
