import type {SessionRecord} from '../units/device/plugins/util/session-record.js'
import type {EventEmitter} from 'events'
import type {Readable} from 'stream'
import type EventEmitter3 from 'eventemitter3'
import type protobufjs from 'protobufjs'
import type deviceData from '@devicefarmer/stf-device-db'
import type adbutil from '../util/adbutil.js'
import type devutil from '../util/devutil.js'
import type zmqutil from '../util/zmqutil.js'
import type wirerouter from '../wire/router.js'
import type ChannelManager from '../wire/channelmanager.js'
import type {HwProbeResult} from '../units/device/plugins/util/hwprobe.js'
import type {RotationState} from '../units/device/plugins/util/rotation-state.js'
import type {ConnectStartMessageFields, LogcatFilter, OwnerMessage} from './wire.js'
import type {ScreenGrabber} from './device.js'
import type {
  AirplaneModeEvent
, BatteryEvent
, BrowserPackageEvent
, ConnectivityEvent
, GetBrowsersResponse
, PhoneStateEvent
, RotationEvent
, StfServiceWire
} from './stfservice-wire.js'

export type Adb = ReturnType<typeof adbutil>
export type Router = ReturnType<typeof wirerouter>
export type ZmqSocket = ReturnType<typeof zmqutil.socket>
export type Channels = ChannelManager
export type LocalSocket = Awaited<ReturnType<typeof devutil.waitForLocalSocket>>
export type Identity = ReturnType<typeof devutil.makeIdentity>
export interface DeviceFlags {
  forceMaxPressure?: number
  forceTouchMode?: string
  forceMinScreenScale?: number
  forceTouchOrigin?: string
}

export interface DeviceData extends deviceData.DeviceRecord {
  flags?: DeviceFlags
}
export type {HwProbeResult}

export type NonNullableFields<T> = {[K in keyof T]: NonNullable<T[K]>}

export interface DevicePluginOptions {
  serial: string
  publicIp: string
  storageUrl: string
  groupTimeout: number
  screenReset: boolean
  lockRotation?: boolean
  connectPort: number
  connectUrlPattern: string
  cleanup: boolean
  cleanupFolder: string[]
  cleanupDisableBluetooth: boolean
  cleanupBluetoothBonds: boolean
  cleanupRestoreSettings: boolean
  muteMaster: 'always' | 'inuse' | 'never'
  heartbeatInterval: number
  screenGrabber: string
  phoneRetries?: number
  phoneRetryDelay?: number
  simRefreshInterval?: number
}

export interface StfServiceResource {
  requiredVersion: string
  pkg: string
  main: string
  apk: string
  wire: StfServiceWire
  builder: protobufjs.Root
  startIntent: {
    action: string
    component: string
  }
  path: string
}

export interface SdkInfo {
  level: number
}

export interface MinicapResource {
  grabber: ScreenGrabber
  run(mode: string, cmd: string): ReturnType<Adb['shell']>
}

export interface ScreenOptions {
  publicUrl: string
}

export interface TouchPoint {
  x: number
  y: number
}

export interface TouchPlugin {
  tap(point: TouchPoint): void
}

export interface StorageMeta {
  filename: string
  contentType: string
  knownLength?: number
}

export interface StoragePlugin {
  store(
    type: string
  , stream: Readable
  , meta: StorageMeta
  , limit?: number | AbortSignal
  ): Promise<unknown>
}

export interface DisplayProperties {
  id: number
  width: number
  height: number
  xdpi: number
  ydpi: number
  fps: number
  density: number
  rotation: number
  secure: boolean
  size?: number
  url?: string
}

export interface DisplayEvents {
  rotationChange: [rotation: number]
}

export interface DeviceDisplay extends EventEmitter3.EventEmitter<DisplayEvents> {
  id: number
  properties: DisplayProperties
  updateRotation(newRotation: number): void
}

export type PhoneProperties = Record<string, string>

// Phone properties carrying ways to read them again, so that a SIM card
// swap or another network type on a connected device can be noticed. The
// methods are non-enumerable and invisible to copies of the properties.
// They resolve to null when the read was inconclusive (a SIM card seems
// present but its identifiers could not be read), so that callers can skip
// the poll instead of mistaking it for a removal.
export type RefreshablePhoneProperties = PhoneProperties & {
  refresh(): Promise<PhoneProperties | null>
  readNetwork(): Promise<string | null>
}

export type DeviceIdentity = Identity & {
  display: DisplayProperties
  phone: PhoneProperties
}

export interface Flags {
  has(flag: keyof DeviceFlags): boolean | null | undefined
  get<K extends keyof DeviceFlags, D>(flag: K, defaultValue: D): DeviceFlags[K] | D
}

export type UrlFormat = (template: string, port: number) => string

export interface ServiceEvents {
  airplaneModeChange: [event: AirplaneModeEvent]
  batteryChange: [event: BatteryEvent]
  browserPackageChange: [event: BrowserPackageEvent]
  connectivityChange: [event: ConnectivityEvent]
  phoneStateChange: [event: PhoneStateEvent]
  rotationChange: [event: RotationEvent]
}

export type BrowserList = Omit<GetBrowsersResponse, 'success'>

export interface AccountQuery {
  type: string | null
}

export interface AccountRemoval {
  type: string
  account: string | null
}

export interface ServicePlugin extends EventEmitter<ServiceEvents> {
  type(text: string): void
  // With a signal, these stop before a step that would come after it aborts
  paste(text: string, signal?: AbortSignal): Promise<void>
  copy(): Promise<string | null>
  getDisplay(id: number): Promise<DisplayProperties>
  wake(): void
  rotate(rotation: number): void
  setRotationHandler(
    handler: (rotation: number, requester?: string | null, reservationId?: string | null) => void
  ): void
  // Whether keys, typing and rotations sent by users reach the device, and of which reservation
  setInputEnabled(enabled: boolean, reservationId?: string | null): void
  freezeRotation(rotation: number): void
  thawRotation(rotation?: number): void
  // Until the last rotation is sent, with the unlock that follows unless it stays locked
  waitForRotation(): Promise<void>
  // The settings a session saved on the device and did not put back yet, and those in use
  getRotationState(
    signal: AbortSignal
  ): Promise<{saved: RotationState | null, live: RotationState | null}>
  persistRotationBaseline(state: RotationState, signal: AbortSignal): Promise<void>
  clearRotationBaseline(state: RotationState, signal: AbortSignal): Promise<void>
  version(): Promise<string | null>
  unlock(): Promise<void>
  lock(): Promise<void>
  acquireWakeLock(): Promise<void>
  releaseWakeLock(): Promise<void>
  identity(): Promise<void>
  setClipboard(text: string, signal?: AbortSignal): Promise<void>
  getClipboard(): Promise<string | null>
  getBrowsers(): Promise<BrowserList>
  getProperties(properties: string[]): Promise<PhoneProperties>
  getAccounts(data: AccountQuery, signal?: AbortSignal): Promise<string[]>
  removeAccount(data: AccountRemoval, signal?: AbortSignal): Promise<boolean>
  addAccountMenu(signal?: AbortSignal): Promise<boolean>
  cleanupBondedBluetoothDevices(): Promise<boolean>
  setRingerMode(mode: number, signal?: AbortSignal): Promise<void>
  getRingerMode(): Promise<string>
  setWifiEnabled(enabled: boolean, signal?: AbortSignal): Promise<void>
  getWifiStatus(): Promise<boolean>
  setBluetoothEnabled(enabled: boolean, signal?: AbortSignal): Promise<void>
  // Turns Bluetooth off if it is on, or about to be because of an earlier change
  disableBluetooth(signal?: AbortSignal): Promise<void>
  cleanBluetoothBonds(): Promise<void>
  getBluetoothStatus(): Promise<boolean>
  getSdStatus(ignored?: unknown): Promise<boolean>
  pressKey(key: string): Promise<boolean>
  setMasterMute(mode: boolean): Promise<void>
}

export interface SoloPlugin {
  channel: string
  // Sends the current identity, with the display, to be saved in the device record
  publishIdentity(): void
  poke(): void
}

export interface GroupEvents {
  join: [group: OwnerMessage, identifier?: string | undefined]
  // A release has begun: cleanup comes next, and leave once the device is released
  leaving: [group: OwnerMessage]
  leave: [group: OwnerMessage]
  autojoin: [identifier: string, joined: boolean]
}

export interface SessionGate {
  // open: anybody can have the device. waiting: only a session that is given back. restoring: such
  // a join is under way. closed: nobody, as the device is being cleaned up or held back
  state: 'open' | 'waiting' | 'restoring' | 'closed'
  // The session the device was not cleaned up after yet, if any
  record: SessionRecord | null
  // Whether it was found on the device, so the provider did not know about it
  found: boolean
  device: string
  bootId: string
  rootByDefault: boolean
  // Resolves once the worker has told the others that the device is ready
  announced: Promise<void>
  announce(): void
  admit(owner: string, restored: boolean): boolean
  // Tells how the join that was admitted ended
  settle(joined: boolean): void
  // Also saves it outside the worker. Resolves once the copy on the device is written, or failed.
  save(record: SessionRecord | null): Promise<void>
}

export interface GroupPlugin extends EventEmitter<GroupEvents> {
  get(): Promise<OwnerMessage>
  isManualOwner(requester: string, reservationId: string): boolean
  beforeJoin(handler: (
    signal: AbortSignal
  , manual: boolean
  , join: {owner: OwnerMessage, restored: boolean}
  ) => PromiseLike<void>): void
  beforeLeave(handler: (owner: OwnerMessage, signal: AbortSignal) => PromiseLike<void>): void
  // The handler puts back what a session which was cut off left
  manageManualRotation(restore: () => Promise<void>): void
  // Puts back the rotation (and on foldables the posture) from before a session which was cut off
  restoreRotation(): Promise<void>
  join(
    newGroup: OwnerMessage
  , timeout?: number | null
  , usage?: string | null
  , identifier?: string
  , leaseId?: string | null
  , reservationId?: string | null
  ): Promise<OwnerMessage>
  keepalive(): void
  leave(reason: string, reservationId?: string | null): Promise<OwnerMessage>
}

export interface ConnectPlugin {
  port: number
  url: string
  start(message: ConnectStartMessageFields | null): Promise<string>
  stop(): Promise<void>
  end(): Promise<void>
  isRunning(): boolean
}

export interface LogcatPlugin {
  start(filters: LogcatFilter[]): Promise<void>
  stop(): Promise<void>
  reset(filters: LogcatFilter[]): Promise<void>
  isRunning(): boolean
}

export interface FilesystemPlugin {
  retrieve(file: string): Promise<unknown>
  store(
    href: string
  , file: string
  , onProgress: (fraction: number) => void
  , signal: AbortSignal
  ): Promise<string>
}

export interface RunningInstall {
  pkg: string
  // Resolves once nothing of it runs on the device any more, with whether the app got installed
  settled: Promise<boolean>
}

export interface InstallPlugin {
  running(): RunningInstall[]
  // Whether the current session asked for this app
  isRequested(pkg: string): boolean
}

export interface CleanupPlugin {
  removePackages(signal?: AbortSignal): Promise<unknown[]>
  disableBluetooth(signal?: AbortSignal): Promise<void>
  cleanBluetoothBonds(): Promise<void>
  cleanFolders(signal?: AbortSignal): Promise<void>
  killLeftoverProcesses(
    baseline: ReadonlySet<number>, signal?: AbortSignal, root?: boolean
  ): Promise<unknown>
  removeTmpLeftovers(baseline: ReadonlySet<string>, signal?: AbortSignal): Promise<unknown>
}
