import {PassThrough} from 'node:stream'

import * as chai from 'chai'
import logcat from '@devicefarmer/adbkit-logcat'
import sinon from 'sinon'

import adbutil from '../../lib/util/adbutil.js'
const expect = chai.expect

describe('adbutil', function() {
  it('should close the connection when a logcat reader ends', async function() {
    const adb = adbutil({adbHost: '127.0.0.1', adbPort: 1})
    // As in adbkit: the reader gets a transform that the connection is piped into
    const connection = new PassThrough()
    const stream = connection.pipe(new PassThrough())
    sinon.stub(adb.client, 'getDevice').returns({
      openLogcat: async() => logcat.readStream(stream, {fixLineFeeds: false})
    } as any)
    const reader = await adb.openLogcat('phone') as any
    const failed = sinon.spy()
    reader.on('error', failed)

    reader.end()
    // Data that is still on its way
    connection.write('more')
    await new Promise(resolve => connection.once('close', resolve))
    expect(connection.destroyed).to.equal(true)
    expect(failed.called).to.equal(false)
  })
})
