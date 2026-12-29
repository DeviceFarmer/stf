import assert from 'node:assert/strict'
import zmq from 'zeromq/v5-compat.js'

import zmqutil from '../../lib/util/zmqutil.js'

describe('zmqutil', function() {
  it('sets the TCP keepalive idle time and probe interval independently', function() {
    const env = process.env
    let socket: ReturnType<typeof zmqutil.socket> | undefined
    try {
      process.env = {
        ...env
        , ZMQ_TCP_KEEPALIVE: '1'
        , ZMQ_TCP_KEEPALIVE_IDLE: '30'
        , ZMQ_TCP_KEEPALIVE_INTVL: '20'
      }
      socket = zmqutil.socket('pull')
      assert.equal(socket.getsockopt(zmq.ZMQ_TCP_KEEPALIVE), 1)
      assert.equal(socket.getsockopt(zmq.ZMQ_TCP_KEEPALIVE_IDLE), 30)
      assert.equal(socket.getsockopt(zmq.ZMQ_TCP_KEEPALIVE_INTVL), 20)
    }
    finally {
      process.env = env
      socket?.close()
    }
  })
})
