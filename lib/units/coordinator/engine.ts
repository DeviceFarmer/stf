import {createHash, randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {getSystemErrorMap} from 'node:util'
import logger from '../../util/logger.js'
import {BackendError, IosScreenWakeError} from './backend.js'
import {iosScreenWakeFailed} from '../../util/automation-lease.js'
import {CoordinatorError, endpoint} from './config.js'
import {validMaintenanceId, validMaintenanceSerial} from './maintenance.js'
import {wdaProfileCovers} from './wda-profile.js'
import type {StateStore} from './state.js'
import type {
  AdbPool, AllocationInput, AllocationRequest, CaptureReconciliationInput, CoordinatorOptions
, CoordinatorState, FarmBackend
, FarmDevice, ForcedReleaseInput, GridStatus, Lease, UpstreamResponse
} from './types.js'

const log = logger.createLogger('coordinator')
const terminal = new Set(['released', 'expired'])
const requestTerminal = new Set(['cancelled', 'expired', 'failed'])
const requestRetentionMs = 7 * 24 * 60 * 60 * 1000
const projectRequestLimit = 10000

function matchesAdbRoute(capabilities: Record<string, unknown>, pool: AdbPool) {
  const port = capabilities['appium:adbPort']
  return capabilities['appium:remoteAdbHost'] === pool.host &&
    (typeof port === 'undefined' || port === pool.port)
}

/** The message of a W3C error reply that names no session. */
function w3cError(response: UpstreamResponse, status: number, error: string) {
  if (response.status !== status ||
      !/^application\/json(?:\s*;|$)/i.test(response.contentType)) {
    return null
  }
  try {
    const record = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
    const result: unknown = JSON.parse(response.body.toString())
    if (!record(result) || !record(result.value)) {
      return null
    }
    const value = result.value
    // Selenium Grid sends the stacktrace as an array of frames instead of a string.
    return value.error === error && typeof value.message === 'string' &&
      (typeof value.stacktrace === 'undefined' || typeof value.stacktrace === 'string' ||
        Array.isArray(value.stacktrace)) &&
      (typeof result.sessionId === 'undefined' || result.sessionId === null) &&
      (typeof value.sessionId === 'undefined' || value.sessionId === null) ?
      value.message : null
  }
  catch {
    return null
  }
}

/** An explicit W3C argument rejection proves that no session was created. */
function rejectedSessionCreation(response: UpstreamResponse) {
  return w3cError(response, 400, 'invalid argument') !== null
}

// Selenium's relay wraps the error reply of the service it relays to (Appium) as
// "Error while creating session with the service <url>. Response code <status>. Message: …",
// after Grid's own "Could not start a new session." prefixes. A timeout or a broken
// connection to the service carries the exception's text instead.
const driverRefusal = new RegExp('^(?:Could not start a new session\\. )*' +
  'Error while creating session with the service \\S+\\. ' +
  '(?:Could not start a new session\\. )?Response code (?:400|500)\\. Message: ')

/**
 * Grid's W3C "session not created" that carries the driver's own refusal, for example an
 * app that isn't installed. Grid sends the same error when its queue or its relay to the
 * driver times out, and the driver may still finish that session without Grid knowing it.
 */
function driverRefusedSession(response: UpstreamResponse) {
  const message = w3cError(response, 500, 'session not created')
  return message !== null && driverRefusal.test(message)
}

/**
 * The reply for a session that Appium ended or Grid can't route. In a web context
 * Chromedriver sends the same one for its own session while Appium's is alive.
 */
function unknownSession(response: UpstreamResponse) {
  return w3cError(response, 404, 'invalid session id') !== null
}

export class Coordinator {
  private state: CoordinatorState = {version: 2, requests: [], leases: [], maintenance: []}
  private queue: Promise<unknown> = Promise.resolve()
  private owner = ''
  private initialized = false
  private stopping = false
  private fault = false
  private schedulingError: string | null = null
  private readonly renewed = new Map<string, number>()
  private readonly commands = new Map<string, Promise<unknown>>()
  private readonly closingSessions = new Set<string>()
  private readonly allocations = new Map<string, Promise<void>>()
  private readonly cleanups = new Map<string, Promise<void>>()
  private readonly reconciliations = new Map<string, {fingerprint: string
    , operation: Promise<ReturnType<Coordinator['leaseView']>>}>()
  private ticking: Promise<void> | null = null
  private projectLimits = new Map<string, number>()

  constructor(readonly options: CoordinatorOptions, private readonly pools: AdbPool[],
    private readonly backend: FarmBackend, private readonly store: StateStore,
    private readonly now: () => number = Date.now) {}

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => {})
    return result
  }

  private async save(state = this.state) {
    if (this.healthy) {
      try {
        await this.store.save(state)
        return
      }
      catch (error) {
        this.fault = true
        // System diagnostics omit the filenames and other data from the exception.
        const {errno, syscall} = error instanceof Error ? error as NodeJS.ErrnoException : {}
        const systemError = typeof errno === 'number' ? getSystemErrorMap().get(errno) : null
        const operation = typeof syscall === 'string' && /^[a-z_]{1,32}$/.test(syscall) ?
          syscall : 'save'
        const cause = systemError ? systemError.join(' ') : 'unknown storage error'
        log.error('Coordinator state write failed (%s): %s', operation, cause)
      }
    }
    throw new CoordinatorError(503, 'state_unavailable', 'Persistent state is unavailable')
  }

  private assertReady() {
    if (!this.ready) {
      throw new CoordinatorError(503, 'not_ready', 'Coordinator is not ready')
    }
  }

  get healthy() {
    return !this.fault
  }

  get ready() {
    return this.initialized && !this.stopping && this.healthy
  }

  get stfTimeoutMs() {
    const grace = 180 + 2 * this.options.upstreamTimeoutSeconds
    return (this.options.leaseTtlSeconds + grace) * 1000
  }

  async start() {
    const state = await this.store.load()
    this.owner = (await this.backend.identity()).email
    this.state = state
    for (const lease of this.state.leases) {
      if (!terminal.has(lease.state)) {
        lease.state = 'cleaning'
        lease.finishState = 'expired'
        lease.error = 'coordinator_restarted'
      }
    }
    await this.save()
    for (const lease of this.state.leases.filter(item => item.state === 'cleaning')) {
      await this.cleanup(lease)
    }
    this.initialized = true
  }

  setProjectLimits(limits: ReadonlyMap<string, number>) {
    this.projectLimits = new Map(limits)
  }

  requestProject(id: string) {
    return this.request(id).projectId || 'legacy'
  }

  leaseProject(id: string) {
    return this.lease(id).projectId || 'legacy'
  }

  status(projectId?: string) {
    const count = (items: {state: string}[]) => Object.fromEntries(
      [...new Set(items.map(item => item.state))].map(state => [state
        , items.filter(item => item.state === state).length]))
    const belongs = (item: {projectId?: string}) => !projectId ||
      (item.projectId || 'legacy') === projectId
    return {ready: this.ready, requests: count(this.state.requests.filter(belongs))
    , leases: count(this.state.leases.filter(belongs))
    , lastError: this.schedulingError}
  }

  private lease(id: string) {
    const lease = this.state.leases.find(item => item.id === id)
    if (!lease) {
      throw new CoordinatorError(404, 'lease_not_found', 'Lease not found')
    }
    return lease
  }

  private request(id: string) {
    const request = this.state.requests.find(item => item.id === id)
    if (!request) {
      throw new CoordinatorError(404, 'request_not_found', 'Request not found')
    }
    return request
  }

  requestView(id: string) {
    const request = this.request(id)
    return {id: request.id, projectId: request.projectId || 'legacy'
    , runId: request.input.runId, state: request.state
    , createdAt: new Date(request.createdAt).toISOString()
    , ...(request.leaseId ? {leaseId: request.leaseId} : {})
    , ...(request.error ? {error: request.error} : {})}
  }

  leaseView(id: string) {
    const lease = this.lease(id)
    const device = lease.device
    const path = `/api/v1/leases/${lease.id}/webdriver`
    const connection = {type: 'webdriver' as const, path, capabilities: lease.capabilities}
    return {id: lease.id, projectId: lease.projectId || 'legacy'
    , requestId: lease.requestId, runId: lease.runId, runner: 'appium' as const, state: lease.state
    , connection
    , device: {serial: device.serial, model: device.model, platform: device.platform
      , provider: device.provider, version: device.version}
    , expiresAt: new Date(lease.expiresAt).toISOString()
    , deadlineAt: new Date(lease.deadlineAt).toISOString()
    , heartbeatIntervalSeconds: this.options.heartbeatIntervalSeconds
    , capabilities: lease.capabilities
    , webdriverUrl: endpoint(this.options.publicUrl) + path
    , ...(lease.sessionId ? {sessionId: lease.sessionId} : {})
    , ...(lease.error ? {error: lease.error} : {})
    , ...(lease.captureReconciliation ? {captureReconciliation: {...lease.captureReconciliation
      , at: new Date(lease.captureReconciliation.at).toISOString()}} : {})
    , ...(lease.forcedRelease ? {forcedRelease: {...lease.forcedRelease
      , at: new Date(lease.forcedRelease.at).toISOString()}} : {})}
  }

  leasesView(projectId?: string) {
    return this.state.leases.filter(lease => !projectId ||
      (lease.projectId || 'legacy') === projectId).map(lease => this.leaseView(lease.id))
  }

  private async pruneHistory() {
    const cutoff = this.now() - requestRetentionMs
    const heldRequests = new Set(this.state.leases.filter(lease => this.held(lease))
      .map(lease => lease.requestId))
    const expired = new Set(this.state.requests.filter(request =>
      request.createdAt <= cutoff && request.state !== 'queued' && !heldRequests.has(request.id))
      .map(request => request.id))
    if (!expired.size) {
      return
    }
    this.state.requests = this.state.requests.filter(request => !expired.has(request.id))
    this.state.leases = this.state.leases.filter(lease => {
      if (expired.has(lease.requestId)) {
        this.renewed.delete(lease.id)
        return false
      }
      return true
    })
    await this.save()
  }

  submit(input: AllocationInput, key: string, projectId = 'legacy') {
    return this.exclusive(async() => {
      this.assertReady()
      if (projectId !== 'legacy' && !this.projectLimits.has(projectId)) {
        throw new CoordinatorError(403, 'project_disabled', 'Project is not enabled')
      }
      await this.pruneHistory()
      const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex')
      const existing = this.state.requests.find(request => request.key === key &&
        (request.projectId || 'legacy') === projectId)
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new CoordinatorError(409, 'idempotency_conflict',
            'Idempotency-Key was already used for a different request')
        }
        return this.requestView(existing.id)
      }
      if (this.state.requests.filter(request => (request.projectId || 'legacy') === projectId)
        .length >= projectRequestLimit) {
        throw new CoordinatorError(429, 'queue_limit', 'Project request history limit reached')
      }
      const request: AllocationRequest = {
        id: randomUUID(), projectId, key, fingerprint, input, state: 'queued', createdAt: this.now()
      , queueDeadlineAt: this.now() + input.queueTimeoutSeconds * 1000
      }
      this.state.requests.push(request)
      await this.save()
      return this.requestView(request.id)
    })
  }

  cancel(id: string) {
    return this.exclusive(async() => {
      this.assertReady()
      const request = this.request(id)
      if (!requestTerminal.has(request.state)) {
        request.state = 'cancelled'
        await this.save()
        if (request.leaseId) {
          await this.beginCleanup(this.lease(request.leaseId), 'released')
        }
      }
      return this.requestView(id)
    })
  }

  async renew(id: string) {
    const lease = await this.exclusive(async() => {
      this.assertReady()
      const current = this.lease(id)
      this.assertActive(current)
      return current
    })
    await this.refreshOwnership(lease)
    return this.exclusive(async() => {
      // IO must not hold the state queue; cancellation/expiry may have won while it ran.
      this.assertActive(lease)
      lease.expiresAt = Math.min(lease.deadlineAt,
        this.now() + this.options.leaseTtlSeconds * 1000)
      await this.save()
      return this.leaseView(id)
    })
  }

  private async refreshOwnership(lease: Lease) {
    try {
      await this.backend.renew(lease.device.serial, lease.id, this.stfTimeoutMs)
    }
    catch {
      await this.exclusive(async() => {
        if (lease.state === 'active') {
          await this.beginCleanup(lease, 'expired', 'ownership_lost')
        }
      })
      throw new CoordinatorError(409, 'ownership_lost', 'STF lease renewal failed')
    }
    this.renewed.set(lease.id, this.now())
  }

  release(id: string) {
    return this.exclusive(async() => {
      this.assertReady()
      await this.beginCleanup(this.lease(id), 'released')
      return this.leaseView(id)
    })
  }

  async recover(id: string, input?: CaptureReconciliationInput | ForcedReleaseInput) {
    if (input !== undefined) {
      return input && 'deviceChecked' in input ? this.forceRelease(id, input) :
        this.reconcileUnowned(id, input)
    }
    const lease = await this.exclusive(async() => {
      this.assertReady()
      const current = this.lease(id)
      if (this.reconciliations.has(id)) {
        throw new CoordinatorError(409, 'recovery_in_progress', 'Lease reconciliation is running')
      }
      if (current.state !== 'quarantined') {
        throw new CoordinatorError(409, 'not_quarantined', 'Lease is not quarantined')
      }
      current.state = 'cleaning'
      await this.save()
      return current
    })
    await this.cleanup(lease)
    return this.leaseView(id)
  }

  private forceRelease(id: string, input: ForcedReleaseInput) {
    if (this.reconciliations.has(id)) {
      throw new CoordinatorError(409, 'recovery_in_progress', 'Lease reconciliation is running')
    }
    // Registered like a reconciliation, so no other recovery of the lease can interleave.
    const operation = this.releaseUnresolvedSession(id, input).finally(() => {
      this.reconciliations.delete(id)
    })
    this.reconciliations.set(id, {fingerprint: 'forced release', operation})
    return operation
  }

  private assertForcedRelease(lease: Lease, serial: string) {
    this.assertReady()
    if (lease.state !== 'quarantined') {
      throw new CoordinatorError(409, 'not_quarantined', 'Lease is not quarantined')
    }
    if (lease.device.serial !== serial || !(lease.creatingSession || lease.commandInFlight) ||
        lease.sessionId || lease.captureUncertain ||
        this.allocations.has(lease.id) || this.commands.has(lease.id) ||
        this.cleanups.has(lease.id)) {
      throw new CoordinatorError(409, 'forced_release_unavailable',
        'Only an idle lease with an unresolved session creation can be released by force')
    }
  }

  /**
   * Releases a lease whose session creation has an unknown outcome while Grid lists no session
   * to end. The driver may still run one that Grid never saw, so the operator has to check the
   * device first.
   */
  private async releaseUnresolvedSession(id: string, input: ForcedReleaseInput) {
    const lease = await this.exclusive(async() => {
      const current = this.lease(id)
      this.assertForcedRelease(current, input.serial)
      return current
    })
    if (!await this.gridListsNoDeviceSession(lease, false)) {
      throw new CoordinatorError(409, 'device_busy',
        'Grid may hold a session for the device or shows no idle slot for it')
    }
    await this.exclusive(async() => {
      this.assertForcedRelease(lease, input.serial)
      const {deviceChecked, reason, actor, projectId} = input
      const candidate: Lease = {...lease, state: 'cleaning', forcedRelease: {at: this.now()
        , previousError: lease.error || 'cleanup_unconfirmed'
        , deviceChecked, reason, actor, projectId}}
      delete candidate.creatingSession
      delete candidate.commandInFlight
      // Keep the quarantine until the operator's statement is durable.
      await this.save({...this.state, leases: this.state.leases.map(item =>
        item === lease ? candidate : item)})
      Object.assign(lease, candidate)
      delete lease.creatingSession
      delete lease.commandInFlight
    })
    log.warn('Operator forced the release of lease %s on device %s for project %s: %s', id
      , lease.device.serial, lease.projectId || 'legacy', input.reason)
    await this.cleanup(lease)
    return this.leaseView(id)
  }

  private reconcileUnowned(id: string, input: CaptureReconciliationInput) {
    if (!input || typeof input.serial !== 'string' ||
        !/^[A-Za-z0-9._:-]{1,256}$/.test(input.serial) ||
        input.captureTransportRetired !== true || typeof input.reason !== 'string' ||
        !input.reason.trim() || input.reason.length > 1024 || input.actor !== 'operator' ||
        typeof input.projectId !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(input.projectId)) {
      throw new CoordinatorError(400, 'invalid_reconciliation',
        'Expected the exact serial, operator identity and transport retirement acknowledgment')
    }
    const confirmed = {...input, reason: input.reason.trim()}
    const fingerprint = JSON.stringify([confirmed.serial, confirmed.reason
      , confirmed.actor, confirmed.projectId])
    const existing = this.reconciliations.get(id)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new CoordinatorError(409, 'recovery_in_progress', 'Lease reconciliation is running')
      }
      return existing.operation
    }
    const operation = this.reconcileCapture(id, confirmed)
    this.reconciliations.set(id, {fingerprint, operation})
    operation.finally(() => {
      if (this.reconciliations.get(id)?.operation === operation) {
        this.reconciliations.delete(id)
      }
    }).catch(() => {})
    return operation
  }

  private assertCaptureReconciliation(lease: Lease, serial: string) {
    this.assertReady()
    if (lease.state !== 'quarantined') {
      throw new CoordinatorError(409, 'not_quarantined', 'Lease is not quarantined')
    }
    if (lease.device.serial !== serial || lease.captureUncertain !== true ||
        lease.captureConfirmed === true ||
        lease.sessionId || lease.creatingSession || lease.commandInFlight ||
        this.allocations.has(lease.id) || this.commands.has(lease.id) ||
        this.cleanups.has(lease.id)) {
      throw new CoordinatorError(409, 'reconciliation_unavailable',
        'Only an idle uncertain Appium capture can be reconciled')
    }
    const settledAt = lease.createdAt + this.stfTimeoutMs +
      this.options.upstreamTimeoutSeconds * 1000
    if (this.now() < settledAt || this.now() < lease.expiresAt) {
      throw new CoordinatorError(409, 'capture_not_settled',
        'The original capture and its ownership timeout must finish first')
    }
  }

  private async captureReleased(lease: Lease) {
    const [devices, grid] = await Promise.all([this.backend.devices(), this.backend.grid()])
    const matches = Array.isArray(devices) ? devices.filter(device =>
      device?.serial === lease.device.serial) : []
    const device = matches.length === 1 ? matches[0]! : null
    if (!device || device.platform !== lease.device.platform ||
        device.provider !== lease.device.provider || device.present !== true ||
        device.ready !== true || device.status !== 3 || device.owner || device.using ||
        device.claimed || device.usage || device.automationLeaseId) {
      throw new CoordinatorError(409, 'device_busy', 'STF does not confirm the device is free')
    }
    const record = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
    const nodes = grid?.nodes
    if (grid?.ready !== true || !Array.isArray(nodes) || !nodes.length) {
      throw new CoordinatorError(409, 'grid_unavailable', 'Grid cleanup is not confirmed')
    }
    const nodeIds = new Set<string>(); const sessions = new Set<string>()
    const pool = this.pools.find(item => item.provider === device.provider)
    let available = false
    for (const node of nodes) {
      if (!record(node) || typeof node.id !== 'string' || !node.id.trim() ||
          nodeIds.has(node.id) || typeof node.availability !== 'string' ||
          !Array.isArray(node.slots)) {
        throw new CoordinatorError(409, 'grid_unavailable', 'Grid cleanup is not confirmed')
      }
      nodeIds.add(node.id)
      for (const slot of node.slots) {
        if (!record(slot) || !record(slot.stereotype)) {
          throw new CoordinatorError(409, 'grid_unavailable', 'Grid cleanup is not confirmed')
        }
        const stereotype = slot.stereotype
        if (slot.session !== null) {
          const session = slot.session
          if (!record(session) || typeof session.sessionId !== 'string' ||
              !session.sessionId.trim() || sessions.has(session.sessionId) ||
              !record(session.capabilities) ||
              typeof session.capabilities['appium:udid'] !== 'string' ||
              !session.capabilities['appium:udid'].trim()) {
            throw new CoordinatorError(409, 'grid_unavailable', 'Grid cleanup is not confirmed')
          }
          sessions.add(session.sessionId)
          if (session.capabilities['appium:udid'] === device.serial ||
              session.capabilities['stf:leaseId'] === lease.id ||
              stereotype['appium:udid'] === device.serial) {
            throw new CoordinatorError(409, 'device_busy', 'Grid still reports a device session')
          }
        }
        const platform = stereotype.platformName
        const route = device.platform === 'Android' ? pool && matchesAdbRoute(stereotype, pool) :
          stereotype['appium:udid'] === device.serial &&
          stereotype['appium:platformVersion'] === device.version
        if (node.availability === 'UP' && slot.session === null &&
            typeof platform === 'string' &&
            platform.toLowerCase() === device.platform.toLowerCase() && route) {
          available = true
        }
      }
    }
    if (!available) {
      throw new CoordinatorError(409, 'grid_unavailable', 'No idle Grid route for the device')
    }
  }

  private async reconcileCapture(id: string, input: CaptureReconciliationInput) {
    const serial = input.serial
    const result = await this.exclusive(async() => {
      this.assertReady()
      const current = this.lease(id)
      const audit = current.captureReconciliation
      if (terminal.has(current.state) && audit) {
        if (current.device.serial !== serial || audit.mode !== 'unowned-capture' ||
            audit.captureTransportRetired !== true || audit.reason !== input.reason ||
            audit.actor !== input.actor || audit.projectId !== input.projectId) {
          throw new CoordinatorError(409, 'reconciliation_unavailable',
            'The completed reconciliation does not match this acknowledgment')
        }
        return {kind: 'completed', value: this.leaseView(id)} as const
      }
      this.assertCaptureReconciliation(current, serial)
      return {kind: 'pending', value: current} as const
    })
    if (result.kind === 'completed') {
      return result.value
    }
    const lease = result.value
    // The operator acknowledges retiring the old capture transport. Age and free
    // upstream observations alone cannot prove that delayed commands are gone.
    // Keep the quarantine during bounded reads without blocking other devices.
    await this.captureReleased(lease)
    await this.captureReleased(lease)
    return this.exclusive(async() => {
      if (this.lease(id) !== lease) {
        throw new CoordinatorError(409, 'reconciliation_unavailable', 'Lease identity changed')
      }
      this.assertCaptureReconciliation(lease, serial)
      const candidate: Lease = {...lease, state: lease.finishState || 'released'
        , captureReconciliation: {at: this.now(), mode: 'unowned-capture'
          , previousError: lease.error || 'cleanup_unconfirmed'
          , captureTransportRetired: true, reason: input.reason
          , actor: input.actor, projectId: input.projectId}}
      delete candidate.captureUncertain
      delete candidate.error
      // Do not expose a free slot until its reconciliation is durable. Retain
      // other Lease object identities used by operations already in flight.
      const state: CoordinatorState = {...this.state, leases: this.state.leases.map(item =>
        item === lease ? candidate : item)}
      await this.save(state)
      Object.assign(lease, candidate)
      delete lease.captureUncertain
      delete lease.error
      return this.leaseView(id)
    })
  }

  private assertActive(lease: Lease) {
    this.assertReady()
    if (lease.state !== 'active' || lease.expiresAt <= this.now() ||
        lease.deadlineAt <= this.now()) {
      throw new CoordinatorError(409, 'lease_inactive', 'Lease is no longer active')
    }
  }

  private held(lease: Lease) {
    return !terminal.has(lease.state)
  }

  maintenanceView(id: string) {
    this.assertReady()
    const maintenance = this.state.maintenance.find(item => item.id === id)
    if (!maintenance) {
      throw new CoordinatorError(404, 'maintenance_not_found', 'Maintenance operation not found')
    }
    return {...maintenance, createdAt: new Date(maintenance.createdAt).toISOString()
      , state: this.state.leases.some(lease => this.held(lease) &&
        lease.device.serial === maintenance.serial) ? 'draining' as const : 'ready' as const}
  }

  async startMaintenance(serial: string, operationId: string) {
    const existing = () => {
      const maintenance = this.state.maintenance.find(item => item.id === operationId ||
        item.serial === serial)
      if (!maintenance) {
        return null
      }
      if (maintenance.id !== operationId || maintenance.serial !== serial) {
        throw new CoordinatorError(409, 'maintenance_conflict',
          'Device or operation already drained')
      }
      return this.maintenanceView(maintenance.id)
    }
    const current = await this.exclusive(async() => {
      this.assertReady()
      if (!validMaintenanceSerial(serial) || !validMaintenanceId(operationId)) {
        throw new CoordinatorError(400, 'invalid_maintenance',
          'Expected a serial and operation UUID')
      }
      return existing()
    })
    if (current) {
      return current
    }
    const devices = await this.backend.devices()
    return this.exclusive(async() => {
      this.assertReady()
      const concurrent = existing()
      if (concurrent) {
        return concurrent
      }
      const matching = devices.filter(device => device.serial === serial)
      if (matching.length !== 1) {
        throw new CoordinatorError(404, 'device_not_found', 'Device not found')
      }
      if (matching[0]!.platform !== 'iOS') {
        throw new CoordinatorError(400, 'unsupported_maintenance',
          'Maintenance requires an iOS device')
      }
      this.state.maintenance.push({id: operationId, serial, createdAt: this.now()})
      await this.save()
      return this.maintenanceView(operationId)
    })
  }

  async finishMaintenance(id: string) {
    const maintenance = await this.exclusive(async() => {
      this.assertReady()
      if (this.maintenanceView(id).state !== 'ready') {
        throw new CoordinatorError(409, 'device_busy', 'Device still has coordinator leases')
      }
      return this.state.maintenance.find(item => item.id === id)!
    })
    // Keep the durable drain while external checks run without delaying other leases.
    const [devices, grid] = await Promise.all([this.backend.devices(), this.backend.grid()])
    return this.exclusive(async() => {
      this.assertReady()
      if (!this.state.maintenance.includes(maintenance)) {
        throw new CoordinatorError(409, 'maintenance_conflict',
          'Maintenance operation changed during verification')
      }
      if (this.maintenanceView(id).state !== 'ready') {
        throw new CoordinatorError(409, 'device_busy', 'Device still has coordinator leases')
      }
      const matches = devices.filter(device => device.serial === maintenance.serial)
      const device = matches.length === 1 ? matches[0]! : null
      const free = device && device.platform === 'iOS' && device.present && device.ready &&
        device.status === 3 && !device.owner && !device.using && !device.claimed && !device.usage &&
        !device.automationLeaseId
      if (!free || !wdaProfileCovers(device!.ios?.wda, this.now(),
        this.options.maxDurationSeconds)) {
        throw new CoordinatorError(409, 'device_not_ready',
          'Device must be free and have a fresh signing profile covering the duration limit')
      }
      const idle = grid?.ready === true && Array.isArray(grid.nodes) &&
        grid.nodes.some(node => node && node.availability === 'UP' &&
          Array.isArray(node.slots) && node.slots.some(slot =>
            slot.stereotype?.['appium:udid'] === maintenance.serial &&
            slot.stereotype?.['appium:platformVersion'] === device!.version)) &&
        grid.nodes.every(node => node && typeof node === 'object' &&
          Array.isArray(node.slots) && node.slots.every(slot => {
            if (!slot || !slot.stereotype || typeof slot.stereotype !== 'object') {
              return false
            }
            if (slot.session === null) {
              return true
            }
            const capabilities = slot.session?.capabilities
            return capabilities && typeof capabilities === 'object' &&
              !Array.isArray(capabilities) &&
              typeof capabilities['appium:udid'] === 'string' &&
              capabilities['appium:udid'] !== maintenance.serial &&
              slot.stereotype['appium:udid'] !== maintenance.serial
          }))
      if (!idle) {
        throw new CoordinatorError(409, 'device_busy', 'Grid session cleanup is not confirmed')
      }
      this.state.maintenance = this.state.maintenance.filter(item => item !== maintenance)
      await this.save()
      return {id, serial: maintenance.serial, state: 'completed' as const}
    })
  }

  private matches(device: FarmDevice, request: AllocationRequest) {
    const input = request.input
    return !this.state.maintenance.some(item => item.serial === device.serial) &&
      (input.platform !== 'iOS' || wdaProfileCovers(device.ios?.wda, this.now(),
        input.maxDurationSeconds)) &&
      device.present && device.ready && device.status === 3 && !device.owner && !device.using &&
      !device.claimed && !device.maintenance && device.platform === input.platform &&
      (!input.serial || input.serial === device.serial) &&
      (!input.model || input.model === device.model) &&
      (!input.provider || input.provider === device.provider) &&
      !this.state.leases.some(lease => lease.device.serial === device.serial &&
        (this.held(lease) || (lease.requestId === request.id && lease.state === 'released' &&
          lease.error === iosScreenWakeFailed)))
  }

  private connection(device: FarmDevice, grid: GridStatus): Record<string, unknown> | null {
    const pool = device.platform === 'Android' ?
      this.pools.find(item => item.provider === device.provider) : null
    if (device.platform === 'Android' && !pool?.systemPorts.length) {
      return null
    }
    if (pool && this.pools.some(other => other.host === pool.host &&
      other.port !== pool.port && other.systemPorts.length) && grid.nodes.some(node =>
      node.availability === 'UP' && node.slots.some(({stereotype}) =>
        String(stereotype.platformName).toLowerCase() === 'android' &&
        stereotype['appium:remoteAdbHost'] === pool.host &&
        typeof stereotype['appium:adbPort'] === 'undefined'))) {
      // Grid can route either ADB port to a legacy slot that advertises only the hostname.
      return null
    }
    const nodes = grid.nodes.filter(node => node.availability === 'UP' &&
      node.slots.some(slot => {
        const cap = slot.stereotype
        return String(cap.platformName).toLowerCase() === device.platform.toLowerCase() &&
          (pool ? matchesAdbRoute(cap, pool) :
            cap['appium:udid'] === device.serial &&
            cap['appium:platformVersion'] === device.version)
      }))
    const free = nodes.filter(node => node.slots.every(slot => !slot.session)).length
    const sessions = new Set(nodes.flatMap(node => node.slots)
      .flatMap(slot => slot.session ? [slot.session.sessionId] : []))
    const pending = this.state.leases.filter(lease => this.held(lease) &&
      lease.device.platform === device.platform &&
      (pool ? matchesAdbRoute(lease.capabilities, pool) :
        lease.device.serial === device.serial) &&
      (!lease.sessionId || !sessions.has(lease.sessionId))).length
    if (free <= pending) {
      return null
    }
    const result: Record<string, unknown> = {
      platformName: device.platform, 'appium:udid': device.serial
    , 'appium:automationName': device.platform === 'Android' ? 'UiAutomator2' : 'XCUITest'
    , 'appium:noReset': true, 'appium:newCommandTimeout': 120
    }
    if (!pool) {
      return {...result, 'appium:platformVersion': device.version, 'appium:autoLaunch': false
      , 'appium:skipLogCapture': true, 'appium:shouldTerminateApp': false}
    }
    const unavailable = new Set(this.state.leases.filter(lease => this.held(lease) &&
      lease.capabilities['appium:remoteAdbHost'] === pool.host)
      .map(lease => lease.capabilities['appium:systemPort']))
    for (const slot of grid.nodes.flatMap(node => node.slots)) {
      if (slot.session?.capabilities['appium:remoteAdbHost'] === pool.host) {
        unavailable.add(slot.session.capabilities['appium:systemPort'])
      }
    }
    const port = pool.systemPorts.find(value => !unavailable.has(value))
    return port === undefined ? null : {...result, 'appium:remoteAdbHost': pool.host
    , 'appium:adbPort': pool.port, 'appium:systemPort': port, 'appium:suppressKillServer': true}
  }

  tick(): Promise<void> {
    if (!this.ticking) {
      this.ticking = this.schedule().finally(() => {
        this.ticking = null
      })
    }
    return this.ticking
  }

  private async schedule() {
    const queued = (request: AllocationRequest) => request.state === 'queued'
    const maintenance = await this.exclusive(async() => {
      if (!this.ready) {
        return null
      }
      const cleaning: Lease[] = []
      const refreshing: Lease[] = []
      for (const lease of this.state.leases.filter(item => this.held(item))) {
        if (lease.state === 'active' &&
            (lease.expiresAt <= this.now() || lease.deadlineAt <= this.now())) {
          await this.beginCleanup(lease, 'expired', 'heartbeat_expired')
        }
        if (lease.state === 'cleaning') {
          cleaning.push(lease)
        }
        if (this.held(lease) && lease.state !== 'allocating' &&
            this.now() - (this.renewed.get(lease.id) || 0) >=
            this.options.heartbeatIntervalSeconds * 1000) {
          refreshing.push(lease)
        }
      }
      for (const request of this.state.requests.filter(queued)) {
        if (request.queueDeadlineAt <= this.now()) {
          request.state = 'expired'
          request.error = 'queue_timeout'
          if (request.leaseId) {
            await this.beginCleanup(this.lease(request.leaseId), 'expired', 'queue_timeout')
          }
          await this.save()
        }
      }
      await this.pruneHistory()
      return {cleaning, refreshing}
    })
    if (!maintenance) {
      return
    }
    // Slow recovery or one unavailable phone must not block another worker's heartbeat.
    await Promise.all([
      ...maintenance.cleaning.map(lease => this.cleanup(lease))
    , ...maintenance.refreshing.map(lease => this.refreshOwnership(lease).catch(() => {}))
    ])
    const needed = await this.exclusive(async() => this.ready &&
      this.state.requests.some(queued) &&
      this.state.leases.filter(lease => this.held(lease)).length < this.options.maxParallel)
    if (!needed) {
      return
    }
    let devices: FarmDevice[], grid: GridStatus
    try {
      devices = await this.backend.devices()
    }
    catch {
      this.schedulingError = 'Farm inventory is temporarily unavailable'
      return
    }
    try {
      grid = await this.backend.grid()
    }
    catch {
      this.schedulingError = 'Appium Grid is temporarily unavailable'
      return
    }
    const allocations = await this.exclusive(async() => {
      if (!this.ready) {
        return []
      }
      this.schedulingError = null
      const reserved: {lease: Lease, request: AllocationRequest}[] = []
      for (const request of this.state.requests.filter(queued)) {
        if (request.queueDeadlineAt <= this.now()) {
          request.state = 'expired'
          request.error = 'queue_timeout'
          await this.save()
          continue
        }
        if (this.state.leases.filter(lease => this.held(lease)).length >=
            this.options.maxParallel) {
          break
        }
        const projectId = request.projectId || 'legacy'
        if (projectId !== 'legacy' && !this.projectLimits.has(projectId)) {
          request.state = 'failed'
          request.error = 'project_disabled'
          await this.save()
          continue
        }
        const projectLimit = this.projectLimits.get(projectId) || this.options.maxParallel
        if (this.state.leases.filter(lease => this.held(lease) &&
            (lease.projectId || 'legacy') === projectId).length >= projectLimit) {
          continue
        }
        for (const device of [...devices].sort((a, b) => a.serial.localeCompare(b.serial))) {
          if (!this.matches(device, request)) {
            continue
          }
          const capabilities = this.connection(device, grid)
          if (!capabilities) {
            continue
          }
          const time = this.now()
          const lease: Lease = {
            id: randomUUID(), projectId, requestId: request.id, runId: request.input.runId
          , runner: 'appium', state: 'allocating'
          , device: structuredClone(device), capabilities
          , createdAt: time, expiresAt: time + this.options.leaseTtlSeconds * 1000
          , deadlineAt: time + request.input.maxDurationSeconds * 1000
          , captureUncertain: true
          }
          lease.expiresAt = Math.min(lease.expiresAt, lease.deadlineAt)
          request.leaseId = lease.id
          this.state.leases.push(lease)
          await this.save()
          reserved.push({lease, request})
          break
        }
      }
      return reserved
    })
    await Promise.all(allocations.map(({lease, request}) => {
      const operation = this.allocate(lease, request)
      this.allocations.set(lease.id, operation)
      return operation.finally(async() => {
        this.allocations.delete(lease.id)
        if (lease.state === 'cleaning') {
          await this.cleanup(lease)
        }
      })
    }))
  }

  private async allocate(lease: Lease, request: AllocationRequest) {
    try {
      await this.backend.capture(lease.device.serial, lease.id, this.stfTimeoutMs,
        lease.device.platform)
      const continuing = await this.exclusive(async() => {
        lease.captureConfirmed = true
        delete lease.captureUncertain
        if (!this.ready || lease.state !== 'allocating' || request.state !== 'queued' ||
            request.queueDeadlineAt <= this.now() || lease.deadlineAt <= this.now()) {
          if (request.state === 'queued') {
            request.state = 'expired'
          }
          await this.beginCleanup(lease, 'released', 'allocation_cancelled')
          return false
        }
        await this.save()
        return true
      })
      if (!continuing) {
        return
      }
      await this.backend.renew(lease.device.serial, lease.id, this.stfTimeoutMs)
      await this.exclusive(async() => {
        // A cancellation/stop during capture must never be overwritten by the late result.
        if (!this.ready || lease.state !== 'allocating' || request.state !== 'queued' ||
            request.queueDeadlineAt <= this.now() || lease.deadlineAt <= this.now()) {
          if (request.state === 'queued') {
            request.state = 'expired'
          }
          await this.beginCleanup(lease, 'released', 'allocation_cancelled')
          return
        }
        lease.state = 'active'
        lease.expiresAt = Math.min(lease.deadlineAt,
          this.now() + this.options.leaseTtlSeconds * 1000)
        request.state = 'allocated'
        delete request.error
        this.renewed.set(lease.id, this.now())
        await this.save()
      })
    }
    catch (error) {
      await this.exclusive(async() => {
        if (!lease.captureConfirmed && error instanceof BackendError &&
            [403, 409].includes(error.status)) {
          lease.state = 'released'
          delete lease.captureUncertain
          const wakeRefused = error instanceof IosScreenWakeError
          if (wakeRefused) {
            // Remember the rejected device for this request, including across restarts.
            lease.error = iosScreenWakeFailed
          }
          if (request.state === 'queued') {
            if (wakeRefused && request.input.serial) {
              request.state = 'failed'
              request.error = iosScreenWakeFailed
            }
            else {
              delete request.leaseId
            }
          }
        }
        else {
          if (request.state === 'queued') {
            request.state = 'failed'
            request.error = 'allocation_failed'
          }
          await this.beginCleanup(lease, 'released', 'allocation_failed')
        }
        await this.save()
      })
    }
  }

  /** Call while holding the state queue, then perform upstream cleanup outside it. */
  private async beginCleanup(lease: Lease, finish: 'released' | 'expired', error?: string) {
    if (terminal.has(lease.state)) {
      return
    }
    lease.state = 'cleaning'
    lease.finishState ||= finish
    if (error) {
      lease.error = error
    }
    await this.save()
  }

  private cleanup(lease: Lease): Promise<void> {
    const existing = this.cleanups.get(lease.id)
    if (existing) {
      return existing
    }
    const operation = this.cleanLease(lease)
    this.cleanups.set(lease.id, operation)
    operation.finally(() => {
      if (this.cleanups.get(lease.id) === operation) {
        this.cleanups.delete(lease.id)
      }
    }).catch(() => {})
    return operation
  }

  private async cleanLease(lease: Lease) {
    try {
      const pending = await this.exclusive(async() => terminal.has(lease.state) ||
        this.allocations.has(lease.id) || this.closingSessions.has(lease.id) ||
        (lease.creatingSession && this.commands.has(lease.id)))
      if (pending) {
        return
      }
      if (lease.creatingSession) {
        const sessions = await this.leaseSessions(lease)
        if (sessions.length !== 1) {
          throw new Error('Uncertain Appium session creation')
        }
        const {id, nodeId} = sessions[0]!
        await this.exclusive(async() => {
          lease.sessionId = id
          if (typeof nodeId === 'string' && nodeId.trim() && nodeId.length <= 256) {
            lease.appiumNodeId = nodeId
          }
          delete lease.creatingSession
          if (!this.commands.has(lease.id)) {
            delete lease.commandInFlight
          }
          await this.save()
        })
      }
      if (lease.forcedRelease) {
        // Grid may list the session after all, for example before a retried cleanup.
        for (const {id, nodeId} of await this.leaseSessions(lease)) {
          await this.endAppiumSession(id, nodeId)
        }
      }
      if (lease.sessionId) {
        await this.endAppiumSession(lease.sessionId, lease.appiumNodeId)
        const settled = await this.exclusive(async() => {
          // Preserve the SID until an accepted command settles; a late failure must
          // retain the identity needed to reconfirm termination on the next cleanup.
          if (lease.commandInFlight && this.commands.has(lease.id)) {
            return false
          }
          delete lease.sessionId
          delete lease.appiumNodeId
          delete lease.commandInFlight
          await this.save()
          return true
        })
        if (!settled) {
          return
        }
      }
      if (lease.commandInFlight) {
        if (this.commands.has(lease.id)) {
          return
        }
        throw new Error('Uncertain in-flight command')
      }
      const device = (await this.backend.devices())
        .find(item => item.serial === lease.device.serial)
      if (!device) {
        throw new Error('Device is unavailable during cleanup')
      }
      const owned = device.owner?.email === this.owner && device.automationLeaseId === lease.id
      if (owned) {
        await this.backend.release(device.serial, lease.id)
        const after = (await this.backend.devices()).find(item => item.serial === device.serial)
        if (!after || after.automationLeaseId === lease.id) {
          throw new Error('STF ownership release is not confirmed')
        }
      }
      else if (device.automationLeaseId === lease.id || device.owner) {
        throw new Error('Device ownership changed; refusing to release another lease')
      }
      else if (lease.captureUncertain) {
        throw new Error('Uncertain STF capture; requires operator recovery')
      }
      await this.exclusive(async() => {
        lease.state = lease.finishState || 'released'
        delete lease.error
        await this.save()
      })
    }
    catch {
      await this.exclusive(async() => {
        lease.state = 'quarantined'
        lease.error = 'cleanup_unconfirmed'
        await this.save()
      })
    }
  }

  /** The sessions that Grid lists with the lease's tag. */
  private async leaseSessions(lease: Lease) {
    const grid = await this.backend.grid({allowBusy: true})
    return grid.nodes.flatMap(node => node.slots.flatMap(slot =>
      slot.session && slot.session.capabilities['stf:leaseId'] === lease.id ?
        [{id: slot.session.sessionId, nodeId: node.id}] : []))
  }

  private async endAppiumSession(sessionId: string, nodeId?: string) {
    const response = await this.backend.webdriver('DELETE',
      '/session/' + encodeURIComponent(sessionId))
    const unknown = response.status === 404
    if (response.status >= 300 && (!unknown || !nodeId)) {
      throw new Error('Appium session cleanup failed')
    }
    await this.confirmAppiumSessionEnded(sessionId, unknown ? nodeId : undefined)
  }

  /**
   * Ends the lease's session if Appium dropped it, for example after newCommandTimeout, and
   * returns whether that is confirmed. Grid keeps the slot of such a session until a DELETE.
   * An unknown session may only mean that Grid lost the route, so without a confirmation
   * from its node the session stays bound to its active lease.
   */
  private async endDroppedSession(lease: Lease) {
    const {sessionId, appiumNodeId} = lease
    if (!sessionId || !appiumNodeId) {
      return false
    }
    const fenced = await this.exclusive(async() => {
      // Cleanup of a lease that is no longer active ends the session itself.
      if (lease.state !== 'active') {
        return false
      }
      this.closingSessions.add(lease.id)
      return true
    })
    if (!fenced) {
      return false
    }
    try {
      // Appium answers this route itself in every context, so the reply is about its session.
      const probe = await this.backend.webdriver('GET',
        '/session/' + encodeURIComponent(sessionId) + '/context')
      if (!unknownSession(probe)) {
        return false
      }
      await this.endAppiumSession(sessionId, appiumNodeId)
      return true
    }
    catch {
      return false
    }
  }

  private async confirmAppiumSessionEnded(sessionId: string, expectedNodeId?: string) {
    // Grid updates the Distributor's slot after the relay acknowledges the DELETE.
    for (const delay of [0, 50, 100, 200, 400, 800]) {
      await wait(delay)
      const grid = await this.backend.grid({allowBusy: true})
      const stillActive = grid.nodes.some(node => node.slots.some(slot =>
        slot.session?.sessionId === sessionId))
      // A Router 404 may only mean the Session Map lost its route. The original
      // Node must independently report its slots before absence proves cleanup.
      const matching = expectedNodeId ? grid.nodes.filter(node => node.id === expectedNodeId) : []
      const node = matching.length === 1 ? matching[0] : null
      const visible = node?.availability === 'UP' && node.slots.length > 0 &&
        node.slots.every(slot => slot.session === null ||
          typeof slot.session?.sessionId === 'string' && !!slot.session.sessionId.trim())
      if (!stillActive && (!expectedNodeId || visible)) {
        return
      }
    }
    throw new Error('Grid still reports the Appium session')
  }

  /**
   * True only when Grid lists no session for the device or the lease while it sees the
   * device's route: every node with a slot for the device is UP, and there is at least one.
   * Like allocation, a session counts when it is tagged with the lease, names the device's
   * UDID, or holds a slot for that UDID, which covers a slot Grid reserved while creating.
   * A reserved slot that names no UDID may be for any device on its route. Unless the
   * creation is known to be over, such a slot counts too, and the route needs an idle slot.
   */
  private async gridListsNoDeviceSession(lease: Lease, creationOver = true) {
    const record = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
    const {device} = lease
    const pool = device.platform === 'Android' ?
      this.pools.find(item => item.provider === device.provider) : null
    const routes = (stereotype: Record<string, unknown>) =>
      typeof stereotype.platformName === 'string' &&
      stereotype.platformName.toLowerCase() === device.platform.toLowerCase() &&
      (pool ? matchesAdbRoute(stereotype, pool) : device.platform !== 'Android' &&
        stereotype['appium:udid'] === device.serial &&
        stereotype['appium:platformVersion'] === device.version)
    try {
      const grid = await this.backend.grid({allowBusy: true})
      let visible = false
      for (const node of grid.nodes) {
        if (!record(node) || !Array.isArray(node.slots) ||
            !node.slots.every(slot => record(slot) && record(slot.stereotype) &&
              (slot.session === null ||
                record(slot.session) && record(slot.session.capabilities)))) {
          return false
        }
        if (node.slots.some(slot => slot.session !== null &&
            (slot.session.capabilities['stf:leaseId'] === lease.id ||
              slot.session.capabilities['appium:udid'] === device.serial ||
              slot.stereotype['appium:udid'] === device.serial))) {
          return false
        }
        if (node.slots.some(slot => routes(slot.stereotype))) {
          if (node.availability !== 'UP' || !creationOver && node.slots.some(slot =>
            routes(slot.stereotype) && slot.session !== null &&
              typeof slot.session.capabilities['appium:udid'] !== 'string')) {
            return false
          }
          visible ||= creationOver ||
            node.slots.some(slot => routes(slot.stereotype) && slot.session === null)
        }
      }
      return visible
    }
    catch {
      return false
    }
  }

  private createCapabilities(lease: Lease, body: unknown): unknown {
    const input = body as {capabilities?: {
      alwaysMatch?: Record<string, unknown>, firstMatch?: Record<string, unknown>[]
    }}
    const record = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
    const capabilities = input?.capabilities
    if (!record(input) || !record(capabilities) ||
        (capabilities.alwaysMatch !== undefined && !record(capabilities.alwaysMatch)) ||
        (capabilities.firstMatch !== undefined && (!Array.isArray(capabilities.firstMatch) ||
          capabilities.firstMatch.length !== 1 || !record(capabilities.firstMatch[0]))) ||
        (body as Record<string, unknown>).desiredCapabilities) {
      throw new CoordinatorError(400, 'invalid_capabilities', 'Expected one W3C capability set')
    }
    const supplied = {...capabilities.alwaysMatch
      , ...(capabilities.firstMatch || [{}])[0]}
    const protectedKeys = new Set(['platformName', 'appium:udid', 'appium:systemPort'
      , 'appium:remoteAdbHost', 'appium:adbPort', 'appium:automationName', 'appium:platformVersion'
      , 'appium:suppressKillServer', 'suppressKillServer'
      , 'appium:webDriverAgentUrl', 'appium:derivedDataPath', 'appium:wdaLocalPort'
      , 'appium:newCommandTimeout', 'appium:autoLaunch', 'appium:shouldTerminateApp'
    , 'stf:leaseId'])
    const clientTypes: Record<string, string> = {
      browserName: 'string', acceptInsecureCerts: 'boolean', pageLoadStrategy: 'string'
    , timeouts: 'object', unhandledPromptBehavior: 'string', strictFileInteractability: 'boolean'
    , 'appium:appPackage': 'string', 'appium:appActivity': 'string'
    , 'appium:appWaitPackage': 'string', 'appium:appWaitActivity': 'string'
    , 'appium:appWaitDuration': 'number', 'appium:appWaitForLaunch': 'boolean'
    , 'appium:bundleId': 'string', 'appium:autoGrantPermissions': 'boolean'
    , 'appium:disableWindowAnimation': 'boolean', 'appium:language': 'string'
    , 'appium:locale': 'string', 'appium:skipDeviceInitialization': 'boolean'
    , 'appium:deviceName': 'string', 'appium:autoAcceptAlerts': 'boolean'
    , 'appium:autoDismissAlerts': 'boolean', 'appium:orientation': 'string'
    , 'appium:waitForIdleTimeout': 'number', 'appium:wdaEventloopIdleDelay': 'number'
    , 'appium:appLaunchStateTimeoutSec': 'number'
    }
    for (const [key, value] of Object.entries(supplied)) {
      if (protectedKeys.has(key) || Object.hasOwn(lease.capabilities, key)) {
        const matching = key === 'platformName' ?
          typeof value === 'string' &&
            String(lease.capabilities[key]).toLowerCase() === value.toLowerCase() :
          lease.capabilities[key] === value
        if (!matching) {
          throw new CoordinatorError(409, 'capability_conflict',
            'A requested capability conflicts with the allocated connection')
        }
        continue
      }
      const expected = Object.hasOwn(clientTypes, key) && clientTypes[key]
      const valid = expected && typeof value === expected &&
        (expected !== 'object' || record(value)) &&
        (typeof value !== 'number' || Number.isFinite(value) && value >= 0)
      const invalidOrientation = key === 'appium:orientation' && typeof value === 'string' &&
        !['PORTRAIT', 'LANDSCAPE'].includes(value.toUpperCase())
      const invalidLaunchTimeout = key === 'appium:appLaunchStateTimeoutSec' &&
        typeof value === 'number' && (value <= 0 || value >= 240)
      const invalidActivityTimeout = key === 'appium:appWaitDuration' &&
        typeof value === 'number' && !Number.isSafeInteger(value)
      if (!valid || invalidOrientation || invalidLaunchTimeout || invalidActivityTimeout) {
        throw new CoordinatorError(400, 'invalid_capabilities',
          'A requested capability is unsupported or has an invalid value')
      }
    }
    return {capabilities: {alwaysMatch: {...supplied, ...lease.capabilities
      , 'stf:leaseId': lease.id}, firstMatch: [{}]}}
  }

  async webdriver(id: string, method: string, route: string, body?: unknown) {
    const lease = this.lease(id)
    this.assertActive(lease)
    const parts = route.split('/').slice(1).map(part => decodeURIComponent(part))
    if (parts.some(part => part === '.' || part === '..' ||
        part.includes('%') || part.includes('/') || part.includes('\\') ||
        [...part].some(character => character.charCodeAt(0) <= 32))) {
      throw new CoordinatorError(400, 'invalid_webdriver_path', 'Invalid WebDriver path')
    }
    const create = route === '/session' && method === 'POST'
    if (!create && !route.startsWith('/session/')) {
      throw new CoordinatorError(404, 'webdriver_route', 'Unsupported WebDriver route')
    }
    const sessionExists = () => new CoordinatorError(409, 'session_exists',
      'Lease already has an Appium session')
    const closingSession = method === 'DELETE' && parts.length === 2 ? parts[1] : undefined
    const operation = async(): Promise<UpstreamResponse> => {
      let payload = body
      await this.exclusive(async() => {
        this.assertActive(lease)
        if (create) {
          if (lease.creatingSession || lease.sessionId && !lease.appiumNodeId) {
            throw sessionExists()
          }
          payload = this.createCapabilities(lease, body)
        }
        else {
          const session = decodeURIComponent(route.split('/')[2] || '')
          if (session !== lease.sessionId) {
            throw new CoordinatorError(404, 'session_not_found', 'Session does not belong to lease')
          }
        }
      })
      await this.refreshOwnership(lease)
      if (create && lease.sessionId && !await this.endDroppedSession(lease)) {
        this.assertActive(lease)
        throw sessionExists()
      }
      await this.exclusive(async() => {
        this.assertActive(lease)
        if (create) {
          delete lease.sessionId
          delete lease.appiumNodeId
          lease.creatingSession = true
        }
        lease.commandInFlight = true
        await this.save()
        if (closingSession) {
          this.closingSessions.add(lease.id)
        }
      })
      let response: UpstreamResponse
        , sessionId: string | undefined
        , appiumNodeId: string | undefined
      let sessionClosed = false
      let creationRejected = false
      try {
        response = await this.backend.webdriver(method, route, payload)
        creationRejected = create && (rejectedSessionCreation(response) ||
          driverRefusedSession(response) && await this.gridListsNoDeviceSession(lease))
        if (closingSession && response.status >= 200 && response.status < 300) {
          await this.confirmAppiumSessionEnded(closingSession)
          sessionClosed = true
        }
        else if (closingSession && response.status === 404 && lease.appiumNodeId) {
          sessionClosed = await this.confirmAppiumSessionEnded(closingSession, lease.appiumNodeId)
            .then(() => true, () => false)
        }
        else if (!create && !closingSession && unknownSession(response)) {
          sessionClosed = await this.endDroppedSession(lease)
        }
        if (create && response.status < 300) {
          try {
            const result = JSON.parse(response.body.toString()) as {
              value?: {sessionId?: string}, sessionId?: string
            }
            const candidate = result.value?.sessionId || result.sessionId
            if (typeof candidate === 'string' && candidate.trim()) {
              sessionId = candidate
            }
          }
          catch {
            // Preserve the creation marker so recovery cannot blindly reissue the phone.
          }
          if (sessionId) {
            appiumNodeId = await this.backend.grid({allowBusy: true}).then(grid => {
              const matching = grid.nodes.filter(node => node.slots.some(slot =>
                slot.session?.sessionId === sessionId))
              const id = matching.length === 1 ? matching[0]?.id : undefined
              return typeof id === 'string' && id.trim() && id.length <= 256 ? id : undefined
            }).catch(() => undefined)
          }
        }
      }
      catch {
        await this.exclusive(async() => {
          await this.beginCleanup(lease, 'expired', 'upstream_outcome_unknown')
          lease.state = 'quarantined'
          await this.save()
        })
        throw new CoordinatorError(502, 'upstream_unknown', 'Appium outcome is uncertain')
      }
      await this.exclusive(async() => {
        delete lease.commandInFlight
        if (create) {
          if (creationRejected) {
            delete lease.creatingSession
          }
          else if (!sessionId) {
            lease.state = 'quarantined'
            lease.error = 'uncertain_session_creation'
            await this.save()
            throw new CoordinatorError(502, 'upstream_unknown', 'Appium session is uncertain')
          }
          else {
            lease.sessionId = sessionId
            if (appiumNodeId) {
              lease.appiumNodeId = appiumNodeId
            }
            delete lease.creatingSession
          }
        }
        else if (sessionClosed) {
          delete lease.sessionId
          delete lease.appiumNodeId
        }
        await this.save()
        this.assertActive(lease)
      })
      return response
    }
    const previous = this.commands.get(id) || Promise.resolve()
    const result = previous.catch(() => {}).then(operation).finally(() => {
      this.closingSessions.delete(lease.id)
    })
    this.commands.set(id, result)
    try {
      return await result
    }
    finally {
      if (this.commands.get(id) === result) {
        this.commands.delete(id)
      }
    }
  }

  async stop() {
    this.stopping = true
    await this.exclusive(async() => {
      // Restart recovery uses the durable snapshot after a failed write.
      if (!this.healthy) {
        return
      }
      for (const lease of this.state.leases.filter(item => this.held(item))) {
        await this.beginCleanup(lease, 'expired', 'coordinator_stopped')
      }
    }).catch(error => {
      if (this.healthy) {
        throw error
      }
    })
    // Pending capture/commands cannot resurrect a lease after the stop marker.
    await Promise.allSettled([
      this.ticking
    , ...this.allocations.values(), ...this.commands.values(), ...this.cleanups.values()
    ])
    if (this.healthy) {
      await Promise.all(this.state.leases.filter(item => this.held(item))
        .map(lease => this.cleanup(lease)))
    }
  }
}
