export class WdaError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

interface WdaResponse {
  value: any
  sessionId?: string
}

export class WdaClient {
  sessionId: string | null = null
  readonly origin: string
  private timeout: number
  private healthTimeout: number

  constructor(origin: string, timeout = 10000, healthTimeout = 60000) {
    this.origin = origin
    this.timeout = timeout
    this.healthTimeout = healthTimeout
  }

  async request(
    method: string, path: string, body?: unknown, signal?: AbortSignal
  ): Promise<WdaResponse> {
    return this.requestWithSignal(method, path, body,
      AbortSignal.any([AbortSignal.timeout(this.timeout), ...(signal ? [signal] : [])]))
  }

  private async requestWithSignal(
    method: string, path: string, body: unknown, signal: AbortSignal
  ): Promise<WdaResponse> {
    const response = await fetch(this.origin + path, {
      method
    , signal
    , ...(typeof body === 'undefined' ? {} : {
        headers: {'Content-Type': 'application/json'}
      , body: JSON.stringify(body)
      })
    })
    const result = await response.json() as WdaResponse
    if (!response.ok || result.value?.error) {
      throw new WdaError(result.value?.message || 'WDA HTTP ' + response.status,
        result.value?.error || 'wda_error')
    }
    return result
  }

  async probeSession(signal?: AbortSignal): Promise<WdaResponse> {
    if (!this.sessionId) {
      throw new Error('WDA session is not ready')
    }
    const path = '/session/' + encodeURIComponent(this.sessionId)
    // Each health check may wait behind a different external XCTest command.
    const healthSignal = () => AbortSignal.any([
      AbortSignal.timeout(this.healthTimeout), ...(signal ? [signal] : [])
    ])
    await this.requestWithSignal('GET', path, undefined, healthSignal())
    return this.requestWithSignal('GET', path + '/wda/locked', undefined, healthSignal())
  }

  async open(signal?: AbortSignal): Promise<void> {
    const response = await this.request(
      'POST', '/session', {capabilities: {alwaysMatch: {}}}, signal
    )
    this.sessionId = response.sessionId || response.value?.sessionId
    if (typeof this.sessionId !== 'string' || !this.sessionId) {
      this.sessionId = null
      throw new Error('WDA did not return a session ID')
    }
  }

  async close(): Promise<void> {
    const session = this.sessionId
    this.sessionId = null
    if (session) {
      await this.request('DELETE', '/session/' + encodeURIComponent(session))
    }
  }

  call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<WdaResponse> {
    if (!this.sessionId) {
      throw new Error('WDA session is not ready')
    }
    return this.request(method, '/session/' + encodeURIComponent(this.sessionId) + path,
      body, signal)
  }

  tap(point: {x: number, y: number}, duration: number, signal?: AbortSignal): Promise<void> {
    return this.gesture(point, null, duration, signal)
  }

  // Points are fractions of the window, or of the screen frame if `frame` is set.
  async gesture(
    from: {x: number, y: number}, to: {x: number, y: number} | null
  , duration: number, signal?: AbortSignal, frame = false
  ): Promise<void> {
    const {value: size} = await this.call('GET', '/window/size', undefined, signal)
    if (!(size?.width > 0 && size?.height > 0)) {
      throw new Error('WDA did not return a valid window size')
    }
    const toWindow = frame && size.width > size.height ?
      await this.frameToWindow(signal) : (point: {x: number, y: number}) => point
    const position = (input: {x: number, y: number}) => {
      const point = toWindow(input)
      return {
        x: Math.round(point.x * (size.width - 1))
      , y: Math.round(point.y * (size.height - 1))
      }
    }
    await this.call('POST', '/actions', {actions: [{
      type: 'pointer'
    , id: 'finger'
    , parameters: {pointerType: 'touch'}
    , actions: [
        {type: 'pointerMove', duration: 0, origin: 'viewport', ...position(from)}
      , {type: 'pointerDown', button: 0}
      , to ? {type: 'pointerMove', duration, origin: 'viewport', ...position(to)} :
          {type: 'pause', duration}
      , {type: 'pointerUp', button: 0}
      ]
    }]}, signal)
  }

  // WDA's screen frames keep the portrait orientation of the panel while the
  // window turns with the app. Its /orientation reports LANDSCAPE for either
  // side, so tell them apart by the device rotation.
  private async frameToWindow(signal?: AbortSignal) {
    const {value: rotation} = await this.call('GET', '/rotation', undefined, signal)
    switch (rotation?.z) {
      case 90:
        return ({x, y}: {x: number, y: number}) => ({x: 1 - y, y: x})
      case 270:
        return ({x, y}: {x: number, y: number}) => ({x: y, y: 1 - x})
      default:
        throw new Error('WDA did not return a landscape rotation')
    }
  }
}
