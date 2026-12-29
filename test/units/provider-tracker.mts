import EventEmitter, {once} from 'node:events'
import net from 'node:net'

import {expect} from 'chai'
import sinon from 'sinon'
import {Client} from '@devicefarmer/adbkit'

import adbutil from '../../lib/util/adbutil.js'
import trackDevices, {type DeviceTracker} from '../../lib/units/provider/tracker.js'

type Adb = Parameters<typeof trackDevices>[0]
type Connection = EventEmitter & {end: sinon.SinonSpy}

describe('Provider device tracker', function() {
  let clock: sinon.SinonFakeTimers, tracker: DeviceTracker, events: string[]
    // One for each attempt to connect
    , attempts: {accept(): Connection, refuse(message: string): void}[]

  beforeEach(function() {
    clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']})
    attempts = []
    events = []
    tracker = trackDevices({
      trackDevices: () => new Promise(function(resolve, reject) {
        attempts.push({
          accept() {
            const connection = Object.assign(new EventEmitter(), {end: sinon.spy()})
            resolve(connection as unknown as Awaited<ReturnType<Adb['trackDevices']>>)
            return connection
          }
        , refuse: message => reject(new Error(message))
        })
      })
    })
    ;(['add', 'change', 'remove'] as const).forEach(function(event) {
      tracker.on(event, device => events.push(`${event} ${device.id} ${device.type}`))
    })
    tracker.on('error', (err: Error) => events.push('error ' + err.message))
  })

  afterEach(function() {
    tracker.end()
    clock.restore()
  })

  // Answers the latest attempt with a list, as adbkit does for a new connection
  async function connect(devices: Record<string, string>) {
    const connection = attempts.at(-1)!.accept()
    await clock.tickAsync(0)
    for (const [id, type] of Object.entries(devices)) {
      connection.emit('add', {id, type})
    }
    connection.emit('changeSet')
    return connection
  }

  function takeEvents() {
    return events.splice(0)
  }

  // How long it takes until the next attempt, to 100 ms
  async function untilAttempt() {
    const count = attempts.length
    let waited = 0
    while (attempts.length === count && waited < 60000) {
      await clock.tickAsync(100)
      waited += 100
    }
    return waited
  }

  it('should report only what changed while there was no connection', async function() {
    const connection = await connect({same: 'device', gone: 'device', changed: 'device'})
    connection.emit('change', {id: 'same', type: 'offline'})
    expect(takeEvents()).to.eql(['add same device', 'add gone device', 'add changed device'
    , 'change same offline'])

    connection.emit('error', new Error('read ECONNRESET'))
    expect(await untilAttempt()).to.equal(500)
    const next = await connect({new: 'device', changed: 'unauthorized', same: 'offline'})
    expect(takeEvents()).to.eql(['add new device', 'change changed unauthorized'
    , 'remove gone device'])

    // Goes on as usual, without what the old connection may still say
    connection.emit('remove', {id: 'same', type: 'offline'})
    next.emit('change', {id: 'same', type: 'device'})
    next.emit('remove', {id: 'new', type: 'device'})
    next.emit('add', {id: 'new', type: 'device'})
    await clock.tickAsync(59999)
    expect(takeEvents()).to.eql(['change same device', 'remove new device', 'add new device'])
    expect(attempts).to.have.length(2)
  })

  it('should reconcile a silent tracker without interrupting unchanged devices', async function() {
    const old = await connect({same: 'device', gone: 'device', changed: 'offline'})
    takeEvents()
    // The old TCP socket still looks connected but no longer delivers USB events.
    await clock.tickAsync(60000)
    expect(attempts).to.have.length(2)
    const next = attempts[1]!.accept()
    await clock.tickAsync(0)
    next.emit('add', {id: 'same', type: 'device'})
    next.emit('add', {id: 'changed', type: 'device'})
    next.emit('add', {id: 'new', type: 'device'})
    expect(old.end.callCount).to.equal(0)
    expect(takeEvents()).to.eql([])
    next.emit('changeSet')
    expect(old.end.callCount).to.equal(1)
    old.emit('end')
    old.emit('remove', {id: 'same', type: 'device'})
    expect(takeEvents()).to.eql(['change changed device', 'add new device', 'remove gone device'])

    await clock.tickAsync(60000)
    await connect({same: 'device', changed: 'device', new: 'device'})
    expect(takeEvents()).to.eql([])
    await clock.tickAsync(60000)
    await connect({})
    expect(takeEvents()).to.eql(['remove same device', 'remove changed device'
    , 'remove new device'])
  })

  it('should keep tracking if a refresh fails, stalls or races a newer list', async function() {
    const old = await connect({a: 'device'})
    takeEvents()
    await clock.tickAsync(59000)
    old.emit('changeSet')
    await clock.tickAsync(59000)
    expect(attempts).to.have.length(1)
    await clock.tickAsync(1000)
    attempts[1]!.refuse('refused')
    await clock.tickAsync(60000)
    const stalled = attempts[2]!.accept()
    await clock.tickAsync(10000)
    expect(stalled.end.callCount).to.equal(1)
    await clock.tickAsync(60000)
    const late = attempts[3]!.accept()
    await clock.tickAsync(0)
    old.emit('add', {id: 'b', type: 'device'})
    old.emit('changeSet')
    late.emit('changeSet')
    expect(late.end.callCount).to.equal(1)
    expect(old.end.callCount).to.equal(0)
    expect(takeEvents()).to.eql(['add b device'])
  })

  it('should cancel a refresh on disconnect and on shutdown', async function() {
    const old = await connect({a: 'device'})
    await clock.tickAsync(60000)
    old.emit('end')
    const late = attempts[1]!.accept()
    await clock.tickAsync(500)
    expect(late.end.callCount).to.equal(1)
    expect(attempts).to.have.length(3)
    const current = await connect({a: 'device'})
    await clock.tickAsync(60000)
    const pending = attempts[3]!.accept()
    await clock.tickAsync(0)
    tracker.end()
    expect(current.end.callCount).to.equal(1)
    expect(pending.end.callCount).to.equal(1)
    expect(clock.countTimers()).to.equal(0)
    expect(takeEvents()).to.eql(['add a device'])
  })

  it('should connect once again when a connection reports both an error and its end',
    async function() {
      const connection = await connect({})
      connection.emit('error', new Error('Connection closed'))
      connection.emit('end')
      await clock.tickAsync(500)
      expect(attempts).to.have.length(2)
      await connect({})
      await clock.tickAsync(59999)
      expect(attempts).to.have.length(2)
    }
  )

  it('should wait longer after each failure, until a connection lasts', async function() {
    (await connect({})).emit('end')
    const waits = [await untilAttempt()]
    for (let i = 0; i < 5; i++) {
      // Even if it gets a list each time
      (await connect({})).emit('end')
      waits.push(await untilAttempt())
    }
    expect(waits).to.eql([500, 1000, 2000, 4000, 5000, 5000])

    const connection = await connect({})
    await clock.tickAsync(6000)
    connection.emit('end')
    expect(await untilAttempt()).to.equal(500)
    expect(takeEvents()).to.eql([])
  })

  it('should reset the retry delay when refreshing a stable connection', async function() {
    // Reach the maximum delay through several short-lived connections.
    for (const wait of [500, 1000, 2000, 4000]) {
      (await connect({a: 'device'})).emit('end')
      expect(await untilAttempt()).to.equal(wait)
    }
    await connect({a: 'device'})
    await clock.tickAsync(60000)
    const refreshed = await connect({a: 'device'})
    refreshed.emit('end')
    // Two retries at the old maximum delay would remove the device after ten seconds.
    expect(await untilAttempt()).to.equal(500)
    attempts.at(-1)!.refuse('refused')
    expect(await untilAttempt()).to.equal(1000)
    await connect({a: 'device'})
    expect(takeEvents()).to.eql(['add a device'])
  })

  it('should give up on an attempt that gets no answer', async function() {
    (await connect({a: 'device'})).emit('end')
    await clock.tickAsync(500)
    takeEvents()

    // The first gets no connection in time, the second no list
    await clock.tickAsync(11000)
    expect(attempts).to.have.length(3)
    const late = attempts[1]!.accept()
    const silent = attempts[2]!.accept()
    await clock.tickAsync(0)
    expect(late.end.callCount).to.equal(1)
    expect(silent.end.callCount).to.equal(0)
    late.emit('add', {id: 'late', type: 'device'})
    late.emit('changeSet')
    await clock.tickAsync(12000)
    expect(silent.end.callCount).to.equal(1)
    expect(attempts).to.have.length(4)
    expect(takeEvents()).to.eql(['remove a device'])
  })

  it('should remove all devices when the ADB server stays away, and find them again',
    async function() {
      (await connect({a: 'device', b: 'offline'})).emit('end')
      takeEvents()
      while (events.length === 0) {
        await untilAttempt()
        attempts.at(-1)!.refuse('connect ECONNREFUSED')
        await clock.tickAsync(0)
      }
      expect(takeEvents()).to.eql(['remove a device', 'remove b offline'])
      await untilAttempt()
      await connect({a: 'device'})
      await clock.tickAsync(600000)
      expect(takeEvents()).to.eql(['add a device'])
    }
  )

  it('should fail once the ADB server was away for two minutes', async function() {
    (await connect({})).emit('end')
    const start = Date.now()
    while (events.length === 0) {
      await clock.tickAsync(100)
      attempts.at(-1)!.refuse('connect ECONNREFUSED')
    }
    expect(Date.now() - start).to.equal(120000)
    expect(takeEvents()).to.eql(['error No connection to the ADB server for 120 seconds: ' +
      'connect ECONNREFUSED'])
    const count = attempts.length
    await clock.tickAsync(60000)
    expect(attempts).to.have.length(count)
  })

  it('should fail at once if the first connection cannot be made', async function() {
    attempts[0]!.refuse('connect ECONNREFUSED')
    await clock.tickAsync(60000)
    expect(takeEvents()).to.eql(['error connect ECONNREFUSED'])
    expect(attempts).to.have.length(1)
  })

  it('should fail if the first connection never lists the devices', async function() {
    const connection = attempts[0]!.accept()
    await clock.tickAsync(119000)
    expect(takeEvents()).to.eql([])
    await clock.tickAsync(1000)
    expect(takeEvents()).to.eql(['error the ADB server does not answer'])
    expect(connection.end.callCount).to.equal(1)
    await clock.tickAsync(60000)
    expect(attempts).to.have.length(1)
  })

  it('should stop at once while it is connected', async function() {
    const connection = await connect({a: 'device'})
    tracker.end()
    expect(connection.end.callCount).to.equal(1)
    connection.emit('end')
    expect(clock.countTimers()).to.equal(0)
    expect(attempts).to.have.length(1)
  })

  it('should stop at once while it waits and while it connects', async function() {
    (await connect({a: 'device'})).emit('end')
    takeEvents()
    await clock.tickAsync(500)
    expect(attempts).to.have.length(2)
    tracker.end()
    expect(clock.countTimers()).to.equal(0)
    const late = attempts[1]!.accept()
    await clock.tickAsync(0)
    expect(late.end.callCount).to.equal(1)

    tracker = trackDevices({trackDevices: () => Promise.reject(new Error('refused'))})
    tracker.on('error', (err: Error) => events.push('error ' + err.message))
    tracker.end()
    await clock.tickAsync(600000)
    expect(takeEvents()).to.eql([])
    expect(attempts).to.have.length(2)
  })

  it('should not connect again once stopped during the wait', async function() {
    (await connect({a: 'device'})).emit('end')
    tracker.end()
    expect(clock.countTimers()).to.equal(0)
    await clock.tickAsync(600000)
    expect(attempts).to.have.length(1)
  })
})

describe('Provider device tracker with adbkit', function() {
  it('should release retired sockets even when ADB never closes its side', async function() {
    const peers: net.Socket[] = []
    const server = net.createServer({allowHalfOpen: true}, function(socket) {
      peers.push(socket)
      socket.once('data', () => socket.write('OKAY0009a\tdevice\n'))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const {port} = server.address() as net.AddressInfo
    const clock = sinon.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']})
    const connections = sinon.spy(Client.prototype, 'connection')
    const tracker = trackDevices(adbutil({adbHost: '127.0.0.1', adbPort: port}))
    try {
      await new Promise<void>(resolve => tracker.on('add', () => resolve()))
      const old = await connections.firstCall.returnValue
      const retired = once(peers[0]!, 'end')
      await clock.tickAsync(60000)
      await retired
      expect(old.socket.destroyed).to.equal(true)
      const current = await connections.lastCall.returnValue
      expect(current.socket.destroyed).to.equal(false)
      const stopped = once(peers[1]!, 'end')
      tracker.end()
      await stopped
      expect(current.socket.destroyed).to.equal(true)
    }
    finally {
      tracker.end()
      connections.restore()
      clock.restore()
      peers.forEach(socket => socket.destroy())
      server.close()
    }
  })

  it('should close a socket still waiting for the ADB handshake on shutdown', async function() {
    const server = net.createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const {port} = server.address() as net.AddressInfo
    const accepted = once(server, 'connection')
    const tracker = trackDevices(adbutil({adbHost: '127.0.0.1', adbPort: port}))
    const [socket] = await accepted as [net.Socket]
    try {
      await once(socket, 'data')
      const closed = once(socket, 'close')
      tracker.end()
      await closed
    }
    finally {
      socket.destroy()
      server.close()
    }
  })

  it('should follow the ADB server through ended and reset connections', async function() {
    this.timeout(10000)
    const lists = ['a\tdevice\nb\tdevice\n', 'a\tdevice\nc\tdevice\n', 'a\toffline\n']
    let count = 0
    const server = net.createServer(function(socket) {
      socket.on('error', () => {})
      socket.once('data', function() {
        const list = lists[count++]!
        // All at once, so that nothing is lost if the list comes with the answer
        socket.write('OKAY' + list.length.toString(16).padStart(4, '0') + list)
        setTimeout(function() {
          if (count === 1) {
            socket.resetAndDestroy()
          }
          else if (count === 2) {
            socket.end()
          }
        }, 50)
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const {port} = server.address() as net.AddressInfo
    const tracker = trackDevices(adbutil({adbHost: '127.0.0.1', adbPort: port}))
    const events: string[] = []
    try {
      await new Promise<void>(function(resolve, reject) {
        tracker.on('error', reject)
        ;(['add', 'change', 'remove'] as const).forEach(function(event) {
          tracker.on(event, function(device) {
            events.push(`${event} ${device.id} ${device.type}`)
            if (events.length === 6) {
              resolve()
            }
          })
        })
      })
      expect(events).to.eql(['add a device', 'add b device', 'add c device', 'remove b device'
      , 'change a offline', 'remove c device'])
      expect(count).to.equal(3)
    }
    finally {
      tracker.end()
      server.close()
    }
  })
})
