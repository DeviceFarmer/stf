import {expect} from 'chai'
import sinon from 'sinon'

import {
  numbered, orderWaitMs, OrderedReceiver, streamIdleMs
} from '../../lib/wire/ordered.js'
import wire from '../../lib/wire/index.js'
import wireutil from '../../lib/wire/util.js'

const type = (text: string, channel?: string) => channel ?
  wireutil.transaction(channel, new wire.TypeMessage(text)) :
  wireutil.envelope(new wire.TypeMessage(text))

describe('numbered commands', function() {
  let clock: sinon.SinonFakeTimers, handled: string[], refused: string[], receiver: OrderedReceiver

  beforeEach(function() {
    clock = sinon.useFakeTimers()
    handled = []
    refused = []
    receiver = create()
  })

  afterEach(function() {
    clock.restore()
  })

  function name(data: Buffer) {
    const envelope = wire.Envelope.decode(data)
    return envelope.type === wire.TypeMessage.$code ?
      wire.TypeMessage.decode(envelope.message).text : wire.ReverseMessageType[envelope.type]!
  }

  function create(options = {}, handler = (data: Buffer) => {
    handled.push(name(data))
  }) {
    return new OrderedReceiver((channel, data) => handler(data), {
      refuse: channel => refused.push(channel), ...options
    })
  }

  // What one sender puts on the wire
  function sender() {
    const sent: Buffer[] = []
    const push = numbered({send: message => sent.push(message[1] as Buffer)})
    return {
      sent
    , send(...messages: Buffer[]) {
        messages.forEach(message => push.send(['device', message]))
        return sent
      }
    , letters(letters: string) {
        return this.send(...[...letters].map(letter => type(letter)))
      }
    }
  }

  const receive = (sent: Buffer[], ...order: number[]) =>
    order.forEach(index => receiver.receive('device', sent[index]!))

  it('are handed over at once when they arrive in order', function() {
    receive(sender().letters('abc'), 0, 1, 2)
    expect(handled).to.eql(['a', 'b', 'c'])
    expect(clock.countTimers()).to.equal(0)
  })

  it('are put back in order, without waiting longer than for the missing one', function() {
    receive(sender().letters('abcde'), 2, 0, 1, 4, 3)
    expect(handled).to.eql(['a', 'b', 'c', 'd', 'e'])
    expect(clock.countTimers()).to.equal(0)
  })

  it('go on after a bounded wait when one is lost', async function() {
    receive(sender().letters('abcd'), 0, 2, 3)
    await clock.tickAsync(orderWaitMs - 1)
    expect(handled).to.eql(['a'])
    await clock.tickAsync(2)
    expect(handled).to.eql(['a', 'c', 'd'])
  })

  it('do not add up the waits when several are lost', async function() {
    receive(sender().letters('abcdefgh'), 0, 2, 4, 6)
    await clock.tickAsync(orderWaitMs - 10)
    receive(sender().letters('x'), 0)
    expect(handled).to.eql(['a', 'x'])
    await clock.tickAsync(12)
    expect(handled).to.eql(['a', 'x', 'c', 'e', 'g'])
  })

  it('give each command its own wait', async function() {
    const sent = sender().letters('abcde')
    receive(sent, 0, 2)
    await clock.tickAsync(orderWaitMs / 2)
    receive(sent, 4)
    await clock.tickAsync(orderWaitMs / 2 + 2)
    expect(handled).to.eql(['a', 'c'])
    receive(sent, 3)
    expect(handled).to.eql(['a', 'c', 'd', 'e'])
  })

  it('are still handed over when they come later than the wait', async function() {
    const sent = sender().letters('abc')
    receive(sent, 0, 2)
    await clock.tickAsync(orderWaitMs + 2)
    receive(sent, 1)
    expect(handled).to.eql(['a', 'c', 'b'])
  })

  it('do not wait after a pause, whatever was lost or missed before it', async function() {
    const one = sender()
    one.letters('abc')
    receive(one.sent, 0, 1)
    await clock.tickAsync(streamIdleMs)
    one.letters('de')
    receive(one.sent, 3, 4)
    expect(handled).to.eql(['a', 'b', 'd', 'e'])
    // A receiver that starts now has seen nothing of the sender
    await clock.tickAsync(streamIdleMs)
    receiver = create()
    one.letters('f')
    receive(one.sent, 5)
    expect(handled.at(-1)).to.equal('f')
    expect(clock.countTimers()).to.equal(0)
  })

  it('wait once in a receiver that starts in the middle of a stream', async function() {
    receive(sender().letters('abcd'), 2, 3)
    expect(handled).to.eql([])
    await clock.tickAsync(orderWaitMs + 2)
    expect(handled).to.eql(['c', 'd'])
  })

  it('of one sender do not wait for those of another', async function() {
    receive(sender().letters('abc'), 0, 2)
    receive(sender().letters('xyz'), 1, 0, 2)
    expect(handled).to.eql(['a', 'x', 'y', 'z'])
    await clock.tickAsync(orderWaitMs + 2)
    expect(handled).to.eql(['a', 'x', 'y', 'z', 'c'])
  })

  it('are numbered per channel', function() {
    const sent: [string, number | null][] = []
    const push = numbered({send: ([channel, data]) => sent.push(
      [String(channel), wire.Envelope.decode(data as Buffer).orderSeq])})
    push.send(['one', type('a')])
    push.send(['two', type('b')])
    push.send(['one', type('c')])
    expect(sent).to.eql([['one', 0], ['two', 0], ['one', 1]])
  })

  it('keep a bounded number of streams and commands', async function() {
    receiver = create({maxStreams: 2, maxHeld: 3})
    const first = sender().letters('abcdef')
    receive(first, 2, 4)
    receive(sender().letters('xyz'), 1)
    // A third sender pushes out the first one, whose commands are not lost
    receive(sender().letters('3'), 0)
    expect(handled).to.eql(['c', 'e', '3'])
    const full = sender().letters('abcdefg')
    receive(full, 6, 3, 1)
    handled.length = 0
    receive(full, 4)
    expect(handled).to.eql(['b', 'd', 'e', 'g'])
  })

  it('go on when one of them fails', async function() {
    receiver = create({}, data => {
      handled.push(name(data))
      if (name(data) === 'b') {
        throw new Error('failed')
      }
    })
    const sent = sender().letters('abcd')
    receive(sent, 0, 2, 3)
    expect(() => receive(sent, 1)).to.throw('failed')
    await clock.tickAsync(orderWaitMs + 2)
    expect(handled).to.eql(['a', 'b', 'c', 'd'])
  })

  it('read what has already arrived before giving up on it', async function() {
    const sent = sender().letters('abc')
    receive(sent, 0, 2)
    // Both are ready when a busy unit continues; timers run before input
    setTimeout(() => setImmediate(() => receive(sent, 1)), orderWaitMs - 1)
    await clock.tickAsync(orderWaitMs + 5)
    expect(handled).to.eql(['a', 'b', 'c'])
  })

  describe('when the session ends', function() {
    it('are dropped if they wait, and so is the missing one', async function() {
      const one = sender()
      const sent = one.send(type('a'), type('b', 'tx.b'), type('c', 'tx.c'), type('d'), type('e'))
      receive(sent, 0, 2, 3)
      receiver.endSession()
      receive(sent, 1)
      expect(handled).to.eql(['a'])
      expect(refused).to.eql(['tx.b', 'tx.c'])
      // Sent after everything that had arrived, so it may belong to the next session
      receive(sent, 4)
      expect(handled).to.eql(['a', 'e'])
    })

    it('are dropped when the missing one never comes', async function() {
      const sent = sender().send(type('a'), type('b'), type('c', 'tx.c'))
      receive(sent, 0, 2)
      receiver.endSession()
      await clock.tickAsync(orderWaitMs + 2)
      expect(handled).to.eql(['a'])
      expect(refused).to.eql(['tx.c'])
    })

    it('are dropped when they come later than the wait', async function() {
      const sent = sender().letters('abc')
      receive(sent, 0, 2)
      await clock.tickAsync(orderWaitMs + 2)
      receiver.endSession()
      receive(sent, 1)
      expect(handled).to.eql(['a', 'c'])
    })

    it('still claim a device or release the session they name', async function() {
      const owner = new wire.OwnerMessage('a@example.test', 'A', 'group')
      const sent = sender().send(type('a')
      , wireutil.envelope(new wire.GroupMessage(owner, null, []))
      , wireutil.envelope(new wire.UngroupMessage([], 'reservation'))
      , wireutil.envelope(new wire.AutomationLeaseMessage('phone', owner, 'lease', 'release'))
      , wireutil.envelope(new wire.UngroupMessage([])))
      receive(sent, 1, 2, 3, 4)
      receiver.endSession()
      receive(sent, 0)
      expect(handled).to.eql(['GroupMessage', 'UngroupMessage', 'AutomationLeaseMessage'])
    })
  })

  describe('and units of another version', function() {
    it('are not numbered by an old sender, and handed over at once', function() {
      const sent = [type('b'), type('a')]
      receive(sent, 0, 1)
      expect(handled).to.eql(['b', 'a'])
      expect(clock.countTimers()).to.equal(0)
    })

    it('only have the numbers added at the end, which an old receiver skips', function() {
      const plain = type('a', 'tx.a')
      const [sent] = sender().send(plain)
      expect(sent!.subarray(0, plain.length)).to.eql(plain)
      const fields = sent!.subarray(plain.length)
      expect([fields[0], fields[2 + fields[1]!]]).to.eql([4 << 3 | 2, 5 << 3])
    })

    it('leave touches as they are, as those have their own numbers', function() {
      const touch = wireutil.envelope(new wire.TouchCommitMessage({seq: 1}))
      const [sent, letter] = sender().send(touch, type('a'))
      expect(sent).to.equal(touch)
      expect(wire.Envelope.decode(letter!).orderSeq).to.equal(0)
    })
  })

  it('leave a message that cannot be read to the handler', function() {
    const broken = Buffer.from([255])
    const got: Buffer[] = []
    receiver = create({}, data => {
      got.push(data)
    })
    receive([broken], 0)
    expect(got).to.eql([broken])
  })
})
