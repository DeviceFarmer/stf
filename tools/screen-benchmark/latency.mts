// Chrome network emulation (CDP Network.emulateNetworkConditions) limits the
// throughput of WebSocket frames but adds no latency to them, only to HTTP.
// This adds the missing round trip in the page: half of it on every send and
// half on every received message, on every WebSocket (the screen socket and
// the Socket.IO one that carries input). Each socket keeps its own order.
//
// It is injected into the page with Function.prototype.toString, so it must
// not refer to anything outside its own body.
export function delayWebSockets(scope: any, oneWayMs: number): void {
  const Native = scope.WebSocket
  const replayed = new WeakSet<object>()

  function queue() {
    const items: [number, () => void][] = []
    let armed = false
    function run() {
      armed = false
      const now = scope.Date.now()
      while (items.length && items[0]![0] <= now) {
        items.shift()![1]()
      }
      arm()
    }
    function arm() {
      if (!armed && items.length) {
        armed = true
        scope.setTimeout(run, Math.max(0, items[0]![0] - scope.Date.now()))
      }
    }
    return (fn: () => void) => {
      items.push([scope.Date.now() + oneWayMs, fn])
      arm()
    }
  }

  scope.WebSocket = class extends Native {
    private later: (fn: () => void) => void
    constructor(...args: unknown[]) {
      super(...args)
      const later = this.later = queue()
      // Registered before any page listener or onmessage, so it runs first and
      // can hold the message back, then replay a copy that passes through.
      this.addEventListener('message', (e: MessageEvent) => {
        if (replayed.has(e)) {
          return
        }
        e.stopImmediatePropagation()
        const copy = new scope.MessageEvent('message', {data: e.data, origin: e.origin})
        replayed.add(copy)
        later(() => this.dispatchEvent(copy))
      })
    }

    send(data: unknown) {
      this.later(() => super.send(data))
    }
  }
}
