import assert from 'node:assert/strict'

import {
  acceptH264Failure, encoderFailure, h264Failure, h264Undecided
} from '../playwright/h264-log.mts'

// Lines as the device unit writes them.
function line(message: string) {
  return '2026-12-22T12:55:43.986Z DBG/device:plugins:screen:h264 93656 [emulator-5554] ' +
    message + '\n'
}
const started = line('Starting scrcpy-server (scid 2ac3034f, max_size 795)') +
  line('scrcpy-server says: "[server] INFO: Device: [unknown] Android (Android 5.1.1)"')
const encoderError = line('scrcpy-server says: ' +
  '"[server] ERROR: Capture/encoding error: java.lang.IllegalStateException: null"')
const noFrame = (n: number) =>
  line('scrcpy-server failed (' + n + '/3): no frame within 6 s of start')
const threeTries = started + noFrame(1) + noFrame(2) + noFrame(3) +
  line('H.264 screen unavailable: no frame within 6 s of start')
const socketEnded = line('scrcpy-server failed (1/3): video socket ended')

describe('H.264 log', () => {
  it('finds no failure in the log of a steady stream', () => {
    const log = started + line('scrcpy-server says: "[server] INFO: Video capture reset"') +
      line('Stopping H.264 screen, no viewers left')
    assert.equal(h264Failure(log), null)
    assert.equal(encoderFailure(log), null)
  })

  it('names the encoder error, also before or after STF noticed that scrcpy stopped', () => {
    const reason = 'java.lang.IllegalStateException: null'
    assert.equal(encoderFailure(started + encoderError), reason)
    assert.equal(encoderFailure(started + encoderError + socketEnded), reason)
    assert.equal(encoderFailure(started +
      line('scrcpy-server failed (1/3): no frame within 6 s of start') + encoderError), reason)
    assert.equal(encoderFailure(started + encoderError +
      line('scrcpy-server failed (1/3): no keyframe within 3 s of a reset')), reason)
    assert.ok(h264Failure(started + encoderError))
  })

  it('names a codec exception that ended the video thread', () => {
    assert.equal(encoderFailure(started +
      line('scrcpy-server says: "[server] ERROR: Exception on thread Thread[video,5,main]"') +
      line('scrcpy-server says: "android.media.MediaCodec$CodecException: Error 0x80000000"'))
    , 'android.media.MediaCodec$CodecException: Error 0x80000000')
  })

  ;[
    'scrcpy-server failed (1/3): unexpected first byte 5 instead of the dummy byte'
  , 'scrcpy-server failed (1/3): config packet without SPS or session'
  , 'scrcpy-server says: "[server] ERROR: The server version (3.3.4) does not match ' +
      'the client (4.0)"'
  , 'scrcpy-server failed (1/3): video socket ended'
  , 'scrcpy-server failed (1/3): scrcpy video stream unavailable (codec id 0)'
  , 'H.264 screen unavailable: no frame within 6 s of start'
  , 'scrcpy-server jar "/tmp/a.jar" has sha256 1, expected 2; H.264 screen unavailable'
  , 'Unable to install scrcpy-server: Pushing "/tmp/a.jar" timed out after 30000 ms'
  ].forEach(message => {
    it('does not blame the encoder for: ' + message, () => {
      const log = started + line(message)
      assert.ok(h264Failure(log), 'it is a failure')
      assert.equal(encoderFailure(log), null)
      assert.throws(() => acceptH264Failure(22, 'x86', log), /has to stream H\.264: ./)
    })
  })

  it('does not let an encoder error hide a fault that STF found', () => {
    assert.equal(encoderFailure(started + encoderError +
      line('scrcpy-server failed (2/3): config packet without SPS or session')), null)
  })

  it('accepts an encoder failure only on the levels known for it', () => {
    const log = started + encoderError + socketEnded
    assert.match(acceptH264Failure(21, 'x86', log), /encoder fails: java\.lang\.IllegalState/)
    assert.match(acceptH264Failure(24, 'arm64-v8a', log), /encoder fails/)
    assert.throws(() => acceptH264Failure(24, 'x86', log), /API 24 \(x86\) has to stream H\.264/)
    assert.throws(() => acceptH264Failure(36, 'x86_64', log), /API 36/)
  })

  it('does not accept a fallback without a reason in the log', () => {
    assert.throws(() => acceptH264Failure(21, 'x86', ''), /the stf log gives no reason/)
  })

  it('asks for another try until the log says why there is no H.264', () => {
    // A slow machine: the browser gave up on H.264 during the second try
    const slow = started + noFrame(1) + started + line('Stopping H.264 screen, no viewers left')
    assert.equal(h264Undecided(21, 'x86', ''), true)
    assert.equal(h264Undecided(21, 'x86', slow), true)
    assert.equal(h264Undecided(21, 'x86', slow + noFrame(2)), true)
    assert.throws(() => acceptH264Failure(21, 'x86', slow + noFrame(2)), /has to stream H\.264/)
    assert.equal(h264Undecided(21, 'x86', slow + encoderError), false)
    assert.equal(h264Undecided(21, 'x86', threeTries), false)
    assert.equal(h264Undecided(21, 'x86', started +
      line('scrcpy-server failed (1/3): config packet without SPS or session')), false)
  })

  it('does not try again on a level that has to stream H.264', () => {
    assert.equal(h264Undecided(24, 'x86', started + noFrame(1)), false)
    assert.equal(h264Undecided(36, 'x86_64', started + noFrame(1)), false)
  })

  it('accepts three tries without a frame only on the levels known for it', () => {
    assert.match(acceptH264Failure(21, 'x86', threeTries), /no frame in three tries/)
    assert.throws(() => acceptH264Failure(24, 'x86', threeTries), /API 24 \(x86\) has to stream/)
    assert.throws(() => acceptH264Failure(36, 'x86_64', threeTries), /API 36/)
  })

  ;[
    {title: 'one ended differently', log: started + noFrame(1) + socketEnded.replace('1/3', '2/3') +
      noFrame(3)}
  , {title: 'one is missing', log: started + noFrame(2) + noFrame(3)}
  , {title: 'scrcpy reported an error', log: threeTries +
      line('scrcpy-server says: "[server] ERROR: The server version (3.3.4) does not match"')}
  , {title: 'scrcpy did not start', log: threeTries +
      line('scrcpy-server says: "java.lang.ClassNotFoundException: com.genymobile.scrcpy.Server"')}
  , {title: 'scrcpy was killed', log: threeTries + line('scrcpy-server says: "Killed"')}
  ].forEach(({title, log}) => {
    it('does not accept three tries without a frame if ' + title, () => {
      assert.throws(() => acceptH264Failure(21, 'x86', log), /has to stream H\.264: ./)
    })
  })
})
