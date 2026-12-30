import {isValidSerial} from './access.js'
import type {DeviceAccess, LoadDevice} from './access.js'

const deviceCommands = new Set([
  'input', 'display', 'clipboard', 'device', 'account', 'sd', 'ringer', 'wifi', 'bluetooth'
, 'group', 'shell', 'forward', 'logcat', 'connect', 'browser', 'store', 'screen', 'fs'
])
const maxEntries = 128

function sameOwner(left: DeviceAccess['owner'], right: DeviceAccess['owner']) {
  return (left?.email || null) === (right?.email || null) &&
    (left?.reservationId || null) === (right?.reservationId || null)
}

export function isDeviceCommand(event: unknown): boolean {
  if (typeof event !== 'string') {
    return false
  }
  const family = event.slice(0, event.indexOf('.'))
  return event !== 'device.note' && deviceCommands.has(family)
}

/** Seeing a device is enough to try to take it; other commands need its owner or an admin. */
export function requiresOwner(event: unknown): boolean {
  return isDeviceCommand(event) && event !== 'group.invite'
}

/** Wire notifications take precedence while their database writes are pending. */
// What the last lagging row said; empty strings mean the row had no channel or group.
interface LaggingRow {
  channel: string
  group: string
}

interface ChannelLookup {
  result: Promise<DeviceAccess | null | undefined>
  closed: () => boolean
}

export class DevicePacketAccess {
  private readonly channels = new Map<string, string>()
  private readonly changed = new Map<string, number>()
  private readonly sessions = new Map<string, number>()
  private readonly observations = new Map<string, Partial<DeviceAccess>>()
  private readonly owners = new Map<string, DeviceAccess['owner']>()
  // Serials whose last snapshot lagged an observation that the row can still catch up with.
  private readonly lagging = new Map<string, LaggingRow>()
  private readonly misses = new Map<string, {until: number, groups: string}>()
  private readonly resolving = new Map<string, ChannelLookup>()
  // This user's group.invite transactions still waiting for a reply, by response channel,
  // with the reservation of a late leave seen since the invite went out.
  private readonly invites = new Map<string, {channel: string, session: number, left?: string}>()
  private revision = 0
  private subscriptionsChanged = 0
  private overflowed = false

  constructor(
    private readonly loadChannel: (channel: string, groups: string[]) =>
      PromiseLike<DeviceAccess | null | undefined>
  , private readonly load: LoadDevice
  , private readonly maxObservations = 4096
  ) {}

  joined(serial: string, usage?: string | null, owner?: DeviceAccess['owner'],
    automationLeaseId?: string | null) {
    this.bump(serial)
    this.update(serial, {usage: usage || null, automationLeaseId: automationLeaseId || null
      , ...(owner ? {owner} : {})})
  }

  released(serial: string, owner?: DeviceAccess['owner']): boolean {
    if (owner && (this.owners.has(serial) ?
      !sameOwner(this.owners.get(serial), owner) : this.overflowed)) {
      // This leave may be newer than an invite that a late leave let through, and
      // could be for the very reservation that invite's reply names.
      for (const [responseChannel, invite] of this.invites) {
        if (invite.left && this.source(invite.channel) === serial) {
          this.invites.delete(responseChannel)
        }
      }
      return false
    }
    const previous = this.sessions.get(serial)
    // A leave of the reservation this socket last saw join predates any reservation the
    // device grants after it, so it does not make a pending invite's reply stale. An
    // evicted session cannot tell whether anything else happened since the invite.
    if (owner?.reservationId && this.owners.has(serial) && previous) {
      for (const invite of this.invites.values()) {
        if (invite.session === previous && this.source(invite.channel) === serial) {
          invite.session = this.revision + 1
          invite.left = owner.reservationId
        }
      }
    }
    this.bump(serial)
    this.update(serial, {owner: null, usage: null, automationLeaseId: null})
    return true
  }

  /** Remembers this user's invite, so that its reply can stand in for a late join notification. */
  invited(responseChannel: string, channel: string) {
    this.invites.delete(responseChannel)
    this.invites.set(responseChannel, {channel, session: this.session(channel)})
    if (this.invites.size > maxEntries) {
      this.invites.delete(this.invites.keys().next().value!)
    }
  }

  forgetInvite(responseChannel: string) {
    this.invites.delete(responseChannel)
  }

  /**
   * The device answers an invite after announcing the join, but the two can reach
   * this socket through different processors, so the reply may come first. Treat
   * a successful reply naming this user as the join, unless a join or leave for the
   * device was seen since the invite went out, which is at least as new. The one
   * exception is a late leave of the reservation this socket last saw join: after a
   * kick and a re-invite, that leave can still be on its way. It is older than any
   * other reservation, so a reply naming a different one is taken. Only the
   * owner is taken from it: a re-invite by the current owner gets a reply but no
   * join notification, and its row keeps whatever usage it had. Like any
   * notification, this only makes the guard wait for the row; it never allows.
   */
  inviteReplied(responseChannel: string, serial: string, email: string
  , success: boolean, body: string | null | undefined) {
    const invite = this.invites.get(responseChannel)
    if (!invite) {
      return
    }
    // Any reply ends the wait for it; a failed or unreadable one records nothing.
    this.invites.delete(responseChannel)
    let owner: DeviceAccess['owner'] | undefined
    try {
      owner = success && body ? JSON.parse(body)?.owner : null
    }
    catch {
      return
    }
    if (owner?.email && owner.email === email && this.source(invite.channel) === serial &&
        this.session(invite.channel) === invite.session &&
        (!invite.left || (owner.reservationId && owner.reservationId !== invite.left))) {
      this.bump(serial)
      this.update(serial, {owner})
    }
  }

  update(serial: string, change: Partial<DeviceAccess>) {
    this.invalidate(serial)
    if (Object.hasOwn(change, 'owner')) {
      if (!this.owners.has(serial) && this.owners.size >= this.maxObservations) {
        this.overflowed = true
        this.invalidate()
        return
      }
      // Keep the latest wire reservation after its database snapshot has caught up.
      this.owners.set(serial, change.owner ?? null)
    }
    const previous = this.observations.get(serial)
    this.observations.delete(serial)
    this.lagging.delete(serial)
    if (!previous && this.observations.size >= this.maxObservations) {
      // These are trusted wire observations, not request cache entries. Losing
      // one could authorize an old database row, so keep this socket read-only.
      this.overflowed = true
      this.lagging.clear()
      this.invalidate()
      return
    }
    this.observations.set(serial, {...previous, ...change})
    if (change.channel) {
      this.remember(change.channel, serial)
    }
  }

  session(channel: string): number {
    return this.sessions.get(this.source(channel)) || 0
  }

  snapshot(device: DeviceAccess): DeviceAccess {
    if (this.overflowed) {
      return {...device, ready: false}
    }
    const observed = this.observations.get(device.serial)
    if (!observed) {
      return device
    }
    const caughtUp = Object.entries(observed).every(([field, value]) => {
      if (field === 'owner') {
        return sameOwner(device.owner, observed.owner)
      }
      if (field === 'group') {
        return device.group?.id === observed.group?.id
      }
      if (field === 'usage' || field === 'automationLeaseId') {
        return (device[field] || null) === (value || null)
      }
      return device[field as keyof DeviceAccess] === value
    })
    if (!caughtUp) {
      // A row owned by someone else will not turn into the observed owner by waiting.
      const rowOwner = device.owner?.email
      if (!rowOwner || rowOwner === observed.owner?.email) {
        this.lagging.set(device.serial, {
          channel: device.channel ?? '', group: device.group?.id ?? ''
        })
      }
      else {
        this.lagging.delete(device.serial)
      }
      // Never turn an old database row into an allow using a notification.
      // Wait for persistence; this also fences reads from before a transfer.
      return {...device, ready: false}
    }
    this.observations.delete(device.serial)
    this.lagging.delete(device.serial)
    // Force concurrent snapshots from before persistence to be read again.
    this.invalidate(device.serial)
    return device
  }

  /**
   * Whether a denied command should be retried against the database instead of
   * failing: the outstanding observation is a manual join by `email`, and the
   * last row read still lags it in a way persistence can fix. That means the row
   * is free or already the same user's, and its channel and group are ones this
   * user may use. A row owned by someone else, a revoked group or a channel
   * mismatch deny immediately. This only buys time; it never authorizes, as an
   * allow still needs a caught-up row. Read-only, unlike snapshot().
   */
  awaitingJoin(channel: string, email: string, groups: string[] = []): boolean {
    if (this.overflowed) {
      return false
    }
    const serial = this.source(channel)
    const observed = this.observations.get(serial)
    const row = this.lagging.get(serial)
    return Boolean(row && observed?.owner?.email && observed.owner.email === email &&
      observed.usage !== 'automation' && observed.present !== false &&
      observed.ready !== false && row.channel === channel &&
      row.group !== '' && groups.includes(row.group))
  }

  invalidate(serial?: string) {
    // An unknown channel has no serial yet, so even a targeted notification
    // invalidates negative results and any in-flight miss.
    this.misses.clear()
    if (this.sessions.size > maxEntries) {
      this.sessions.delete(this.sessions.keys().next().value!)
      this.subscriptionsChanged = ++this.revision
    }
    if (serial) {
      this.changed.delete(serial)
      this.changed.set(serial, ++this.revision)
      if (this.changed.size > maxEntries) {
        this.changed.clear()
        this.subscriptionsChanged = this.revision
      }
    }
    else {
      this.subscriptionsChanged = ++this.revision
    }
  }

  checkpoint(): number {
    return this.revision
  }

  current(channel: string, checkpoint: number): boolean {
    return this.subscriptionsChanged <= checkpoint &&
      (this.changed.get(this.source(channel)) || 0) <= checkpoint
  }

  source(channel: string): string {
    return channel.startsWith('ios:') ? channel.slice(4) : this.channels.get(channel) || channel
  }

  // Starts a new session for the device, kept last so eviction drops the stalest one.
  private bump(serial: string) {
    this.sessions.delete(serial)
    this.sessions.set(serial, this.revision + 1)
  }

  private remember(channel: string, serial: string) {
    this.channels.delete(channel)
    this.channels.set(channel, serial)
    if (this.channels.size > maxEntries) {
      this.channels.delete(this.channels.keys().next().value!)
      // Cached permissions may still reference the evicted channel. They must
      // re-resolve it before a targeted serial notification can be trusted.
      this.invalidate()
    }
  }

  private async resolve(channel: string, groups: string[], closed: () => boolean) {
    const known = this.channels.get(channel)
    if (known) {
      return known
    }
    const subscribed = JSON.stringify(groups)
    const miss = this.misses.get(channel)
    if (miss && miss.until > Date.now() && miss.groups === subscribed) {
      return undefined
    }
    const revision = this.revision
    const key = JSON.stringify([channel, groups])
    let pending = this.resolving.get(key)
    // A replacement packet must not inherit a closed packet's stalled lookup.
    if (!pending || pending.closed()) {
      if (!pending && this.resolving.size >= maxEntries) {
        return undefined
      }
      const result = Promise.resolve().then(() =>
        closed() ? null : this.loadChannel(channel, groups))
      pending = {closed, result}
      this.resolving.set(key, pending)
    }
    let device: DeviceAccess | null | undefined
    try {
      device = await pending.result
    }
    finally {
      if (this.resolving.get(key) === pending) {
        this.resolving.delete(key)
      }
    }
    // A late hit must not remap a channel, nor a late miss hide the next lookup.
    if (!closed() && device?.channel === channel) {
      this.remember(channel, device.serial)
      return device.serial
    }
    if (!closed() && revision === this.revision) {
      this.misses.delete(channel)
      this.misses.set(channel, {until: Date.now() + 250, groups: subscribed})
      if (this.misses.size > maxEntries) {
        this.misses.delete(this.misses.keys().next().value!)
      }
    }
    return undefined
  }

  async allows(channel: unknown, groups: string[], load: LoadDevice = this.load,
    closed: () => boolean = () => false): Promise<boolean> {
    if (this.overflowed || typeof channel !== 'string' || channel.length > 256) {
      return false
    }
    const serial = channel.startsWith('ios:') ? channel.slice(4) :
      await this.resolve(channel, groups, closed)
    if (closed() || !isValidSerial(serial)) {
      return false
    }
    const loaded = await load(serial)
    if (closed()) {
      return false
    }
    const device = loaded && this.snapshot(loaded)
    return Boolean(device && device.channel === channel && device.present && device.ready &&
      device.group?.id && groups.includes(device.group.id) &&
      device.usage !== 'automation' && !device.automationLeaseId)
  }
}
